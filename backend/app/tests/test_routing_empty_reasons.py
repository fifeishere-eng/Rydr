import json
from datetime import datetime, timedelta, timezone
import networkx as nx

from app.core import security as security_mod
from app.services.graph.builder import TransitGraphBuilder
from app.services.pipeline.adapters import CuratedRecordsAdapter
from app.services.pipeline.importer import TransitImporter
from app.services.pipeline.lagos_corridors import LAGOS_CURATED_BASELINE
from app.services.routing.graph_provider import get_graph_provider


def _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch):
    monkeypatch.setattr(security_mod.settings, "GRAPH_ARTIFACT_DIR", str(tmp_path / "graphs_empty_reason"))
    importer = TransitImporter(db_session, CuratedRecordsAdapter())
    report = importer.import_data_with_report(json.dumps(LAGOS_CURATED_BASELINE), "rydr_curated_lagos_v1")
    assert report["success"] is True

    snapshot = TransitGraphBuilder(db_session).build_and_snapshot("rydr_curated_lagos_v1")
    snapshot.status = "Active"
    db_session.commit()
    provider = get_graph_provider()
    provider.load_snapshot(snapshot)
    assert provider.has_graph() is True
    return snapshot, provider


def test_ikeja_to_vi_at_10am_returns_five_alternatives_and_utc_normalizes_to_lagos(
    client, db_session, tmp_path, monkeypatch
):
    _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)

    try:
        # 10:00 AM WAT explicit offset
        resp_wat = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.6018,
                "origin_lng": 3.3515,
                "origin_bus_stop_id": "lag-ikeja",
                "destination_id": "lag-vi",
                "destination_lat": 6.4281,
                "destination_lng": 3.4219,
                "departure_time": "2026-12-07T10:00:00+01:00",
            },
        )
        assert resp_wat.status_code == 200
        body_wat = resp_wat.json()
        assert body_wat["success"] is True
        assert len(body_wat["data"]["journeys"]) == 5
        assert body_wat["data"]["empty_reason"] is None

        # Multi-edge BRT leg (Maryland -> Fadeyi -> Jibowu -> Costain) preserves real ordered stops
        brt_legs = [
            leg
            for j in body_wat["data"]["journeys"]
            for leg in j["legs"]
            if leg.get("route_id") == "brt-ikorodu-cms"
        ]
        assert len(brt_legs) >= 1
        assert len(brt_legs[0]["stops"]) >= 3
        assert brt_legs[0]["stops"][0]["name"] == brt_legs[0]["start_name"]
        assert brt_legs[0]["stops"][-1]["name"] == brt_legs[0]["end_name"]

        # 09:00 UTC == 10:00 AM WAT -> must also yield all 5 daytime alternatives
        resp_utc = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.6018,
                "origin_lng": 3.3515,
                "origin_bus_stop_id": "lag-ikeja",
                "destination_id": "lag-vi",
                "destination_lat": 6.4281,
                "destination_lng": 3.4219,
                "departure_time": "2026-12-07T09:00:00Z",
            },
        )
        assert resp_utc.status_code == 200
        body_utc = resp_utc.json()
        assert body_utc["success"] is True
        assert len(body_utc["data"]["journeys"]) == 5
    finally:
        get_graph_provider().clear()


def test_late_night_ikeja_to_lekki_returns_no_scheduled_service_not_generic_missing_route(
    client, db_session, tmp_path, monkeypatch
):
    _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)

    try:
        resp = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.6018,
                "origin_lng": 3.3515,
                "origin_bus_stop_id": "lag-ikeja",
                "destination_id": "lag-lekki1",
                "destination_lat": 6.4474,
                "destination_lng": 3.4723,
                "departure_time": "2026-12-07T23:10:00+01:00",
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["success"] is False
        assert body["data"]["journeys"] == []
        assert body["data"]["data_source"] == "live_graph"
        assert body["data"]["empty_reason"] == "no_scheduled_service"
        assert body["data"]["service_window_hint"] is not None
        assert "WAT" in body["data"]["service_window_hint"]
        assert body["data"]["next_service_departure_time"] is not None
        assert body["data"]["next_service_departure_time"].startswith("2026-12-08T")
        assert "No scheduled" in body["message"]
    finally:
        get_graph_provider().clear()


def test_disconnected_stops_return_no_connecting_route(client, db_session, tmp_path, monkeypatch):
    _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)
    provider = get_graph_provider()
    try:
        # Inject an isolated stop with zero incoming edges into the in-memory test graph
        g = provider.get_graph().copy()
        g.add_node("lag-isolated-island", name="Isolated Test Pier", lat=6.4001, lng=3.5501)
        provider._graph = g

        resp = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.6018,
                "origin_lng": 3.3515,
                "origin_bus_stop_id": "lag-ikeja",
                "destination_id": "lag-isolated-island",
                "departure_time": "2026-12-07T10:00:00+01:00",
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["success"] is False
        assert body["data"]["journeys"] == []
        assert body["data"]["empty_reason"] == "no_connecting_route"
        assert body["data"]["service_window_hint"] is None
    finally:
        provider.clear()


def test_oshodi_coordinates_resolve_to_lag_oshodi(client, db_session, tmp_path, monkeypatch):
    _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)
    try:
        resp = client.get(
            "/api/v1/location/resolve-origin",
            params={"lat": 6.5568, "lng": 3.3488, "accuracy": 10},
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["success"] is True
        assert body["data"]["bus_stop_id"] == "lag-oshodi"
        assert body["data"]["snapped"] is True
    finally:
        get_graph_provider().clear()


def test_walking_path_endpoint_handles_unconfigured_and_routed_responses(client, monkeypatch):
    from app.api.routers import routing as routing_router

    # Unconfigured ORS + unavailable OSRM -> honest available=False, never fabricates straight-line geometry
    monkeypatch.setattr(routing_router.settings, "OPENROUTESERVICE_API_KEY", None)
    monkeypatch.setattr(routing_router.settings, "WALKING_ROUTING_PROVIDER", "auto")
    monkeypatch.setattr(routing_router, "fetch_osrm_walking_route", lambda **kwargs: None)
    resp_unconf = client.get(
        "/api/v1/routing/walking-path",
        params={
            "origin_lat": 6.6050,
            "origin_lng": 3.3520,
            "dest_lat": 6.6018,
            "dest_lng": 3.3515,
        },
    )
    assert resp_unconf.status_code == 200
    data_unconf = resp_unconf.json()["data"]
    assert data_unconf["available"] is False
    assert data_unconf["coordinates"] == []

    # Explicitly disabled provider -> honest available=False without calling external routers
    monkeypatch.setattr(routing_router.settings, "WALKING_ROUTING_PROVIDER", "disabled")
    resp_disabled = client.get(
        "/api/v1/routing/walking-path",
        params={
            "origin_lat": 6.6050,
            "origin_lng": 3.3520,
            "dest_lat": 6.6018,
            "dest_lng": 3.3515,
        },
    )
    assert resp_disabled.status_code == 200
    assert resp_disabled.json()["data"]["available"] is False
    monkeypatch.setattr(routing_router.settings, "WALKING_ROUTING_PROVIDER", "auto")

    # Unconfigured ORS + OSRM Foot returning a real Lagos pedestrian path -> routed in-app!
    monkeypatch.setattr(
        routing_router,
        "fetch_osrm_walking_route",
        lambda **kwargs: {
            "coordinates": [
                [6.4478, 3.4744],
                [6.4472, 3.4730],
                [6.4474, 3.4723],
            ],
            "polyline": "mock_osrm_poly",
            "distance_meters": 540,
            "duration_minutes": 7,
            "steps": [
                {
                    "instruction": "Head west on Admiralty Way",
                    "distance_meters": 320,
                    "duration_seconds": 240,
                    "lat": 6.4478,
                    "lng": 3.4744,
                    "street_name": "Admiralty Way",
                    "maneuver_type": "depart",
                },
                {
                    "instruction": "Turn left onto Victoria Arobieke Street",
                    "distance_meters": 220,
                    "duration_seconds": 170,
                    "lat": 6.4472,
                    "lng": 3.4730,
                    "street_name": "Victoria Arobieke Street",
                    "maneuver_type": "turn",
                },
            ],
        },
    )
    resp_osrm = client.get(
        "/api/v1/routing/walking-path",
        params={
            "origin_lat": 6.4478,
            "origin_lng": 3.4744,
            "dest_lat": 6.4474,
            "dest_lng": 3.4723,
        },
    )
    assert resp_osrm.status_code == 200
    data_osrm = resp_osrm.json()["data"]
    assert data_osrm["available"] is True
    assert data_osrm["provider"] == "osrm_foot_osm"
    assert data_osrm["distance_meters"] == 540
    assert data_osrm["duration_minutes"] == 7
    assert len(data_osrm["coordinates"]) == 3
    assert len(data_osrm["steps"]) == 2
    assert data_osrm["steps"][1]["street_name"] == "Victoria Arobieke Street"
    assert data_osrm["steps"][1]["lat"] == 6.4472
    assert "OpenStreetMap" in (data_osrm["attribution"] or "")

    # Configured ORS key takes priority over OSRM Foot
    monkeypatch.setattr(routing_router.settings, "OPENROUTESERVICE_API_KEY", "test-ors-key")
    monkeypatch.setattr(
        routing_router,
        "fetch_ors_walking_route",
        lambda **kwargs: {
            "coordinates": [[6.6050, 3.3520], [6.6034, 3.3518], [6.6018, 3.3515]],
            "polyline": "mock_poly",
            "distance_meters": 410,
            "duration_minutes": 5,
            "steps": [
                {
                    "instruction": "Head south toward Ikeja Bus Terminal",
                    "distance_meters": 410,
                    "duration_seconds": 300,
                }
            ],
        },
    )
    resp_ok = client.get(
        "/api/v1/routing/walking-path",
        params={
            "origin_lat": 6.6050,
            "origin_lng": 3.3520,
            "dest_lat": 6.6018,
            "dest_lng": 3.3515,
        },
    )
    assert resp_ok.status_code == 200
    data_ok = resp_ok.json()["data"]
    assert data_ok["available"] is True
    assert data_ok["provider"] == "openrouteservice_heigit"
    assert data_ok["distance_meters"] == 410
    assert data_ok["duration_minutes"] == 5
    assert len(data_ok["coordinates"]) == 3
    assert len(data_ok["steps"]) == 1


def test_fetch_osrm_walking_route_parses_geojson_steps_and_caches(monkeypatch):
    from app.services.pipeline import road_geometry as rg

    rg.clear_walking_route_cache()
    http_calls = []

    class _FakeResp:
        def raise_for_status(self):
            return None

        def json(self):
            return {
                "code": "Ok",
                "routes": [
                    {
                        "distance": 482.4,
                        "duration": 360.0,
                        "geometry": {
                            "type": "LineString",
                            "coordinates": [
                                [3.4744, 6.4478],
                                [3.4730, 6.4472],
                                [3.4723, 6.4474],
                            ],
                        },
                        "legs": [
                            {
                                "steps": [
                                    {
                                        "name": "Admiralty Way",
                                        "distance": 300.0,
                                        "duration": 225.0,
                                        "maneuver": {
                                            "type": "depart",
                                            "modifier": "west",
                                            "location": [3.4744, 6.4478],
                                        },
                                    },
                                    {
                                        "name": "Victoria Arobieke Street",
                                        "distance": 182.4,
                                        "duration": 135.0,
                                        "maneuver": {
                                            "type": "turn",
                                            "modifier": "left",
                                            "location": [3.4730, 6.4472],
                                        },
                                    },
                                    {
                                        "name": "",
                                        "distance": 0.0,
                                        "duration": 0.0,
                                        "maneuver": {
                                            "type": "arrive",
                                            "location": [3.4723, 6.4474],
                                        },
                                    },
                                ]
                            }
                        ],
                    }
                ],
            }

    class _FakeClient:
        def __init__(self, timeout=8.0):
            self.timeout = timeout

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def get(self, url, params=None, headers=None):
            http_calls.append({"url": url, "params": params, "headers": headers})
            return _FakeResp()

    monkeypatch.setattr(rg.httpx, "Client", _FakeClient)
    monkeypatch.setattr(rg, "_osrm_last_request_monotonic", 0.0)

    first = rg.fetch_osrm_walking_route(6.4478, 3.4744, 6.4474, 3.4723, cache_ttl_seconds=300)
    assert first is not None
    assert first["distance_meters"] == 482
    assert first["duration_minutes"] == 6
    assert first["coordinates"][0] == [6.4478, 3.4744]
    assert first["coordinates"][-1] == [6.4474, 3.4723]
    assert len(first["steps"]) == 3
    assert "Admiralty Way" in first["steps"][0]["instruction"]
    assert "Turn left onto Victoria Arobieke Street" == first["steps"][1]["instruction"]
    assert first["steps"][1]["lat"] == 6.4472
    assert first["steps"][1]["lng"] == 3.4730
    assert first["steps"][2]["instruction"] == "Arrive at your stop or destination"
    assert len(http_calls) == 1
    assert "User-Agent" in http_calls[0]["headers"]
    assert http_calls[0]["headers"]["Referer"] == "https://rydr.ng"

    # Second identical call hits TTL cache (zero extra upstream HTTP requests)
    assert first["cached"] is False
    second = rg.fetch_osrm_walking_route(6.4478, 3.4744, 6.4474, 3.4723, cache_ttl_seconds=300)
    assert second["cached"] is True
    assert second["coordinates"] == first["coordinates"]
    assert second["steps"] == first["steps"]
    assert second["distance_meters"] == first["distance_meters"]
    assert len(http_calls) == 1
    rg.clear_walking_route_cache()


def test_ors_base_url_normalization_and_primary_foot_walking_caching_and_quota(monkeypatch):
    import pytest
    from app.services.pipeline import road_geometry as rg

    rg.clear_walking_route_cache()

    # Official HeiGIT host normalization (accepts bare host and full service prefix, rejects deprecated host)
    assert rg.normalize_ors_base_url("https://api.heigit.org") == "https://api.heigit.org/openrouteservice"
    assert rg.normalize_ors_base_url("https://api.heigit.org/") == "https://api.heigit.org/openrouteservice"
    assert (
        rg.normalize_ors_base_url("https://api.heigit.org/openrouteservice/")
        == "https://api.heigit.org/openrouteservice"
    )
    with pytest.raises(ValueError, match="Deprecated OpenRouteService host"):
        rg.normalize_ors_base_url("https://api.openrouteservice.org")

    http_calls = []

    class _FakeORSResp:
        status_code = 200
        headers = {"x-ratelimit-remaining": "38"}

        def json(self):
            return {
                "type": "FeatureCollection",
                "features": [
                    {
                        "type": "Feature",
                        "geometry": {
                            "type": "LineString",
                            "coordinates": [
                                [3.46204, 6.44716],
                                [3.46850, 6.44730],
                                [3.47230, 6.44740],
                            ],
                        },
                        "properties": {
                            "summary": {"distance": 1152.6, "duration": 830.0},
                            "segments": [
                                {
                                    "steps": [
                                        {
                                            "instruction": "Head east on Admiralty Way",
                                            "name": "Admiralty Way",
                                            "distance": 740.2,
                                            "duration": 530.0,
                                            "type": 10,
                                            "way_points": [0, 1],
                                        },
                                        {
                                            "instruction": "Turn right onto Victoria Arobieke Street",
                                            "name": "Victoria Arobieke Street",
                                            "distance": 412.4,
                                            "duration": 300.0,
                                            "type": 1,
                                            "way_points": [1, 2],
                                        },
                                        {
                                            "instruction": "Arrive at Lekki Phase 1 Bus Stop",
                                            "name": "-",
                                            "distance": 0.0,
                                            "duration": 0.0,
                                            "type": 9,
                                            "way_points": [2, 2],
                                        },
                                    ]
                                }
                            ],
                        },
                    }
                ],
            }

    class _FakeORSClient:
        def __init__(self, timeout=None):
            self.timeout = timeout

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, url, json=None, headers=None):
            http_calls.append({"url": url, "json": json, "headers": headers})
            return _FakeORSResp()

    monkeypatch.setattr(rg.httpx, "Client", _FakeORSClient)

    first = rg.fetch_ors_walking_route(
        origin_lat=6.44716,
        origin_lng=3.46204,
        dest_lat=6.44740,
        dest_lng=3.47230,
        api_key="ors-secret-test-key",
        base_url="https://api.heigit.org",
        cache_ttl_seconds=300,
    )
    assert first is not None
    assert first["cached"] is False
    assert first["distance_meters"] == 1153
    assert first["duration_minutes"] == 14
    assert first["coordinates"][0] == [6.44716, 3.46204]
    assert first["coordinates"][-1] == [6.44740, 3.47230]
    assert len(first["steps"]) == 3
    assert first["steps"][0]["maneuver_type"] == "depart"
    assert first["steps"][1]["maneuver_type"] == "turn_right"
    assert first["steps"][1]["street_name"] == "Victoria Arobieke Street"
    assert first["steps"][2]["maneuver_type"] == "arrive"
    assert first["steps"][2]["street_name"] is None
    assert len(http_calls) == 1
    assert (
        http_calls[0]["url"]
        == "https://api.heigit.org/openrouteservice/v2/directions/foot-walking/geojson"
    )
    assert http_calls[0]["headers"]["Authorization"] == "ors-secret-test-key"
    assert http_calls[0]["json"]["coordinates"] == [[3.46204, 6.44716], [3.47230, 6.44740]]
    assert http_calls[0]["json"]["instructions"] is True

    # Repeat call hits server-side TTL cache (0 extra ORS quota consumed)
    second = rg.fetch_ors_walking_route(
        origin_lat=6.44716,
        origin_lng=3.46204,
        dest_lat=6.44740,
        dest_lng=3.47230,
        api_key="ors-secret-test-key",
        base_url="https://api.heigit.org",
        cache_ttl_seconds=300,
    )
    assert second["cached"] is True
    assert second["coordinates"] == first["coordinates"]
    assert len(http_calls) == 1
    rg.clear_walking_route_cache()


def test_ors_rate_limit_and_auth_error_trigger_cooldown_and_osrm_fallback_without_leaking_key(
    client, monkeypatch
):
    from app.api.routers import routing as routing_router
    from app.services.pipeline import road_geometry as rg

    rg.clear_walking_route_cache()
    secret_key = "ors-super-secret-do-not-leak-999"
    ors_http_attempts = []

    class _Fake429Resp:
        status_code = 429
        headers = {"Retry-After": "45"}

        def json(self):
            return {"error": "Rate limit exceeded"}

    class _Fake429Client:
        def __init__(self, timeout=None):
            self.timeout = timeout

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, url, json=None, headers=None):
            ors_http_attempts.append(url)
            return _Fake429Resp()

    monkeypatch.setattr(rg.httpx, "Client", _Fake429Client)
    monkeypatch.setattr(routing_router.settings, "OPENROUTESERVICE_API_KEY", secret_key)
    monkeypatch.setattr(routing_router.settings, "WALKING_ROUTING_PROVIDER", "auto")
    monkeypatch.setattr(
        routing_router,
        "fetch_osrm_walking_route",
        lambda **kwargs: {
            "coordinates": [[6.44716, 3.46204], [6.44730, 3.46850], [6.44740, 3.47230]],
            "polyline": "fallback_osrm_poly",
            "distance_meters": 1180,
            "duration_minutes": 15,
            "steps": [
                {
                    "instruction": "Start walking along Admiralty Way",
                    "distance_meters": 1180,
                    "duration_seconds": 900,
                    "lat": 6.44716,
                    "lng": 3.46204,
                    "street_name": "Admiralty Way",
                    "maneuver_type": "depart",
                }
            ],
            "cached": False,
        },
    )

    # First request hits ORS 429 -> seamlessly falls back to FOSSGIS OSRM Foot
    resp1 = client.get(
        "/api/v1/routing/walking-path",
        params={
            "origin_lat": 6.44716,
            "origin_lng": 3.46204,
            "dest_lat": 6.44740,
            "dest_lng": 3.47230,
        },
    )
    assert resp1.status_code == 200
    body1 = resp1.json()["data"]
    assert body1["available"] is True
    assert body1["provider"] == "osrm_foot_osm"
    assert body1["provider_label"] == "OSRM Foot (Fallback)"
    assert body1["fallback_used"] is True
    assert "429" in (body1["primary_provider_notice"] or "")
    assert secret_key not in json.dumps(resp1.json())
    assert len(ors_http_attempts) == 1

    # Second request during 429 cooldown skips ORS HTTP immediately and fails over to OSRM
    resp2 = client.get(
        "/api/v1/routing/walking-path",
        params={
            "origin_lat": 6.6050,
            "origin_lng": 3.3520,
            "dest_lat": 6.6018,
            "dest_lng": 3.3515,
        },
    )
    assert resp2.status_code == 200
    assert resp2.json()["data"]["provider"] == "osrm_foot_osm"
    assert resp2.json()["data"]["fallback_used"] is True
    assert len(ors_http_attempts) == 1  # Cooldown prevented redundant ORS call!
    rg.clear_walking_route_cache()
