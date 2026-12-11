import json
from fastapi.testclient import TestClient

from app.main import app
from app.core.database import get_db
from app.core import security as security_mod
from app.models.transit import BusStop
from app.models.user import User
from app.models.location import SavedLocation
from app.models.base import make_wkt_point
from app.services.pipeline.adapters import CuratedRecordsAdapter
from app.services.pipeline.importer import TransitImporter
from app.services.pipeline.lagos_corridors import LAGOS_CURATED_BASELINE
from app.services.graph.builder import TransitGraphBuilder
from app.services.routing.graph_provider import get_graph_provider


def _make_real_auth_client(db_session):
    """Build a TestClient that overrides ONLY get_db — keeping real security dependencies active."""
    def override_get_db():
        try:
            yield db_session
        finally:
            pass

    app.dependency_overrides.clear()
    app.dependency_overrides[get_db] = override_get_db
    get_graph_provider().clear()
    return TestClient(app)


def _seed_lagos_graph(db_session):
    importer = TransitImporter(db_session, CuratedRecordsAdapter())
    report = importer.import_data_with_report(json.dumps(LAGOS_CURATED_BASELINE), "rydr_curated_lagos_v1")
    assert report["success"] is True
    snapshot = TransitGraphBuilder(db_session).build_and_snapshot("rydr_curated_lagos_v1")
    snapshot.status = "Active"
    db_session.commit()
    get_graph_provider().load_snapshot(snapshot)
    assert get_graph_provider().has_graph() is True


def test_anonymous_public_transit_endpoints_succeed_without_auth_header(db_session):
    """
    1. Anonymous destination search succeeds without an Authorization header.
    2. Anonymous origin resolution succeeds without an Authorization header.
    3. Anonymous route generation and rerouting succeed without an Authorization header.
    """
    with _make_real_auth_client(db_session) as client:
        try:
            _seed_lagos_graph(db_session)
            # Guest creation still succeeds without minting a token
            guest_resp = client.post("/api/v1/auth/guest")
            assert guest_resp.status_code == 200
            assert guest_resp.json()["data"]["is_guest"] is True
            assert "token" not in guest_resp.json()["data"]

            # 1. Anonymous destination search
            search_resp = client.get("/api/v1/search?q=oshodi")
            assert search_resp.status_code == 200
            suggestions = search_resp.json()["data"]["suggestions"]
            assert any("Oshodi" in s["name"] for s in suggestions)

            # 2. Anonymous origin resolution (near Yaba Bus Terminal)
            loc_resp = client.get("/api/v1/location/resolve-origin?lat=6.5095&lng=3.3711&accuracy=12")
            assert loc_resp.status_code == 200
            assert loc_resp.json()["data"]["snapped"] is True
            assert "Yaba" in loc_resp.json()["data"]["name"]

            # 3a. Anonymous route generation (Oshodi -> CMS)
            gen_resp = client.post(
                "/api/v1/routing/generate",
                json={
                    "origin_lat": 6.5568,
                    "origin_lng": 3.3488,
                    "origin_bus_stop_id": "lag-oshodi",
                    "destination_id": "lag-cms",
                    "departure_time": "2026-12-07T10:00:00+01:00",
                },
            )
            assert gen_resp.status_code == 200
            journeys = gen_resp.json()["data"]["journeys"]
            assert len(journeys) >= 1

            # 3b. Anonymous rerouting
            reroute_resp = client.post(
                "/api/v1/routing/reroute",
                json={
                    "current_lat": 6.5095,
                    "current_lng": 3.3711,
                    "destination_id": "lag-cms",
                    "previous_journey_id": journeys[0]["id"],
                    "departure_time": "2026-12-07T10:20:00+01:00",
                },
            )
            assert reroute_resp.status_code == 200
            assert len(reroute_resp.json()["data"]["journeys"]) >= 1
        finally:
            app.dependency_overrides.clear()
            get_graph_provider().clear()


def test_private_endpoints_remain_strictly_protected(db_session):
    """6. Private endpoints remain protected and reject unauthenticated requests with 401."""
    with _make_real_auth_client(db_session) as client:
        try:
            assert client.get("/api/v1/auth/me").status_code == 401
            assert client.patch("/api/v1/auth/me", json={"onboarding_completed": True}).status_code == 401
            assert client.delete("/api/v1/auth/me").status_code == 401
            assert client.get("/api/v1/dashboard/summary").status_code == 401
            assert client.get("/api/v1/search/history").status_code == 401
            assert (
                client.post(
                    "/api/v1/search/history",
                    json={
                        "query_text": "Oshodi",
                        "selected_location_id": "lag-oshodi",
                        "result_source": "local",
                        "search_duration_ms": 10,
                    },
                ).status_code
                == 401
            )
        finally:
            app.dependency_overrides.clear()


def test_invalid_credentials_are_never_silently_downgraded_to_anonymous(db_session, monkeypatch):
    """
    5. Invalid, expired, malformed, or disallowed dev: credentials on optional-auth endpoints
       must return 401/503 — never silently fall back to anonymous.
    """
    stop = BusStop(
        id="stop-oshodi",
        name="Oshodi Transport Interchange",
        administrative_area="Oshodi-Isolo",
        latitude=6.5568,
        longitude=3.3488,
        geom=make_wkt_point(3.3488, 6.5568),
        status="active",
    )
    db_session.add(stop)
    db_session.commit()

    monkeypatch.setattr(security_mod.settings, "ALLOW_DEV_AUTH_HEADER", False)

    with _make_real_auth_client(db_session) as client:
        try:
            # Malformed Authorization header -> 401 (never treated as anonymous)
            malformed = client.get("/api/v1/search?q=oshodi", headers={"Authorization": "Basic notabearer"})
            assert malformed.status_code == 401

            empty_bearer = client.get("/api/v1/search?q=oshodi", headers={"Authorization": "Bearer   "})
            assert empty_bearer.status_code == 401

            # Case A: Firebase Admin NOT configured + dev: token -> 503 (never accepted, never anonymous)
            monkeypatch.setattr(security_mod, "FIREBASE_AVAILABLE", False)
            dev_unconfigured = client.get(
                "/api/v1/search?q=oshodi",
                headers={"Authorization": "Bearer dev:user_test:passenger"},
            )
            assert dev_unconfigured.status_code == 503

            # Case B: Firebase Admin configured + invalid/expired token or dev: token -> 401
            class _FailingFirebaseAuth:
                @staticmethod
                def verify_id_token(_token: str):
                    raise ValueError("Invalid or expired Firebase ID token")

            monkeypatch.setattr(security_mod, "FIREBASE_AVAILABLE", True)
            monkeypatch.setattr(security_mod, "firebase_auth", _FailingFirebaseAuth())

            for bad_token in ("dev:user_test:passenger", "expired.jwt.token"):
                r_search = client.get("/api/v1/search?q=oshodi", headers={"Authorization": f"Bearer {bad_token}"})
                assert r_search.status_code == 401

                r_loc = client.get(
                    "/api/v1/location/resolve-origin?lat=6.5568&lng=3.3488&accuracy=10",
                    headers={"Authorization": f"Bearer {bad_token}"},
                )
                assert r_loc.status_code == 401

                r_gen = client.post(
                    "/api/v1/routing/generate",
                    json={"origin_lat": 6.5568, "origin_lng": 3.3488, "destination_id": "stop-oshodi"},
                    headers={"Authorization": f"Bearer {bad_token}"},
                )
                assert r_gen.status_code == 401

                r_reroute = client.post(
                    "/api/v1/routing/reroute",
                    json={
                        "current_lat": 6.5568,
                        "current_lng": 3.3488,
                        "destination_id": "stop-oshodi",
                        "previous_journey_id": "prev-1",
                    },
                    headers={"Authorization": f"Bearer {bad_token}"},
                )
                assert r_reroute.status_code == 401
        finally:
            app.dependency_overrides.clear()


def test_valid_firebase_authentication_remains_supported_across_public_and_private_endpoints(
    db_session, monkeypatch
):
    """4. Valid Firebase ID token works on both optional-auth (with saved-stop boost) and private endpoints."""
    user = User(
        id="user-fb-1",
        firebase_uid="fb-uid-real-123",
        email="commuter@rydr.ng",
        full_name="Adaeze Okafor",
        is_guest=False,
        onboarding_completed=True,
    )
    saved = SavedLocation(
        id="saved-office",
        user_id="user-fb-1",
        name="Oshodi Office",
        address="Oshodi Express, Lagos",
        latitude=6.5570,
        longitude=3.3490,
    )
    db_session.add_all([user, saved])
    db_session.commit()

    class _ValidFirebaseAuth:
        @staticmethod
        def verify_id_token(token: str):
            assert token == "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.valid.signature"
            return {"uid": "fb-uid-real-123", "email": "commuter@rydr.ng", "roles": ["passenger"]}

    monkeypatch.setattr(security_mod, "FIREBASE_AVAILABLE", True)
    monkeypatch.setattr(security_mod, "firebase_auth", _ValidFirebaseAuth())
    monkeypatch.setattr(security_mod.settings, "ALLOW_DEV_AUTH_HEADER", False)

    headers = {"Authorization": "Bearer eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.valid.signature"}
    with _make_real_auth_client(db_session) as client:
        try:
            # Optional-auth endpoint authenticates valid Firebase user and returns their saved stop
            search_resp = client.get("/api/v1/search?q=oshodi", headers=headers)
            assert search_resp.status_code == 200
            saved_hits = search_resp.json()["data"]["saved_locations"]
            assert any(s["name"] == "Oshodi Office" for s in saved_hits)

            # Private endpoints succeed with valid Firebase ID token
            me_resp = client.get("/api/v1/auth/me", headers=headers)
            assert me_resp.status_code == 200
            assert me_resp.json()["data"]["email"] == "commuter@rydr.ng"

            dash_resp = client.get("/api/v1/dashboard/summary", headers=headers)
            assert dash_resp.status_code == 200
            assert len(dash_resp.json()["data"]["saved_locations"]) == 1

            hist_resp = client.get("/api/v1/search/history", headers=headers)
            assert hist_resp.status_code == 200
        finally:
            app.dependency_overrides.clear()
