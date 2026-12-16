"""
Phase B — Lagos-only service-area enforcement regression tests (offline, deterministic).

Covers the shared validator (authoritative Lagos State Admin-1 polygon), locality-intent
(homonym) handling, provider-result gating, and endpoint integration (search, resolve,
reverse, resolve-origin, nearby-stops, routing, dashboard).
"""
import json
import math
from typing import List

import pytest

from app.schemas.search import AddressComponents, SearchResult
from app.services.search.geocoding import (
    CompositeGeocodingProvider,
    GeocodingOutcome,
    GeocodingProvider,
    NominatimGeocodingProvider,
    OpenRouteServicePeliasProvider,
    PhotonGeocodingProvider,
    ReverseGeocodingOutcome,
    set_geocoding_provider_for_tests,
)
from app.services.service_area import (
    DEFAULT_LAGOS_GEOJSON_PATH,
    STATUS_INVALID_COORDINATES,
    STATUS_OUTSIDE_SERVICE_AREA,
    STATUS_VALID,
    ServiceAreaValidator,
    detect_out_of_lagos_intent,
    get_service_area_bounds,
    validate_service_area_point,
)


# ---------------------------------------------------------------------------
# 1. Validator: boundary dataset, provenance, point-in-polygon, invalid input
# ---------------------------------------------------------------------------

def test_boundary_dataset_provenance_and_crs():
    raw = json.loads(DEFAULT_LAGOS_GEOJSON_PATH.read_text(encoding="utf-8"))
    meta = raw["metadata"]
    assert meta["administrative_level"] == "ADM1"
    assert meta["state_iso"] == "NG-LA"
    assert meta["buffer_meters"] == 0
    assert "CC BY 4.0" in meta["boundary_license"]
    assert meta["geometry_preserved_unmodified"] is True
    assert meta["upstream_sha256"]
    assert "EPSG:4326" in meta["crs"]
    assert raw["crs"]["properties"]["name"].endswith("CRS84")


@pytest.mark.parametrize(
    "label,lat,lng",
    [
        ("Ikeja City Mall", 6.6143785, 3.357768),
        ("Victoria Island", 6.4281, 3.4219),
        ("Magodo Phase 2", 6.6184563, 3.3654756),
        ("Lekki Phase 1", 6.4474, 3.4723),
        ("Badagry", 6.4150, 2.8813),
        ("Epe", 6.5841, 3.9834),
        ("Ikorodu", 6.6194, 3.5105),
    ],
)
def test_valid_lagos_points_inside_polygon(label, lat, lng):
    res = validate_service_area_point(lat, lng)
    assert res.status == STATUS_VALID, label
    assert res.is_valid and res.in_service_area


@pytest.mark.parametrize(
    "label,lat,lng",
    [
        ("Wuse II, Abuja", 9.0765, 7.4760),
        ("Seattle, WA", 47.6062, -122.3321),
        ("Ibadan", 7.3775, 3.9470),
        ("Mowe (Ogun)", 6.8096, 3.4375),
        ("Sango Ota (Ogun)", 6.7077, 3.2461),
        ("Abeokuta (Ogun)", 7.1475, 3.3619),
        ("Covenant University, Ota (Ogun)", 6.6719, 3.1573),
    ],
)
def test_outside_points_rejected_with_distance(label, lat, lng):
    res = validate_service_area_point(lat, lng)
    assert res.status == STATUS_OUTSIDE_SERVICE_AREA, label
    assert not res.is_valid
    assert res.distance_to_boundary_meters is not None and res.distance_to_boundary_meters > 0


def test_boundary_vertex_is_covered_and_just_outside_is_rejected():
    raw = json.loads(DEFAULT_LAGOS_GEOJSON_PATH.read_text(encoding="utf-8"))
    ring = raw["features"][0]["geometry"]["coordinates"][0]
    vx, vy = ring[10]
    on_boundary = validate_service_area_point(vy, vx)
    assert on_boundary.is_valid, "A point exactly on a boundary vertex must be covered"

    # Controlled square fixture for deterministic edge behaviour (does not touch the real dataset)
    square = {
        "type": "Feature",
        "geometry": {"type": "Polygon", "coordinates": [[[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]]]},
    }
    for use_shapely in (True, False):
        v = ServiceAreaValidator(square, use_shapely=use_shapely)
        assert v.validate_point(0.5, 0.5).is_valid
        edge = v.validate_point(0.5, 0.0)
        assert edge.is_valid and edge.on_boundary
        assert v.validate_point(0.5, -0.0001).status == STATUS_OUTSIDE_SERVICE_AREA
        assert v.validate_point(0.5, 1.0001).status == STATUS_OUTSIDE_SERVICE_AREA


def test_pure_python_and_shapely_engines_agree_on_real_polygon():
    v_py = ServiceAreaValidator.from_geojson_file(DEFAULT_LAGOS_GEOJSON_PATH, use_shapely=False)
    v_sh = ServiceAreaValidator.from_geojson_file(DEFAULT_LAGOS_GEOJSON_PATH, use_shapely=True)
    pts = [(6.6143, 3.3577), (6.4281, 3.4219), (6.8096, 3.4375), (6.6719, 3.1573), (9.07, 7.47), (6.5, 3.0), (6.45, 4.2)]
    for lat, lng in pts:
        assert v_py.validate_point(lat, lng).status == v_sh.validate_point(lat, lng).status


@pytest.mark.parametrize(
    "lat,lng",
    [
        (None, 3.3),
        (6.5, None),
        (None, None),
        (float("nan"), 3.3),
        (6.5, float("inf")),
        (float("-inf"), 3.3),
        ("abc", 3.3),
        ("", ""),
        (True, 3.3),
        (91.0, 3.3),
        (6.5, 181.0),
        (-91, 0),
    ],
)
def test_invalid_coordinates_distinguished(lat, lng):
    res = validate_service_area_point(lat, lng)
    assert res.status == STATUS_INVALID_COORDINATES
    assert not res.is_valid and not res.in_service_area


def test_bounds_are_derived_from_polygon_envelope_not_broad_sw_nigeria():
    b = get_service_area_bounds()
    assert 2.6 < b.min_lng < 2.8 and 4.3 < b.max_lng < 4.4
    assert 6.3 < b.min_lat < 6.4 and 6.65 < b.max_lat < 6.75
    # Tighter than the previous 6.15..7.35 / 2.50..4.65 SW Nigeria box
    assert b.max_lat < 7.35 and b.min_lat > 6.15


# ---------------------------------------------------------------------------
# 2. Locality intent / homonyms
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    "query",
    [
        "Wuse II, Abuja",
        "Seattle, Washington",
        "Ibadan",
        "Bodija, Ibadan",
        "Mowe, Ogun State",
        "Covenant University, Ota",
        "Maitama, Abuja",
        "10 Main Street, Washington State",
        "Garki Abuja",
        "Port Harcourt",
        "London, UK",
    ],
)
def test_explicit_out_of_lagos_intent_detected(query):
    assert detect_out_of_lagos_intent(query).is_outside, query


@pytest.mark.parametrize(
    "query",
    [
        "Abuja Street, Banana Island, Lagos",
        "Abuja Street, Ikoyi",
        "12a Seattle Residences, Victoria Island",
        "Seattle Residences, Victoria Island, Lagos",
        "Kano Street, Ebute Metta",
        "Ibadan Road, Ikeja, Lagos",
        "Lagos-Ibadan Expressway, Ojota",
        "Ogun Road, Abule Egba, Lagos",
        "Osapa London, Lekki",
        "16 Senator Akin Olasunkanmi Street, Magodo Phase 2",
        "Shoprite, Ikeja City Mall, Alausa, Lagos",
        "Maryland, Lagos",
        "Block C",
    ],
)
def test_legitimate_lagos_homonyms_not_rejected(query):
    assert not detect_out_of_lagos_intent(query).is_outside, query


# ---------------------------------------------------------------------------
# 3. Provider behaviour (mocked HTTP)
# ---------------------------------------------------------------------------

class _Resp:
    def __init__(self, payload, status_code=200):
        self._p = payload
        self.status_code = status_code

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")

    def json(self):
        return self._p


def _photon_feature(name, lat, lng, **props):
    base = {
        "name": name,
        "city": "Lagos",
        "state": "Lagos",
        "country": "Nigeria",
        "osm_type": "W",
        "osm_id": abs(hash((name, lat, lng))) % 10_000_000,
        "osm_key": "highway",
        "osm_value": "residential",
        "type": "street",
    }
    base.update(props)
    return {"geometry": {"coordinates": [lng, lat]}, "properties": base}


def _install_photon_mock(monkeypatch, features, seen):
    class _Client:
        def __init__(self, *a, **k):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def get(self, url, params=None, headers=None, timeout=None):
            seen.append(dict(params or {}))
            return _Resp({"features": features})

    monkeypatch.setattr("app.services.search.geocoding.httpx.Client", _Client)


def test_photon_sends_lagos_polygon_envelope_bbox_not_sw_nigeria(monkeypatch):
    seen: List[dict] = []
    _install_photon_mock(monkeypatch, [_photon_feature("Glover Road", 6.4500, 3.4300)], seen)
    PhotonGeocodingProvider(cache_ttl_seconds=0).autocomplete("Glover Road, Ikoyi")
    assert seen and seen[0]["bbox"] == get_service_area_bounds().as_photon_bbox()
    assert seen[0]["bbox"] != "2.50,6.15,4.65,7.35"


def test_photon_rejects_out_of_area_provider_results(monkeypatch):
    seen: List[dict] = []
    feats = [
        # Ogun State point still inside the previous SW-Nigeria box
        _photon_feature("Glover Road", 6.8096, 3.4375, state="Ogun", city="Mowe"),
        # Overseas leak
        _photon_feature("Glover Road", 47.6062, -122.3321, state="Washington", country="United States"),
    ]
    _install_photon_mock(monkeypatch, feats, seen)
    out = PhotonGeocodingProvider(cache_ttl_seconds=0).autocomplete("Glover Road, Ikoyi")
    assert out.results == []


def test_photon_keeps_in_lagos_result_alongside_outside_noise(monkeypatch):
    seen: List[dict] = []
    feats = [
        _photon_feature("Glover Road", 6.8096, 3.4375, state="Ogun", city="Mowe"),
        _photon_feature("Glover Road", 6.4500, 3.4300, district="Ikoyi"),
    ]
    _install_photon_mock(monkeypatch, feats, seen)
    out = PhotonGeocodingProvider(cache_ttl_seconds=0).autocomplete("Glover Road, Ikoyi")
    assert len(out.results) == 1
    assert out.results[0].latitude == pytest.approx(6.45)
    assert out.results[0].service_area_status == STATUS_VALID


def test_photon_explicit_out_of_lagos_query_makes_no_upstream_call(monkeypatch):
    seen: List[dict] = []
    _install_photon_mock(monkeypatch, [_photon_feature("Abuja Street", 6.4651, 3.4511)], seen)
    p = PhotonGeocodingProvider(cache_ttl_seconds=0)
    for q in ("Wuse II, Abuja", "Seattle, Washington"):
        out = p.autocomplete(q)
        assert out.results == []
        assert out.outside_service_area is True
    assert seen == []


def test_ors_pelias_sends_lagos_rect_and_rejects_out_of_area_features(monkeypatch):
    seen: List[dict] = []

    class _Client:
        def __init__(self, *a, **k):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def get(self, url, params=None, headers=None, timeout=None):
            seen.append({"url": url, "params": dict(params or {})})
            return _Resp(
                {
                    "features": [
                        {
                            "geometry": {"coordinates": [3.4375, 6.8096]},
                            "properties": {
                                "gid": "pelias:ogun",
                                "layer": "street",
                                "name": "Glover Road",
                                "street": "Glover Road",
                                "region": "Ogun",
                                "country": "Nigeria",
                            },
                        },
                        {
                            "geometry": {"coordinates": [3.4300, 6.4500]},
                            "properties": {
                                "gid": "pelias:ikoyi",
                                "layer": "street",
                                "name": "Glover Road",
                                "street": "Glover Road",
                                "neighbourhood": "Ikoyi",
                                "locality": "Lagos",
                                "region": "Lagos",
                                "country": "Nigeria",
                            },
                        },
                    ]
                }
            )

    monkeypatch.setattr("app.services.search.geocoding.httpx.Client", _Client)
    pelias = OpenRouteServicePeliasProvider(api_key="test-ors-key", cache_ttl_seconds=0)

    # Explicit out-of-Lagos query short-circuits without calling Pelias
    out_ext = pelias.autocomplete("Wuse II, Abuja")
    assert out_ext.results == []
    assert out_ext.outside_service_area is True
    assert seen == []

    # Valid Lagos query sends Lagos polygon rect bounds and keeps only the in-Lagos feature
    out_ac = pelias.autocomplete("Glover Road, Ikoyi")
    assert len(out_ac.results) == 1
    assert out_ac.results[0].latitude == pytest.approx(6.45)
    assert out_ac.results[0].service_area_status == STATUS_VALID
    expected_rect = get_service_area_bounds().as_pelias_rect_params()
    assert seen[0]["params"]["boundary.country"] == "NGA"
    for k, v in expected_rect.items():
        assert seen[0]["params"][k] == v

    # /search also attaches Lagos polygon rect bounds
    out_search = pelias.resolve_address("Glover Road, Ikoyi")
    assert len(out_search.results) == 1
    for k, v in expected_rect.items():
        assert seen[-1]["params"][k] == v


def test_nominatim_sends_polygon_viewbox_and_drops_ogun_results(monkeypatch):
    seen: List[dict] = []

    class _Client:
        def __init__(self, *a, **k):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def get(self, url, params=None, headers=None, timeout=None):
            seen.append(dict(params or {}))
            return _Resp(
                [
                    {
                        "osm_type": "way", "osm_id": 1, "lat": "6.8096", "lon": "3.4375",
                        "category": "highway", "type": "residential", "name": "Library Road",
                        "display_name": "Library Road, Mowe, Ogun, Nigeria",
                        "address": {"road": "Library Road", "town": "Mowe", "state": "Ogun", "country": "Nigeria"},
                    }
                ]
            )

    monkeypatch.setattr("app.services.search.geocoding.httpx.Client", _Client)
    nom = NominatimGeocodingProvider(min_interval_seconds=0.0)
    out = nom.resolve_address("Library Road, Ikeja")
    assert out.results == []
    assert out.outside_service_area is True
    assert seen[0]["viewbox"] == get_service_area_bounds().as_nominatim_viewbox()
    assert seen[0]["bounded"] == "1"


def test_provider_failure_never_bypasses_validation(monkeypatch):
    class _Boom:
        def __init__(self, *a, **k):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def get(self, *a, **k):
            raise RuntimeError("down")

    monkeypatch.setattr("app.services.search.geocoding.httpx.Client", _Boom)
    out = PhotonGeocodingProvider(cache_ttl_seconds=0).autocomplete("Glover Road, Ikoyi")
    assert out.results == [] and out.status == "unavailable"
    assert out.outside_service_area is False


def test_reverse_geocode_outside_area_never_calls_upstream(monkeypatch):
    calls = []

    class _Client:
        def __init__(self, *a, **k):
            calls.append("init")

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def get(self, *a, **k):
            calls.append("get")
            return _Resp({"features": []})

    monkeypatch.setattr("app.services.search.geocoding.httpx.Client", _Client)
    out = PhotonGeocodingProvider(cache_ttl_seconds=0).reverse(9.0765, 7.4760)
    assert out.result is None and out.outside_service_area is True
    assert calls == []


# ---------------------------------------------------------------------------
# 4. Endpoint integration with a deterministic fake geocoder
# ---------------------------------------------------------------------------

def _sr(name, lat, lng, precision="building", category="address", **kw):
    return SearchResult(
        id=f"fake:{name}:{lat}",
        name=name,
        type="Address",
        latitude=lat,
        longitude=lng,
        category=category,
        precision=precision,
        provider="photon_osm",
        address_components=AddressComponents(state="Lagos", country="Nigeria"),
        **kw,
    )


class _FakeGeocoder(GeocodingProvider):
    provider_id = "photon_osm"
    attribution = "test"

    def __init__(self, results=None, reverse_result=None):
        self._results = results or []
        self._reverse = reverse_result
        self.calls = 0

    def autocomplete(self, query, *, lat=None, lng=None, limit=8):
        self.calls += 1
        return GeocodingOutcome(results=list(self._results), provider=self.provider_id, status="ok")

    def reverse(self, lat, lng):
        self.calls += 1
        return ReverseGeocodingOutcome(result=self._reverse, provider=self.provider_id, status="ok")


@pytest.fixture
def fake_geocoder():
    fake = _FakeGeocoder()
    set_geocoding_provider_for_tests(fake)
    yield fake
    set_geocoding_provider_for_tests(None)


def test_resolve_valid_lagos_address_proceeds(client, fake_geocoder):
    fake_geocoder._results = [_sr("Ikeja City Mall", 6.6143785, 3.357768)]
    r = client.get("/api/v1/search/resolve", params={"q": "Ikeja City Mall Lagos"})
    data = r.json()["data"]
    assert r.status_code == 200
    assert data["service_area_status"] == "valid"
    assert data["resolved"]["name"] == "Ikeja City Mall"


def test_resolve_drops_out_of_area_provider_hit_and_reports_outside(client, fake_geocoder):
    # Homonym leak: provider returns Abuja Street (Lagos) for a query without out-of-Lagos intent
    # but also an Ogun coordinate; only the in-Lagos coordinate may be returned.
    fake_geocoder._results = [_sr("Glover Road", 6.8096, 3.4375)]
    r = client.get("/api/v1/search/resolve", params={"q": "Glover Road Mowe junction"})
    data = r.json()["data"]
    assert data["resolved"] is None
    assert data["service_area_status"] == "outside_service_area"


def test_resolve_explicit_out_of_lagos_intent_never_substituted_by_lagos_homonym(client, fake_geocoder):
    fake_geocoder._results = [_sr("Abuja Street", 6.4651809, 3.4510965, precision="street", category="street")]
    for q in ("Wuse II, Abuja", "Seattle, Washington"):
        r = client.get("/api/v1/search/resolve", params={"q": q})
        data = r.json()["data"]
        assert data["resolved"] is None, q
        assert data["service_area_status"] == "outside_service_area", q
        assert data["nearby_stops"] == []
    assert fake_geocoder.calls == 0


def test_resolve_legitimate_lagos_homonym_still_resolves(client, fake_geocoder):
    fake_geocoder._results = [_sr("Abuja Street", 6.4651809, 3.4510965, precision="street", category="street")]
    r = client.get("/api/v1/search/resolve", params={"q": "Abuja Street, Banana Island, Lagos"})
    data = r.json()["data"]
    assert data["resolved"]["name"] == "Abuja Street"
    assert data["service_area_status"] == "valid"


def test_resolve_unresolved_lagos_address_is_distinct_from_outside(client, fake_geocoder):
    fake_geocoder._results = []
    r = client.get("/api/v1/search/resolve", params={"q": "999 Zyxwvut Imaginary Crescent, Lagos"})
    data = r.json()["data"]
    assert data["resolved"] is None
    assert data["service_area_status"] == "unresolved"


def test_resolve_approximate_lagos_neighbourhood_requires_pin_confirmation(client, fake_geocoder):
    fake_geocoder._results = [
        _sr("Agidingbi", 6.6222623, 3.3556086, precision="neighbourhood", category="neighbourhood",
            needs_pin_confirmation=True)
    ]
    r = client.get("/api/v1/search/resolve", params={"q": "Agidingbi, Ikeja, Lagos"})
    res = r.json()["data"]["resolved"]
    assert res["name"] == "Agidingbi"
    assert res["is_exact"] is False
    assert res["needs_pin_confirmation"] is True


def test_search_autocomplete_outside_intent_and_invalid_bias(client, fake_geocoder):
    r = client.get("/api/v1/search", params={"q": "Wuse II, Abuja"})
    d = r.json()["data"]
    assert d["suggestions"] == [] and d["service_area_status"] == "outside_service_area"

    # lat only -> invalid
    r2 = client.get("/api/v1/search", params={"q": "Ikeja", "lat": 6.6})
    assert r2.status_code == 422


def test_reverse_geocode_outside_and_inside(client, fake_geocoder):
    out = client.get("/api/v1/search/reverse", params={"lat": 9.0765, "lng": 7.4760}).json()["data"]
    assert out["in_service_area"] is False
    assert out["service_area_status"] == "outside_service_area"
    assert out["location"]["service_area_status"] == "outside_service_area"
    assert fake_geocoder.calls == 0

    fake_geocoder._reverse = _sr("Glover Road", 6.45, 3.43, precision="street", category="street")
    ok = client.get("/api/v1/search/reverse", params={"lat": 6.45, "lng": 3.43}).json()["data"]
    assert ok["in_service_area"] is True and ok["service_area_status"] == "valid"


def test_resolve_origin_and_nearby_stops_outside_and_invalid(client):
    o = client.get("/api/v1/location/resolve-origin", params={"lat": 6.6719, "lng": 3.1573, "accuracy": 20})
    assert o.status_code == 200
    body = o.json()["data"]
    assert body["in_service_area"] is False and body["service_area_status"] == "outside_service_area"
    assert body["snapped"] is False and body["bus_stop_id"] is None

    ns = client.get("/api/v1/location/nearby-stops", params={"lat": 6.6719, "lng": 3.1573})
    assert ns.status_code == 200 and ns.json()["data"] == []

    bad = client.get("/api/v1/location/nearby-stops", params={"lat": "nan", "lng": 3.3})
    assert bad.status_code == 422
    bad2 = client.get("/api/v1/location/resolve-origin", params={"lat": 95, "lng": 3.3, "accuracy": 5})
    assert bad2.status_code in (400, 422)


def test_routing_rejects_outside_origin_and_destination_before_generation(client):
    base = {"departure_time": "2026-12-07T10:00:00+01:00"}
    # Outside destination (Abuja)
    r = client.post(
        "/api/v1/routing/generate",
        json={**base, "origin_lat": 6.6018, "origin_lng": 3.3515, "destination_lat": 9.0765,
              "destination_lng": 7.4760, "destination_name": "Wuse II"},
    )
    b = r.json()
    assert r.status_code == 200 and b["success"] is False
    assert b["data"]["empty_reason"] == "outside_service_area"
    assert b["data"]["coverage_detail"]["outside_side"] == "destination"

    # Outside origin (Ota)
    r2 = client.post(
        "/api/v1/routing/generate",
        json={**base, "origin_lat": 6.6719, "origin_lng": 3.1573, "destination_lat": 6.4281,
              "destination_lng": 3.4219},
    )
    assert r2.json()["data"]["empty_reason"] == "outside_service_area"
    assert r2.json()["data"]["coverage_detail"]["outside_side"] == "origin"

    # Both
    r3 = client.post(
        "/api/v1/routing/generate",
        json={**base, "origin_lat": 6.6719, "origin_lng": 3.1573, "destination_lat": 9.0765,
              "destination_lng": 7.4760},
    )
    assert r3.json()["data"]["coverage_detail"]["outside_side"] == "both"

    # Reroute
    rr = client.post(
        "/api/v1/routing/reroute",
        json={"current_lat": 9.0765, "current_lng": 7.4760, "destination_lat": 6.4281,
              "destination_lng": 3.4219, "previous_journey_id": "p1"},
    )
    assert rr.json()["data"]["empty_reason"] == "outside_service_area"


def test_routing_invalid_and_half_destination_coordinates_rejected(client):
    r = client.post(
        "/api/v1/routing/generate",
        json={"origin_lat": 6.6, "origin_lng": 3.35, "destination_lat": 6.4},
    )
    assert r.status_code == 422
    r2 = client.post(
        "/api/v1/routing/generate",
        json={"origin_lat": 200, "origin_lng": 3.35, "destination_lat": 6.4, "destination_lng": 3.4},
    )
    assert r2.status_code == 422


def test_walking_path_outside_area_unavailable_not_proxied(client):
    r = client.get(
        "/api/v1/routing/walking-path",
        params={"origin_lat": 9.07, "origin_lng": 7.47, "dest_lat": 9.08, "dest_lng": 7.48},
    )
    d = r.json()["data"]
    assert d["available"] is False
    assert "outside_service_area" in d["unavailable_reason"]


def test_valid_lagos_origin_and_destination_proceed_to_routing(client, db_session, tmp_path, monkeypatch):
    from app.tests.test_routing_p1_coverage import _seed_and_activate, DAYTIME_WAT
    from app.services.routing.graph_provider import get_graph_provider

    _seed_and_activate(db_session, tmp_path, monkeypatch)
    try:
        r = client.post(
            "/api/v1/routing/generate",
            json={"origin_lat": 6.6018, "origin_lng": 3.3515, "origin_bus_stop_id": "lag-ikeja",
                  "destination_id": "lag-vi", "departure_time": DAYTIME_WAT},
        )
        b = r.json()
        assert r.status_code == 200 and b["success"] is True
        assert len(b["data"]["journeys"]) >= 1
    finally:
        get_graph_provider().clear()


def test_dashboard_saved_place_rejects_outside_lagos(client, db_session):
    from app.models.user import User

    db_session.add(User(firebase_uid="test-firebase-uid", email="phaseb@rydr.ng", full_name="Phase B"))
    db_session.commit()

    r = client.post(
        "/api/v1/dashboard/saved-places",
        json={"name": "Home", "address": "Wuse II, Abuja", "latitude": 9.0765, "longitude": 7.4760},
    )
    assert r.status_code == 422
    assert r.json()["error"]["status"] == "outside_service_area"

    ok = client.post(
        "/api/v1/dashboard/saved-places",
        json={"name": "Home", "address": "Ikeja", "latitude": 6.6018, "longitude": 3.3515},
    )
    assert ok.status_code == 200

    r2 = client.post(
        "/api/v1/dashboard/recent-destinations",
        json={"address": "Ota", "latitude": 6.6719, "longitude": 3.1573},
    )
    assert r2.status_code == 422
