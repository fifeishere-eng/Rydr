import json
import pytest


def test_ors_base_url_normalization_and_primary_foot_walking_caching(monkeypatch):
    from app.services.pipeline import road_geometry as rg

    rg.clear_walking_route_cache()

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
    assert first["cached"] is False
    assert first["distance_meters"] == 482
    assert first["duration_minutes"] == 6
    assert first["coordinates"][0] == [6.4478, 3.4744]
    assert first["steps"][1]["instruction"] == "Turn left onto Victoria Arobieke Street"
    assert first["steps"][2]["instruction"] == "Arrive at your stop or destination"
    assert len(http_calls) == 1

    second = rg.fetch_osrm_walking_route(6.4478, 3.4744, 6.4474, 3.4723, cache_ttl_seconds=300)
    assert second["cached"] is True
    assert second["coordinates"] == first["coordinates"]
    assert len(http_calls) == 1
    rg.clear_walking_route_cache()


def test_walking_path_endpoint_ors_primary_osrm_fallback_and_unavailable(client, monkeypatch):
    from app.api.routers import routing as routing_router
    from app.services.pipeline import road_geometry as rg

    rg.clear_walking_route_cache()

    # 1. Unconfigured ORS + unavailable OSRM -> honest available=False, never fabricates straight line
    monkeypatch.setattr(routing_router.settings, "OPENROUTESERVICE_API_KEY", None)
    monkeypatch.setattr(routing_router.settings, "WALKING_ROUTING_PROVIDER", "auto")
    monkeypatch.setattr(routing_router, "fetch_osrm_walking_route", lambda **kwargs: None)
    resp_unconf = client.get(
        "/api/v1/routing/walking-path",
        params={"origin_lat": 6.6050, "origin_lng": 3.3520, "dest_lat": 6.6018, "dest_lng": 3.3515},
    )
    assert resp_unconf.status_code == 200
    assert resp_unconf.json()["data"]["available"] is False
    assert resp_unconf.json()["data"]["coordinates"] == []

    # 2. Explicitly disabled provider
    monkeypatch.setattr(routing_router.settings, "WALKING_ROUTING_PROVIDER", "disabled")
    resp_dis = client.get(
        "/api/v1/routing/walking-path",
        params={"origin_lat": 6.6050, "origin_lng": 3.3520, "dest_lat": 6.6018, "dest_lng": 3.3515},
    )
    assert resp_dis.status_code == 200
    assert resp_dis.json()["data"]["available"] is False
    monkeypatch.setattr(routing_router.settings, "WALKING_ROUTING_PROVIDER", "auto")

    # 3. Configured ORS primary succeeds
    monkeypatch.setattr(routing_router.settings, "OPENROUTESERVICE_API_KEY", "test-ors-key")
    monkeypatch.setattr(
        routing_router,
        "fetch_ors_walking_route",
        lambda **kwargs: {
            "coordinates": [[6.44716, 3.46204], [6.44730, 3.46850], [6.44740, 3.47230]],
            "polyline": "mock_ors_poly",
            "distance_meters": 1153,
            "duration_minutes": 14,
            "steps": [
                {
                    "instruction": "Head east on Admiralty Way",
                    "distance_meters": 1153,
                    "duration_seconds": 830,
                    "lat": 6.44716,
                    "lng": 3.46204,
                    "street_name": "Admiralty Way",
                    "maneuver_type": "depart",
                }
            ],
            "cached": False,
        },
    )
    resp_ors = client.get(
        "/api/v1/routing/walking-path",
        params={"origin_lat": 6.44716, "origin_lng": 3.46204, "dest_lat": 6.44740, "dest_lng": 3.47230},
    )
    assert resp_ors.status_code == 200
    data_ors = resp_ors.json()["data"]
    assert data_ors["available"] is True
    assert data_ors["provider"] == "openrouteservice_heigit"
    assert data_ors["provider_label"] == "OpenRouteService (HeiGIT)"
    assert data_ors["fallback_used"] is False
    assert "OpenRouteService" in (data_ors["attribution"] or "")


def test_ors_429_triggers_cooldown_and_osrm_fallback_without_leaking_secret(client, monkeypatch):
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

    resp1 = client.get(
        "/api/v1/routing/walking-path",
        params={"origin_lat": 6.44716, "origin_lng": 3.46204, "dest_lat": 6.44740, "dest_lng": 3.47230},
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

    # Second call during 429 cooldown fails over directly to OSRM without calling ORS again
    resp2 = client.get(
        "/api/v1/routing/walking-path",
        params={"origin_lat": 6.6050, "origin_lng": 3.3520, "dest_lat": 6.6018, "dest_lng": 3.3515},
    )
    assert resp2.status_code == 200
    assert resp2.json()["data"]["provider"] == "osrm_foot_osm"
    assert resp2.json()["data"]["fallback_used"] is True
    assert len(ors_http_attempts) == 1
    rg.clear_walking_route_cache()
