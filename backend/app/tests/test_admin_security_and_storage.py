import json
import logging
import os
import networkx as nx
from fastapi.testclient import TestClient

from app.main import app
from app.core.database import get_db
from app.core import security as security_mod
from app.models.graph import GraphSnapshot
from app.models.transit import (
    BusStop,
    BusStopAlias,
    Edge,
    FareRecord,
    Route,
    RouteStop,
    ServiceCalendar,
    TransportMode,
    TransportOperator,
)
from app.services.graph.builder import TransitGraphBuilder
from app.services.pipeline.adapters import CuratedRecordsAdapter
from app.services.pipeline.importer import TransitImporter
from app.services.pipeline.lagos_corridors import LAGOS_CURATED_BASELINE
from app.services.routing.graph_provider import get_graph_provider, load_graphml_multidigraph


def _make_real_security_client(db_session):
    """TestClient that overrides ONLY get_db — keeping real admin and auth guards active."""
    def override_get_db():
        try:
            yield db_session
        finally:
            pass

    app.dependency_overrides.clear()
    app.dependency_overrides[get_db] = override_get_db
    get_graph_provider().clear()
    return TestClient(app)


def test_admin_endpoints_fail_closed_when_admin_key_env_missing_or_blank(db_session, monkeypatch):
    """Fail closed (503) across both admin_graph and admin_ops when RYDR_ADMIN_API_KEY is unset or blank."""
    monkeypatch.setattr(security_mod.settings, "ALLOW_DEV_AUTH_HEADER", False)
    monkeypatch.setattr(security_mod, "FIREBASE_AVAILABLE", False)

    for raw_key in (None, "", "   \t\n  "):
        monkeypatch.setattr(security_mod.settings, "RYDR_ADMIN_API_KEY", raw_key)
        with _make_real_security_client(db_session) as client:
            try:
                for headers in ({}, {"X-Rydr-Admin-Key": ""}, {"X-Rydr-Admin-Key": "any-value"}):
                    assert (
                        client.post(
                            "/api/v1/admin/graph/seed-lagos?auto_build_and_activate=true",
                            headers=headers,
                        ).status_code
                        == 503
                    )
                    assert client.get("/api/v1/admin/graph/snapshots", headers=headers).status_code == 503
                    assert client.get("/api/v1/admin/graph/health", headers=headers).status_code == 503
                    assert client.get("/api/v1/admin/overview", headers=headers).status_code == 503
                    assert client.get("/api/v1/admin/users", headers=headers).status_code == 503
                    assert client.get("/api/v1/admin/settings", headers=headers).status_code == 503
            finally:
                app.dependency_overrides.clear()

    # Confirm seeding never ran automatically or through rejected requests
    assert db_session.query(BusStop).count() == 0


def test_admin_endpoints_reject_missing_and_invalid_keys_without_exposing_secret(
    db_session, monkeypatch, caplog
):
    """Reject missing (401) and invalid (403) X-Rydr-Admin-Key headers without leaking the configured key."""
    secret_key = "rydr-staging-admin-secret-do-not-leak-8472"
    monkeypatch.setattr(security_mod.settings, "RYDR_ADMIN_API_KEY", secret_key)
    monkeypatch.setattr(security_mod.settings, "ALLOW_DEV_AUTH_HEADER", False)
    monkeypatch.setattr(security_mod, "FIREBASE_AVAILABLE", False)

    with caplog.at_level(logging.DEBUG):
        with _make_real_security_client(db_session) as client:
            try:
                admin_calls = [
                    ("POST", "/api/v1/admin/graph/seed-lagos?auto_build_and_activate=true"),
                    ("GET", "/api/v1/admin/graph/snapshots"),
                    ("POST", "/api/v1/admin/graph/build"),
                    ("POST", "/api/v1/admin/graph/activate/snap_missing"),
                    ("GET", "/api/v1/admin/graph/health"),
                    ("GET", "/api/v1/admin/graph/quality"),
                    ("GET", "/api/v1/admin/overview"),
                    ("GET", "/api/v1/admin/users"),
                    ("GET", "/api/v1/admin/settings"),
                ]

                # Missing or blank header -> 401
                for method, path in admin_calls:
                    r_missing = client.request(method, path)
                    assert r_missing.status_code == 401
                    assert secret_key not in r_missing.text

                    r_blank = client.request(method, path, headers={"X-Rydr-Admin-Key": "   "})
                    assert r_blank.status_code == 401
                    assert secret_key not in r_blank.text

                # Incorrect keys (including prefix / trailing space) -> 403
                bad_keys = [
                    "wrong-key",
                    secret_key[:-1],
                    f"{secret_key} ",
                    f" {secret_key}",
                    secret_key.upper(),
                ]
                for bad in bad_keys:
                    r_seed = client.post(
                        "/api/v1/admin/graph/seed-lagos?auto_build_and_activate=true",
                        headers={"X-Rydr-Admin-Key": bad},
                    )
                    assert r_seed.status_code == 403
                    assert secret_key not in r_seed.text

                    r_overview = client.get("/api/v1/admin/overview", headers={"X-Rydr-Admin-Key": bad})
                    assert r_overview.status_code == 403
                    assert secret_key not in r_overview.text
            finally:
                app.dependency_overrides.clear()

    assert secret_key not in caplog.text
    assert db_session.query(BusStop).count() == 0


def test_valid_admin_key_seeds_persists_graph_and_keeps_public_transit_anonymous(
    db_session, monkeypatch, tmp_path, caplog
):
    """
    Valid X-Rydr-Admin-Key works without Firebase Admin:
    - Startup does not auto-seed.
    - seed-lagos populates the exact curated baseline and writes GraphML to GRAPH_ARTIFACT_DIR.
    - Public search, origin resolution, and routing remain accessible anonymously without admin key.
    - Persistent GraphML artifact survives an in-memory TransitGraphProvider reset (container restart).
    """
    secret_key = "rydr-valid-admin-key-xyz-991"
    persistent_graph_dir = tmp_path / "data" / "rydr_graphs"
    assert not persistent_graph_dir.exists()

    monkeypatch.setattr(security_mod.settings, "RYDR_ADMIN_API_KEY", secret_key)
    monkeypatch.setattr(security_mod.settings, "ALLOW_DEV_AUTH_HEADER", False)
    monkeypatch.setattr(security_mod.settings, "GRAPH_ARTIFACT_DIR", str(persistent_graph_dir))
    monkeypatch.setattr(security_mod, "FIREBASE_AVAILABLE", False)

    admin_headers = {"X-Rydr-Admin-Key": secret_key}

    with caplog.at_level(logging.INFO):
        with _make_real_security_client(db_session) as client:
            try:
                # 1. Lifespan created GRAPH_ARTIFACT_DIR without auto-seeding
                assert persistent_graph_dir.is_dir()
                assert db_session.query(BusStop).count() == 0

                # 2. Authorized seed + build + activate succeeds without Firebase credentials
                seed_resp = client.post(
                    "/api/v1/admin/graph/seed-lagos?auto_build_and_activate=true",
                    headers=admin_headers,
                )
                assert seed_resp.status_code == 200
                body = seed_resp.json()
                assert body["success"] is True
                snapshot_id = body["activated_snapshot_id"]
                assert snapshot_id is not None
                assert secret_key not in seed_resp.text

                # 3. Exact curated baseline record counts in DB
                assert db_session.query(BusStop).count() == 54
                assert db_session.query(BusStopAlias).count() == 107
                assert db_session.query(Route).count() == 23
                assert db_session.query(RouteStop).count() == 99
                assert db_session.query(Edge).count() == 166
                assert db_session.query(FareRecord).count() == 23
                assert db_session.query(TransportMode).count() == 7
                assert db_session.query(TransportOperator).count() == 5
                assert db_session.query(ServiceCalendar).count() == 3

                # 4. Graph artifact written cleanly inside GRAPH_ARTIFACT_DIR
                snapshot = db_session.query(GraphSnapshot).filter(GraphSnapshot.id == snapshot_id).first()
                assert snapshot is not None
                assert snapshot.status == "Active"
                assert snapshot.graph_statistics["node_count"] == 54
                assert snapshot.graph_statistics["edge_count"] == 166
                expected_artifact = os.path.join(str(persistent_graph_dir), f"{snapshot_id}.graphml")
                assert snapshot.serialized_artifact_path == expected_artifact
                assert os.path.isfile(expected_artifact)
                assert not any(name.endswith(".tmp") for name in os.listdir(persistent_graph_dir))

                # 5. Authorized admin health & overview succeed
                health_resp = client.get("/api/v1/admin/graph/health", headers=admin_headers)
                assert health_resp.status_code == 200
                assert health_resp.json()["status"] == "healthy"
                assert health_resp.json()["stats"]["node_count"] == 54
                assert health_resp.json()["stats"]["edge_count"] == 166

                overview_resp = client.get("/api/v1/admin/overview", headers=admin_headers)
                assert overview_resp.status_code == 200
                assert overview_resp.json()["data"]["active_stops"] == 54

                # 6. Public transit endpoints remain anonymously accessible (NO admin key, NO Authorization)
                search_resp = client.get("/api/v1/search?q=oshodi")
                assert search_resp.status_code == 200
                assert any("Oshodi" in s["name"] for s in search_resp.json()["data"]["suggestions"])

                loc_resp = client.get("/api/v1/location/resolve-origin?lat=6.5568&lng=3.3488&accuracy=15")
                assert loc_resp.status_code == 200
                assert loc_resp.json()["data"]["snapped"] is True

                # 7. Simulate container restart: wipe in-memory graph, keep persistent GRAPH_ARTIFACT_DIR
                get_graph_provider().clear()
                assert get_graph_provider().has_graph() is False

                route_resp = client.post(
                    "/api/v1/routing/generate",
                    json={
                        "origin_lat": 6.6018,
                        "origin_lng": 3.3515,
                        "origin_bus_stop_id": "lag-ikeja",
                        "destination_id": "lag-vi",
                        "departure_time": "2026-12-07T10:00:00+01:00",
                    },
                )
                assert route_resp.status_code == 200
                route_body = route_resp.json()
                assert route_body["success"] is True
                assert route_body["data"]["data_source"] == "live_graph"
                assert route_body["data"]["graph_snapshot_version"] == snapshot_id
                assert len(route_body["data"]["journeys"]) >= 1
            finally:
                app.dependency_overrides.clear()
                get_graph_provider().clear()

    assert secret_key not in caplog.text


def test_graph_builder_creates_missing_graph_artifact_dir_without_lifespan(db_session, monkeypatch, tmp_path):
    """TransitGraphBuilder creates GRAPH_ARTIFACT_DIR if absent and saves valid GraphML (24 nodes, 76 edges)."""
    target_dir = tmp_path / "data" / "rydr_graphs"
    assert not target_dir.exists()
    monkeypatch.setattr(security_mod.settings, "GRAPH_ARTIFACT_DIR", str(target_dir))

    importer = TransitImporter(db_session, CuratedRecordsAdapter())
    report = importer.import_data_with_report(json.dumps(LAGOS_CURATED_BASELINE), "rydr_curated_lagos_v1")
    assert report["success"] is True

    snapshot = TransitGraphBuilder(db_session).build_and_snapshot("rydr_curated_lagos_v1")
    assert target_dir.is_dir()
    assert snapshot.serialized_artifact_path == os.path.join(str(target_dir), f"{snapshot.id}.graphml")
    assert os.path.isfile(snapshot.serialized_artifact_path)

    graph = load_graphml_multidigraph(snapshot.serialized_artifact_path)
    assert graph.number_of_nodes() == 54
    assert graph.number_of_edges() == 166
