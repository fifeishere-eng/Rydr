import json
from typing import List, Optional

import pytest

from app.core import security as security_mod
from app.models.user import User
from app.schemas.search import AddressComponents, SearchResult
from app.services.graph.builder import TransitGraphBuilder
from app.services.pipeline.adapters import CuratedRecordsAdapter
from app.services.pipeline.importer import TransitImporter
from app.services.pipeline.lagos_corridors import LAGOS_CURATED_BASELINE
from app.services.routing.graph_provider import get_graph_provider
from app.services.search.geocoding import (
    GeocodingOutcome,
    GeocodingProvider,
    PHOTON_ATTRIBUTION,
    PhotonGeocodingProvider,
    ReverseGeocodingOutcome,
    set_geocoding_provider_for_tests,
)


def _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch):
    monkeypatch.setattr(
        security_mod.settings, "GRAPH_ARTIFACT_DIR", str(tmp_path / "graphs_addr_routing")
    )
    importer = TransitImporter(db_session, CuratedRecordsAdapter())
    report = importer.import_data_with_report(
        json.dumps(LAGOS_CURATED_BASELINE), "rydr_curated_lagos_v1"
    )
    assert report["success"] is True

    snapshot = TransitGraphBuilder(db_session).build_and_snapshot("rydr_curated_lagos_v1")
    snapshot.status = "Active"
    db_session.commit()
    provider = get_graph_provider()
    provider.load_snapshot(snapshot)
    assert provider.has_graph() is True
    return snapshot, provider


class _FakePhotonHTTPResponse:
    def __init__(self, payload: dict, status_code: int = 200):
        self._payload = payload
        self.status_code = status_code

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")

    def json(self):
        return self._payload


class _FakeGeocodingProvider(GeocodingProvider):
    provider_id = "photon_osm"
    attribution = PHOTON_ATTRIBUTION

    def __init__(self, catalog: dict, status: str = "ok"):
        self.catalog = catalog
        self.status = status
        self.calls = 0

    def autocomplete(
        self,
        query: str,
        *,
        lat: Optional[float] = None,
        lng: Optional[float] = None,
        limit: int = 8,
    ) -> GeocodingOutcome:
        self.calls += 1
        if self.status != "ok":
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status=self.status,
                message="External address search temporarily unavailable.",
                attribution=self.attribution,
            )
        key = query.lower().strip()
        matches: List[SearchResult] = []
        for pattern, items in self.catalog.items():
            if pattern in key:
                matches.extend(items)
        return GeocodingOutcome(
            results=matches[:limit],
            provider=self.provider_id,
            status="ok",
            attribution=self.attribution,
        )

    def reverse(self, lat: float, lng: float) -> ReverseGeocodingOutcome:
        if self.status != "ok":
            return ReverseGeocodingOutcome(
                result=None, provider=self.provider_id, status=self.status, attribution=None
            )
        return ReverseGeocodingOutcome(
            result=SearchResult(
                id=f"photon:rev:{lat:.4f},{lng:.4f}",
                name="12e Admiralty Way",
                type="Address",
                latitude=lat,
                longitude=lng,
                subtitle="Lekki Phase 1, Eti-Osa, Lagos",
                category="address",
                category_label="Address",
                precision="building",
                provider=self.provider_id,
                provider_id="photon:W927786825",
                attribution=self.attribution,
                address_components=AddressComponents(
                    housenumber="12e",
                    street="Admiralty Way",
                    district="Lekki Phase 1",
                    city="Lagos",
                    lga="Eti-Osa",
                    state="Lagos",
                    country="Nigeria",
                ),
                is_transit_stop=False,
                bus_stop_id=None,
            ),
            provider=self.provider_id,
            status="ok",
            attribution=self.attribution,
        )


def test_photon_feature_classification_dedup_cache_and_rate_limit(monkeypatch):
    """
    Verifies real Photon GeoJSON payloads for residential addresses, streets, neighbourhoods,
    landmarks, overseas noise filtering, duplicate street collapsing, TTL cache, and rate limiting.
    """
    sample_payloads = {
        "12 admiralty way, lekki phase 1": {
            "features": [
                {
                    "geometry": {"coordinates": [3.4620424, 6.4471646]},
                    "properties": {
                        "name": "88 HOMEWARES ACCESSORIES LIMITED",
                        "housenumber": "12e",
                        "street": "Admiralty Way",
                        "district": "Maroko",
                        "city": "Lagos",
                        "county": "Eti Osa",
                        "state": "Lagos",
                        "country": "Nigeria",
                        "type": "house",
                        "osm_key": "building",
                        "osm_value": "commercial",
                        "osm_type": "W",
                        "osm_id": 927786825,
                    },
                },
                # Overseas noise that MUST be filtered out
                {
                    "geometry": {"coordinates": [-0.1276, 51.5072]},
                    "properties": {
                        "name": "12 Admiralty Way",
                        "city": "London",
                        "country": "United Kingdom",
                        "type": "house",
                        "osm_type": "N",
                        "osm_id": 111,
                    },
                },
            ]
        },
        "admiralty way, lekki": {
            "features": [
                {
                    "geometry": {"coordinates": [3.4543124, 6.443052]},
                    "properties": {
                        "name": "Admiralty Way",
                        "district": "Maroko",
                        "city": "Lekki Phase I",
                        "county": "Eti Osa",
                        "state": "Lagos",
                        "country": "Nigeria",
                        "type": "street",
                        "osm_key": "highway",
                        "osm_value": "primary",
                        "osm_type": "W",
                        "osm_id": 1024775163,
                    },
                },
                {
                    "geometry": {"coordinates": [3.4637346, 6.4471791]},
                    "properties": {
                        "name": "Admiralty Way",
                        "district": "Maroko",
                        "city": "Lekki Phase I",
                        "county": "Eti Osa",
                        "state": "Lagos",
                        "country": "Nigeria",
                        "type": "street",
                        "osm_key": "highway",
                        "osm_value": "primary",
                        "osm_type": "W",
                        "osm_id": 294599755,
                    },
                },
            ]
        },
        "lekki phase 1": {
            "features": [
                {
                    "geometry": {"coordinates": [3.4704698, 6.4413987]},
                    "properties": {
                        "name": "Lekki Phase I",
                        "county": "Eti Osa",
                        "state": "Lagos",
                        "country": "Nigeria",
                        "type": "city",
                        "osm_key": "place",
                        "osm_value": "town",
                        "osm_type": "N",
                        "osm_id": 13235411954,
                    },
                }
            ]
        },
        "ikeja city mall": {
            "features": [
                {
                    "geometry": {"coordinates": [3.357768, 6.6143785]},
                    "properties": {
                        "name": "Ikeja City Mall",
                        "housenumber": "174 194",
                        "street": "Obafemi Awolowo Way",
                        "district": "Agidingbi",
                        "city": "Ikeja",
                        "state": "Lagos",
                        "country": "Nigeria",
                        "type": "locality",
                        "osm_key": "landuse",
                        "osm_value": "retail",
                        "osm_type": "W",
                        "osm_id": 568367632,
                    },
                }
            ]
        },
    }

    network_calls = {"count": 0}

    class _MockClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def get(self, url, params=None, headers=None):
            network_calls["count"] += 1
            q = (params or {}).get("q", "").lower()
            return _FakePhotonHTTPResponse(sample_payloads.get(q, {"features": []}))

    monkeypatch.setattr("app.services.search.geocoding.httpx.Client", _MockClient)

    provider = PhotonGeocodingProvider(cache_ttl_seconds=300, max_per_minute=4)

    # 1. Residential address
    res_addr = provider.autocomplete("12 Admiralty Way, Lekki Phase 1")
    assert res_addr.status == "ok"
    assert len(res_addr.results) == 1
    assert res_addr.results[0].name == "12e Admiralty Way"
    assert res_addr.results[0].category == "address"
    assert res_addr.results[0].precision == "building"
    assert res_addr.results[0].address_components.housenumber == "12e"
    assert res_addr.results[0].address_components.street == "Admiralty Way"
    assert res_addr.results[0].attribution == PHOTON_ATTRIBUTION

    # Repeated query hits TTL cache (no extra network call)
    calls_before = network_calls["count"]
    res_cached = provider.autocomplete("12 Admiralty Way, Lekki Phase 1")
    assert len(res_cached.results) == 1
    assert network_calls["count"] == calls_before

    # 2. Street segments deduplicated cleanly
    res_street = provider.autocomplete("Admiralty Way, Lekki")
    assert len(res_street.results) == 1
    assert res_street.results[0].category == "street"
    assert res_street.results[0].precision == "street"
    assert res_street.results[0].precision_note is not None

    # 3. Neighbourhood distinguished cleanly from building
    res_area = provider.autocomplete("Lekki Phase 1")
    assert len(res_area.results) == 1
    assert res_area.results[0].category == "neighbourhood"
    assert res_area.results[0].precision == "neighbourhood"
    assert res_area.results[0].precision_note is not None

    # 4. Landmark / shopping centre
    res_mall = provider.autocomplete("Ikeja City Mall")
    assert len(res_mall.results) == 1
    assert res_mall.results[0].name == "Ikeja City Mall"
    assert res_mall.results[0].category == "landmark"
    assert res_mall.results[0].precision == "building"

    # 5. Rate limiter kicks in after max_per_minute=4 unique upstream calls
    # (Query is an in-Lagos locality; explicit out-of-Lagos queries now short-circuit before any upstream call.)
    res_limited = provider.autocomplete("Covenant Estate, Ikeja")
    assert res_limited.status == "rate_limited"
    assert res_limited.results == []


def test_unified_search_combines_internal_transit_and_external_addresses(
    client, db_session, tmp_path, monkeypatch
):
    _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)

    fake_provider = _FakeGeocodingProvider(
        {
            "lekki phase 1": [
                SearchResult(
                    id="photon:N13235411954",
                    name="Lekki Phase I",
                    type="Neighbourhood",
                    latitude=6.4414,
                    longitude=3.4705,
                    subtitle="Eti Osa, Lagos",
                    category="neighbourhood",
                    category_label="Neighbourhood",
                    precision="neighbourhood",
                    precision_note="Neighbourhood area — adjust the pin on the map for the exact spot.",
                    provider="photon_osm",
                    provider_id="photon:N13235411954",
                    attribution=PHOTON_ATTRIBUTION,
                    is_transit_stop=False,
                ),
            ],
            "oshodi": [
                # Duplicate OSM bus_terminal right next to Rydr's curated lag-oshodi should be collapsed
                SearchResult(
                    id="photon:W693552184",
                    name="Oshodi Transport Interchange - Terminal 1",
                    type="Bus terminal",
                    latitude=6.5555,
                    longitude=3.3502,
                    subtitle="Oshodi, Lagos",
                    category="bus_terminal",
                    category_label="Bus terminal",
                    precision="bus_stop",
                    provider="photon_osm",
                    attribution=PHOTON_ATTRIBUTION,
                    is_transit_stop=False,
                ),
            ],
            "12 admiralty": [
                SearchResult(
                    id="photon:W927786825",
                    name="12e Admiralty Way",
                    type="Address",
                    latitude=6.4472,
                    longitude=3.4620,
                    subtitle="Lekki Phase 1, Eti-Osa, Lagos",
                    category="address",
                    category_label="Address",
                    precision="building",
                    provider="photon_osm",
                    attribution=PHOTON_ATTRIBUTION,
                    is_transit_stop=False,
                )
            ],
        }
    )
    set_geocoding_provider_for_tests(fake_provider)
    try:
        # Both internal Rydr stop AND external neighbourhood stay visible & distinguishable
        resp = client.get("/api/v1/search", params={"q": "Lekki Phase 1"})
        assert resp.status_code == 200
        data = resp.json()["data"]
        categories = {item["category"] for item in data["suggestions"]}
        assert "bus_stop" in categories
        assert "neighbourhood" in categories
        assert data["attribution"] == PHOTON_ATTRIBUTION

        # Ordinary house address search works without knowing any bus stop name
        resp_addr = client.get("/api/v1/search", params={"q": "12 Admiralty Way"})
        assert resp_addr.status_code == 200
        addr_suggestions = resp_addr.json()["data"]["suggestions"]
        assert addr_suggestions[0]["name"] == "12e Admiralty Way"
        assert addr_suggestions[0]["category"] == "address"
        assert addr_suggestions[0]["is_transit_stop"] is False
        assert addr_suggestions[0]["bus_stop_id"] is None

        # Existing bus terminal search preserves Rydr graph bus_stop_id and deduplicates overlapping OSM stop
        resp_oshodi = client.get("/api/v1/search", params={"q": "Oshodi Transport Interchange"})
        assert resp_oshodi.status_code == 200
        oshodi_items = resp_oshodi.json()["data"]["suggestions"]
        assert any(
            i["bus_stop_id"] == "lag-oshodi" and i["category"] == "bus_terminal"
            for i in oshodi_items
        )
        assert not any(i["id"] == "photon:W693552184" for i in oshodi_items)

        # Unfindable address returns clean empty suggestions
        resp_empty = client.get("/api/v1/search", params={"q": "zzzzxyznonexistentplace9999"})
        assert resp_empty.status_code == 200
        assert resp_empty.json()["data"]["suggestions"] == []

        # Reverse geocode endpoint for map pin adjustment
        resp_rev = client.get("/api/v1/search/reverse", params={"lat": 6.4472, "lng": 3.4620})
        assert resp_rev.status_code == 200
        rev_data = resp_rev.json()["data"]
        assert rev_data["location"]["name"] == "12e Admiralty Way"
        assert rev_data["location"]["latitude"] == pytest.approx(6.4472)
        assert rev_data["location"]["longitude"] == pytest.approx(3.4620)
    finally:
        set_geocoding_provider_for_tests(None)
        get_graph_provider().clear()


def test_address_routing_all_combinations_and_coverage_honesty(
    client, db_session, tmp_path, monkeypatch
):
    """
    Tests every routing combination from Part 7:
    1. Residential address -> Residential address (12e Admiralty Way -> Reddington Hospital VI)
    2. Current GPS location -> Landmark/Mall (near Yaba -> Ikeja City Mall at 1.56km from Ikeja Terminal)
    3. Residential address -> Bus stop
    4. Bus stop -> Residential address
    5. Bus stop -> Bus stop (backward compatibility)
    6. Destination with no nearby supported transit connection (Covenant University, Ota)
    """
    _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)
    daytime_wat = "2026-12-07T10:00:00+01:00"

    try:
        # 1. Address -> Address (12e Admiralty Way, Lekki -> Reddington Hospital, VI)
        resp_a2a = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.4472,
                "origin_lng": 3.4620,
                "origin_type": "Custom",
                "origin_name": "12e Admiralty Way",
                "origin_bus_stop_id": None,
                "destination_id": None,
                "destination_name": "Reddington Hospital",
                "destination_lat": 6.4330,
                "destination_lng": 3.4204,
                "departure_time": daytime_wat,
            },
        )
        assert resp_a2a.status_code == 200
        body_a2a = resp_a2a.json()
        assert body_a2a["success"] is True
        journeys_a2a = body_a2a["data"]["journeys"]
        assert len(journeys_a2a) >= 1
        top = journeys_a2a[0]
        assert top["origin_name"] == "12e Admiralty Way"
        assert top["destination_name"] == "Reddington Hospital"
        assert top["legs"][0]["mode"] == "walk"
        assert top["legs"][-1]["mode"] == "walk"
        assert any(leg["mode"] != "walk" for leg in top["legs"])

        # 2. Current GPS -> Ikeja City Mall (1.56 km from Ikeja Bus Terminal -> tests 2.5km access radius)
        resp_gps = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.5120,
                "origin_lng": 3.3730,
                "origin_type": "Custom",
                "origin_name": "Current location",
                "origin_bus_stop_id": None,
                "destination_id": None,
                "destination_name": "Ikeja City Mall",
                "destination_lat": 6.6144,
                "destination_lng": 3.3578,
                "departure_time": daytime_wat,
            },
        )
        assert resp_gps.status_code == 200
        body_gps = resp_gps.json()
        assert body_gps["success"] is True
        j_gps = body_gps["data"]["journeys"][0]
        assert j_gps["legs"][0]["mode"] == "walk"
        assert j_gps["legs"][-1]["mode"] == "walk"
        assert j_gps["legs"][-1]["end_name"] == "Ikeja City Mall"
        assert any(leg["mode"] != "walk" for leg in j_gps["legs"])

        # 3. Residential address -> Bus stop
        resp_a2s = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.4472,
                "origin_lng": 3.4620,
                "origin_name": "12e Admiralty Way",
                "destination_id": "lag-oshodi",
                "destination_lat": 6.5568,
                "destination_lng": 3.3488,
                "departure_time": daytime_wat,
            },
        )
        assert resp_a2s.status_code == 200
        assert resp_a2s.json()["success"] is True
        j_a2s = resp_a2s.json()["data"]["journeys"][0]
        assert j_a2s["legs"][0]["mode"] == "walk"
        assert j_a2s["legs"][-1]["end_name"] == "Oshodi Transport Interchange"

        # 4. Bus stop -> Residential address
        resp_s2a = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.5568,
                "origin_lng": 3.3488,
                "origin_bus_stop_id": "lag-oshodi",
                "destination_id": None,
                "destination_name": "Ikeja City Mall",
                "destination_lat": 6.6144,
                "destination_lng": 3.3578,
                "departure_time": daytime_wat,
            },
        )
        assert resp_s2a.status_code == 200
        assert resp_s2a.json()["success"] is True
        j_s2a = resp_s2a.json()["data"]["journeys"][0]
        assert j_s2a["legs"][0]["mode"] != "walk"
        assert j_s2a["legs"][-1]["mode"] == "walk"
        assert j_s2a["legs"][-1]["end_name"] == "Ikeja City Mall"

        # 5. Bus stop -> Bus stop (backward compatible)
        resp_s2s = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.6018,
                "origin_lng": 3.3515,
                "origin_bus_stop_id": "lag-ikeja",
                "destination_id": "lag-vi",
                "departure_time": daytime_wat,
            },
        )
        assert resp_s2s.status_code == 200
        assert resp_s2s.json()["success"] is True
        assert len(resp_s2s.json()["data"]["journeys"]) == 5

        # 6. Destination INSIDE Lagos State but outside current transit stop coverage (Epe T-Junction).
        #    (Covenant University, Ota is in Ogun State -> outside_service_area; see Phase B tests.)
        resp_ota = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.6018,
                "origin_lng": 3.3515,
                "origin_bus_stop_id": "lag-ikeja",
                "destination_id": None,
                "destination_name": "Epe T-Junction",
                "destination_lat": 6.5841,
                "destination_lng": 3.9834,
                "departure_time": daytime_wat,
            },
        )
        assert resp_ota.status_code == 200
        body_ota = resp_ota.json()
        assert body_ota["success"] is False
        assert body_ota["data"]["journeys"] == []
        assert body_ota["data"]["empty_reason"] == "no_nearby_transit_stop"
        assert "Epe T-Junction" in body_ota["message"]
        assert body_ota["data"]["coverage_detail"]["missing_side"] == "destination"
    finally:
        get_graph_provider().clear()


def test_boarding_stop_selection_skips_closer_dead_end_stop(
    client, db_session, tmp_path, monkeypatch
):
    """
    Verifies Part 2.3: if the geographically closest stop has no outgoing transit routes,
    FirstLastMileResolver evaluates multiple candidates and routes via the connected stop.
    """
    _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)
    provider = get_graph_provider()
    try:
        g = provider.get_graph().copy()
        # Inject a dead-end stop only 50m away from the passenger's address (with 0 outgoing transit edges)
        g.add_node("lag-dead-end-stop", name="Dead End Test Stop", lat=6.5100, lng=3.3715)
        provider.set_graph(g, version="test-dead-end")

        resp = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.5101,
                "origin_lng": 3.3715,
                "origin_name": "Herbert Macaulay Address",
                "destination_id": "lag-cms",
                "departure_time": "2026-12-07T10:00:00+01:00",
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["success"] is True
        journey = body["data"]["journeys"][0]
        # Must NOT have attempted to board at the disconnected closer stop
        assert journey["legs"][0]["end_name"] != "Dead End Test Stop"
        assert journey["legs"][0]["end_name"] == "Yaba Bus Terminal"
    finally:
        provider.clear()


def test_nearby_stops_and_saved_places_crud(client, db_session, tmp_path, monkeypatch):
    _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)

    try:
        # Guest request for nearby stops near Yaba returns real stops with modes & route count
        resp_nearby = client.get(
            "/api/v1/location/nearby-stops",
            params={"lat": 6.5105, "lng": 3.3710, "limit": 4, "radius_meters": 5000},
        )
        assert resp_nearby.status_code == 200
        stops = resp_nearby.json()["data"]
        assert len(stops) >= 2
        assert stops[0]["id"] == "lag-yaba"
        assert stops[0]["distance_meters"] < 250
        assert stops[0]["connected_to_network"] is True
        assert stops[0]["route_count"] >= 1
        assert len(stops[0]["modes"]) >= 1

        # Authenticated Saved Places CRUD (create, list, update, delete)
        user = User(firebase_uid="test-firebase-uid", email="saved@rydr.ng", full_name="Ada Commuter")
        db_session.add(user)
        db_session.commit()

        create_resp = client.post(
            "/api/v1/dashboard/saved-places",
            json={
                "name": "Home",
                "address": "12e Admiralty Way, Lekki Phase 1",
                "latitude": 6.4472,
                "longitude": 3.4620,
                "city": "Lagos",
            },
        )
        assert create_resp.status_code == 200
        place_id = create_resp.json()["data"]["id"]

        list_resp = client.get("/api/v1/dashboard/saved-places")
        assert list_resp.status_code == 200
        assert len(list_resp.json()["data"]) == 1
        assert list_resp.json()["data"][0]["name"] == "Home"

        update_resp = client.put(
            f"/api/v1/dashboard/saved-places/{place_id}",
            json={"address": "14 Admiralty Way, Lekki Phase 1", "latitude": 6.4475, "longitude": 3.4625},
        )
        assert update_resp.status_code == 200
        assert update_resp.json()["data"]["address"] == "14 Admiralty Way, Lekki Phase 1"

        del_resp = client.delete(f"/api/v1/dashboard/saved-places/{place_id}")
        assert del_resp.status_code == 200

        list_after = client.get("/api/v1/dashboard/saved-places")
        assert list_after.json()["data"] == []
    finally:
        get_graph_provider().clear()


def test_lagos_address_variants_failover_and_housenumber_ranking():
    from app.services.search.geocoding import (
        CompositeGeocodingProvider,
        GeocodingOutcome,
        NominatimGeocodingProvider,
        parse_address_query,
    )
    from app.services.search.ranking import RankingContext, RankingEngine

    # 1. Nigerian abbreviations, subunits, estates, and Roman numeral phases expand cleanly
    parsed_rd = parse_address_query("No. 15 Bourdillon Rd, Ikoyi, Lagos, Nigeria")
    assert parsed_rd.housenumber == "15"
    variants_rd = [v[0].lower() for v in parsed_rd.fallback_variants]
    assert any("15 bourdillon road, ikoyi" in v for v in variants_rd)
    assert any(v == "bourdillon road, ikoyi" for v in variants_rd)

    parsed_lekki = parse_address_query("Plot 5, Admiralty Way, Lekki Phase 1")
    variants_lekki = [v[0].lower() for v in parsed_lekki.fallback_variants]
    assert any("admiralty way, lekki phase i" in v for v in variants_lekki)

    parsed_vi = parse_address_query("Flat 3, Adeola Odeku St, V.I., Lagos")
    variants_vi = [v[0].lower() for v in parsed_vi.fallback_variants]
    assert any("adeola odeku street, victoria island" in v for v in variants_vi)

    # 2. Mismatched house number (51 Bourdillon) must rank BELOW street match (Bourdillon Road)
    wrong_house = SearchResult(
        id="nom:51",
        name="51 Bourdillon Road",
        type="Address",
        latitude=6.449,
        longitude=3.438,
        subtitle="Ikoyi, Lagos",
        category="address",
        category_label="Address",
        precision="building",
        provider="nominatim_osm",
        address_components=AddressComponents(housenumber="51", street="Bourdillon Road", district="Ikoyi", city="Lagos"),
    )
    street_match = SearchResult(
        id="nom:street",
        name="Bourdillon Road",
        type="Street",
        latitude=6.447,
        longitude=3.436,
        subtitle="Ikoyi, Lagos",
        category="street",
        category_label="Street",
        precision="street",
        provider="nominatim_osm",
        address_components=AddressComponents(street="Bourdillon Road", district="Ikoyi", city="Lagos"),
    )
    exact_house = SearchResult(
        id="nom:15",
        name="15 Bourdillon Road",
        type="Address",
        latitude=6.4475,
        longitude=3.4365,
        subtitle="Ikoyi, Lagos",
        category="address",
        category_label="Address",
        precision="building",
        provider="nominatim_osm",
        address_components=AddressComponents(housenumber="15", street="Bourdillon Road", district="Ikoyi", city="Lagos"),
    )
    ranked_without_exact = RankingEngine().rank_candidates(
        [wrong_house, street_match],
        RankingContext(raw_query="15 bourdillon road, ikoyi"),
    )
    assert ranked_without_exact[0].id == "nom:street"

    ranked_with_exact = RankingEngine().rank_candidates(
        [wrong_house, street_match, exact_house],
        RankingContext(raw_query="15 bourdillon road, ikoyi"),
    )
    assert ranked_with_exact[0].id == "nom:15"

    # 3. Photon failure/timeout automatically fails over to NominatimGeocodingProvider in CompositeGeocodingProvider
    failing_primary = _FakeGeocodingProvider({}, status="unavailable")
    fallback_nom = NominatimGeocodingProvider(min_interval_seconds=0.0)
    fallback_nom._cache.set(
        "nom-raw:15 bourdillon road, ikoyi, lagos:8",
        [
            {
                "osm_type": "way",
                "osm_id": 1001,
                "lat": "6.4471",
                "lon": "3.4362",
                "category": "highway",
                "type": "residential",
                "name": "Bourdillon Road",
                "display_name": "Bourdillon Road, Ikoyi, Lagos",
                "address": {"road": "Bourdillon Road", "suburb": "Ikoyi", "city": "Lagos", "state": "Lagos", "country": "Nigeria"},
            }
        ],
        600,
    )
    composite = CompositeGeocodingProvider([failing_primary, fallback_nom])
    outcome = composite.resolve_address("15 Bourdillon Road, Ikoyi, Lagos")
    assert outcome.status == "ok"
    assert outcome.provider == "nominatim_osm"
    assert len(outcome.results) == 1
    assert outcome.results[0].name == "Bourdillon Road"
    assert outcome.results[0].category == "street"
    assert outcome.results[0].precision == "street"
    assert outcome.results[0].precision_note is not None
    assert outcome.housenumber_requested == "15"
    assert outcome.housenumber_matched is False
    assert outcome.resolution_note is not None
    assert "No exact building number" in outcome.resolution_note


def test_separate_resolve_address_and_nearby_stops_endpoint(client, db_session, tmp_path, monkeypatch):
    _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)

    fake = _FakeGeocodingProvider(
        {
            "12e admiralty way": [
                SearchResult(
                    id="photon:admiralty-12e",
                    name="12e Admiralty Way",
                    type="Address",
                    latitude=6.4472,
                    longitude=3.4620,
                    subtitle="Lekki Phase 1, Eti-Osa, Lagos",
                    category="address",
                    category_label="Address",
                    precision="building",
                    provider="photon_osm",
                    attribution=PHOTON_ATTRIBUTION,
                    address_components=AddressComponents(
                        housenumber="12e",
                        street="Admiralty Way",
                        district="Lekki Phase 1",
                        city="Lagos",
                        lga="Eti-Osa",
                        state="Lagos",
                        country="Nigeria",
                    ),
                )
            ],
            "allen avenue": [
                SearchResult(
                    id="photon:allen",
                    name="Allen Avenue",
                    type="Street",
                    latitude=6.6015,
                    longitude=3.3522,
                    subtitle="Ikeja, Lagos",
                    category="street",
                    category_label="Street",
                    precision="street",
                    provider="photon_osm",
                    attribution=PHOTON_ATTRIBUTION,
                    address_components=AddressComponents(
                        street="Allen Avenue",
                        district="Ikeja",
                        city="Lagos",
                        state="Lagos",
                        country="Nigeria",
                    ),
                )
            ],
        }
    )
    set_geocoding_provider_for_tests(fake)

    try:
        # 1. Ordinary residential house number resolves AND returns connected nearby transit stops separately
        resp_house = client.get(
            "/api/v1/search/resolve",
            params={"q": "12e Admiralty Way, Lekki Phase 1", "stop_limit": 4},
        )
        assert resp_house.status_code == 200
        d1 = resp_house.json()["data"]
        assert d1["resolved"]["name"] == "12e Admiralty Way"
        assert d1["provider_status"] == "ok"
        assert len(d1["nearby_stops"]) >= 1
        assert d1["nearby_stops"][0]["distance_meters"] > 0
        assert d1["nearby_stops"][0]["walk_time_minutes"] >= 1
        assert isinstance(d1["nearby_stops"][0]["modes"], list)

        # 2. Street without house number near Ikeja
        resp_street = client.get(
            "/api/v1/search/resolve",
            params={"q": "Allen Avenue, Ikeja"},
        )
        assert resp_street.status_code == 200
        d2 = resp_street.json()["data"]
        assert d2["resolved"]["name"] == "Allen Avenue"
        assert any(s["id"] == "lag-ikeja" for s in d2["nearby_stops"])

        # 3. Unresolvable random string fails honestly without inventing coordinates
        resp_missing = client.get(
            "/api/v1/search/resolve",
            params={"q": "Zzz Nonexistent Phantom Road 99999"},
        )
        assert resp_missing.status_code == 200
        d3 = resp_missing.json()["data"]
        assert d3["resolved"] is None
        assert d3["nearby_stops"] == []
        assert d3["resolution_note"] is not None

        # 4. Routing when destination coordinate coincides with a bus stop must NOT append a 0m phantom walk leg
        resp_exact_stop_coords = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.5120,
                "origin_lng": 3.3730,
                "origin_name": "Herbert Macaulay Way, Yaba",
                "destination_id": None,
                "destination_name": "Festac First Gate",
                "destination_lat": 6.4664,
                "destination_lng": 3.2835,
                "departure_time": "2026-12-08T10:00:00+01:00",
            },
        )
        assert resp_exact_stop_coords.status_code == 200
        j_festac = resp_exact_stop_coords.json()["data"]["journeys"][0]
        assert j_festac["legs"][-1]["mode"] != "walk"
        assert j_festac["legs"][-1]["end_name"] == "Festac First Gate"
    finally:
        set_geocoding_provider_for_tests(None)
        get_graph_provider().clear()


def test_search_and_resolve_serialize_boolean_housenumber_matched(
    client, db_session, tmp_path, monkeypatch
):
    """
    Regression check: SearchResponse and ResolveAddressResponse must accept boolean
    `housenumber_matched` (True/False) returned by GeocodingOutcome for numbered street
    queries like '15 Bourdillon Road, Ikoyi, Lagos' and '5 Allen Avenue, Ikeja'.
    """
    _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)

    class _BoolHouseProvider(GeocodingProvider):
        provider_id = "nominatim_osm"
        attribution = PHOTON_ATTRIBUTION

        def autocomplete(self, query: str, *, lat=None, lng=None, limit=8):
            if "15" in query:
                return GeocodingOutcome(
                    results=[
                        SearchResult(
                            id="ext_bourdillon",
                            type="external_place",
                            category="street",
                            category_label="Street",
                            name="Bourdillon Road",
                            display_name="Bourdillon Road, Ikoyi, Lagos",
                            latitude=6.4472,
                            longitude=3.4404,
                            precision="street",
                            provider="nominatim_osm",
                            attribution=PHOTON_ATTRIBUTION,
                            is_transit_stop=False,
                        )
                    ],
                    provider="nominatim_osm",
                    status="ok",
                    attribution=PHOTON_ATTRIBUTION,
                    housenumber_requested="15",
                    housenumber_matched=False,
                    resolution_note="No exact building number was found on OpenStreetMap for '15'; showing street match.",
                )
            return GeocodingOutcome(
                results=[
                    SearchResult(
                        id="ext_allen_5",
                        type="external_place",
                        category="address",
                        category_label="Address",
                        name="5 Allen Avenue",
                        display_name="5 Allen Avenue, Ikeja, Lagos",
                        latitude=6.6015,
                        longitude=3.3519,
                        precision="building",
                        provider="nominatim_osm",
                        attribution=PHOTON_ATTRIBUTION,
                        is_transit_stop=False,
                    )
                ],
                provider="nominatim_osm",
                status="ok",
                attribution=PHOTON_ATTRIBUTION,
                housenumber_requested="5",
                housenumber_matched=True,
            )

        def reverse(self, lat: float, lng: float) -> ReverseGeocodingOutcome:
            return ReverseGeocodingOutcome(result=None, provider="nominatim_osm", status="ok")

    set_geocoding_provider_for_tests(_BoolHouseProvider())
    try:
        r_search_false = client.get("/api/v1/search", params={"q": "15 Bourdillon Road, Ikoyi, Lagos"})
        assert r_search_false.status_code == 200
        d_false = r_search_false.json()["data"]
        assert d_false["housenumber_requested"] == "15"
        assert d_false["housenumber_matched"] is False
        assert "No exact building number" in d_false["resolution_note"]

        r_search_true = client.get("/api/v1/search", params={"q": "5 Allen Avenue, Ikeja"})
        assert r_search_true.status_code == 200
        d_true = r_search_true.json()["data"]
        assert d_true["housenumber_requested"] == "5"
        assert d_true["housenumber_matched"] is True

        r_resolve = client.get("/api/v1/search/resolve", params={"q": "15 Bourdillon Road, Ikoyi, Lagos"})
        assert r_resolve.status_code == 200
        assert r_resolve.json()["data"]["housenumber_matched"] is False
    finally:
        set_geocoding_provider_for_tests(None)
        get_graph_provider().clear()


def test_nominatim_deduplicates_duplicate_street_segments():
    """
    Verifies NominatimGeocodingProvider collapses multiple OSM street segments for
    the same road while preserving distant separate streets >3.5km apart.
    """
    from app.services.search.geocoding import NominatimGeocodingProvider

    provider = NominatimGeocodingProvider(min_interval_seconds=0.0)
    raw_items = [
        {
            "osm_type": "way",
            "osm_id": 1001,
            "lat": "6.44720",
            "lon": "3.44040",
            "category": "highway",
            "type": "residential",
            "name": "Bourdillon Road",
            "display_name": "Bourdillon Road, Maroko, Eti Osa, Ikoyi, Lagos, Nigeria",
            "address": {
                "road": "Bourdillon Road",
                "neighbourhood": "Maroko",
                "county": "Eti Osa",
                "city": "Ikoyi",
                "state": "Lagos",
                "country": "Nigeria",
            },
        },
        {
            "osm_type": "way",
            "osm_id": 1002,
            "lat": "6.44810",
            "lon": "3.44260",
            "category": "highway",
            "type": "residential",
            "name": "Bourdillon Road",
            "display_name": "Bourdillon Road, Maroko, Eti Osa, Ikoyi, Lagos, Nigeria",
            "address": {
                "road": "Bourdillon Road",
                "neighbourhood": "Maroko",
                "county": "Eti Osa",
                "city": "Ikoyi",
                "state": "Lagos",
                "country": "Nigeria",
            },
        },
        {
            "osm_type": "way",
            "osm_id": 1003,
            "lat": "6.44920",
            "lon": "3.44450",
            "category": "highway",
            "type": "residential",
            "name": "Bourdillon Road",
            "display_name": "Bourdillon Road, Dolphin Estate, Eti Osa, Ikoyi, Lagos, Nigeria",
            "address": {
                "road": "Bourdillon Road",
                "neighbourhood": "Dolphin Estate",
                "county": "Eti Osa",
                "city": "Ikoyi",
                "state": "Lagos",
                "country": "Nigeria",
            },
        },
        {
            "osm_type": "way",
            "osm_id": 2001,
            "lat": "6.60100",
            "lon": "3.35200",
            "category": "highway",
            "type": "tertiary",
            "name": "Bourdillon Road",
            "display_name": "Bourdillon Road, Ikeja, Lagos, Nigeria",
            "address": {
                "road": "Bourdillon Road",
                "city": "Ikeja",
                "state": "Lagos",
                "country": "Nigeria",
            },
        },
    ]

    parsed = provider._parse_nominatim_items(raw_items, limit=8)
    assert len(parsed) == 2
    assert parsed[0].name == "Bourdillon Road"
    assert parsed[0].category == "street"
    assert "Maroko" in parsed[0].subtitle
    assert "Ikeja" in parsed[1].subtitle


def test_spelling_variations_entrance_building_street_precision_and_zero_false_exact(
    client, db_session, tmp_path, monkeypatch
):
    """
    Validates all Door-to-Door Location Resolution backend requirements:
    - Common Lagos spelling variations & abbreviations normalize cleanly
    - Entrance, building, street, neighbourhood, and area_centroid precision are distinguished
    - Uncertain or mismatched matches (wrong street for same house number, wrong road number,
      unrelated POI on street, reverse-geocode failure, nonexistent address) are NEVER marked exact
    - Coverage benchmark harness computes metrics and enforces false_exact_violations == 0
    """
    from app.services.search.coverage_benchmark import (
        AddressBenchmarkCase,
        evaluate_residential_coverage,
    )
    from app.services.search.geocoding import (
        NominatimGeocodingProvider,
        normalize_spelling_variations,
        parse_address_query,
    )

    # 1. Spelling variations & Nigerian abbreviations
    norm_magodo, ch1 = normalize_spelling_variations("Akin Olasukanmi, Magodo Phase 2")
    assert ch1 is True
    assert "olasunkanmi" in norm_magodo.lower()
    assert "phase ii" in norm_magodo.lower()

    norm_bourd, ch2 = normalize_spelling_variations("15 Bourdilon Rd, Ikoyi")
    assert ch2 is True
    assert "bourdillon road" in norm_bourd.lower()

    norm_adm, ch3 = normalize_spelling_variations("Admirality Way, Lekki Ph 1")
    assert ch3 is True
    assert "admiralty way" in norm_adm.lower()

    norm_odeku, ch4 = normalize_spelling_variations("Adeola Odekun St, V.I.")
    assert ch4 is True
    assert "adeola odeku street" in norm_odeku.lower()
    assert "victoria island" in norm_odeku.lower()

    norm_vgc, _ = normalize_spelling_variations("House 8, VGC, Ajah")
    assert "victoria garden city" in norm_vgc.lower()

    parsed_nonexistent = parse_address_query("999 Zyxwvut Imaginary Crescent, Lagos")
    # Must NEVER treat bare "Lagos" as an area fallback for a nonexistent street
    assert parsed_nonexistent.area_fallback_variants == []

    parsed_estate_street = parse_address_query("Unmapped Close, Magodo Phase 2, Lagos")
    assert any("magodo" in a.lower() for a in parsed_estate_street.area_fallback_variants)

    # 2. Photon classification distinguishes entrance, building, street, and large campus (neighbourhood)
    payloads = {
        "university of lagos main gate, akoka": {
            "features": [
                {
                    "geometry": {"coordinates": [3.3886, 6.5162]},
                    "properties": {
                        "name": "UNILAG Main Gate",
                        "street": "University Road",
                        "district": "Akoka",
                        "city": "Lagos",
                        "state": "Lagos",
                        "country": "Nigeria",
                        "osm_key": "barrier",
                        "osm_value": "gate",
                        "osm_type": "N",
                        "osm_id": 7701,
                    },
                }
            ]
        },
        "university of lagos, akoka": {
            "features": [
                {
                    "geometry": {"coordinates": [3.3898, 6.5158]},
                    "properties": {
                        "name": "University of Lagos",
                        "district": "Akoka",
                        "city": "Lagos",
                        "state": "Lagos",
                        "country": "Nigeria",
                        "osm_key": "amenity",
                        "osm_value": "university",
                        "osm_type": "W",
                        "osm_id": 7702,
                    },
                }
            ]
        },
        "7 toyin street, ikeja": {
            "features": [
                # Wrong street with same house number must NOT satisfy 7 Toyin Street!
                {
                    "geometry": {"coordinates": [3.3660, 6.5780]},
                    "properties": {
                        "name": "7 Emmanuel Street",
                        "housenumber": "7",
                        "street": "Emmanuel Street",
                        "district": "Maryland",
                        "city": "Ikeja",
                        "state": "Lagos",
                        "country": "Nigeria",
                        "type": "house",
                        "osm_key": "building",
                        "osm_value": "yes",
                        "osm_type": "W",
                        "osm_id": 7703,
                    },
                }
            ]
        },
        "toyin street, ikeja": {
            "features": [
                {
                    "geometry": {"coordinates": [3.3532, 6.5968]},
                    "properties": {
                        "name": "Toyin Street",
                        "district": "Opebi",
                        "city": "Ikeja",
                        "state": "Lagos",
                        "country": "Nigeria",
                        "type": "street",
                        "osm_key": "highway",
                        "osm_value": "secondary",
                        "osm_type": "W",
                        "osm_id": 7704,
                    },
                }
            ]
        },
        "24 isaac john street, gra ikeja": {
            "features": [
                {
                    "geometry": {"coordinates": [3.3585, 6.5831]},
                    "properties": {
                        "name": "Reddington Hospital - Ikeja GRA",
                        "street": "Isaac John Street",
                        "district": "GRA",
                        "city": "Ikeja",
                        "state": "Lagos",
                        "country": "Nigeria",
                        "osm_key": "amenity",
                        "osm_value": "hospital",
                        "osm_type": "W",
                        "osm_id": 7705,
                    },
                }
            ]
        },
        "isaac john street, gra ikeja": {
            "features": [
                {
                    "geometry": {"coordinates": [3.3580, 6.5825]},
                    "properties": {
                        "name": "Isaac John Street",
                        "district": "GRA",
                        "city": "Ikeja",
                        "state": "Lagos",
                        "country": "Nigeria",
                        "type": "street",
                        "osm_key": "highway",
                        "osm_value": "tertiary",
                        "osm_type": "W",
                        "osm_id": 7706,
                    },
                }
            ]
        },
        "gbagada phase ii": {
            "features": [
                # Unrelated Burger King must be filtered out
                {
                    "geometry": {"coordinates": [3.3970, 6.5510]},
                    "properties": {
                        "name": "Burger King",
                        "housenumber": "296",
                        "street": "Apapa-Oworonshoki Expressway",
                        "district": "Oworonshoki",
                        "city": "Lagos",
                        "state": "Lagos",
                        "country": "Nigeria",
                        "type": "house",
                        "osm_key": "amenity",
                        "osm_value": "fast_food",
                        "osm_type": "W",
                        "osm_id": 7707,
                    },
                },
                {
                    "geometry": {"coordinates": [3.3910, 6.5540]},
                    "properties": {
                        "name": "Gbagada Phase II",
                        "city": "Lagos",
                        "state": "Lagos",
                        "country": "Nigeria",
                        "type": "district",
                        "osm_key": "place",
                        "osm_value": "suburb",
                        "osm_type": "N",
                        "osm_id": 7708,
                    },
                },
            ]
        },
        "festac town 23 road": {
            "features": [
                # Wrong road number (209 Road) must NOT pass for 23 Road
                {
                    "geometry": {"coordinates": [3.2810, 6.4620]},
                    "properties": {
                        "name": "209 Road",
                        "district": "Festac",
                        "city": "Lagos",
                        "state": "Lagos",
                        "country": "Nigeria",
                        "type": "street",
                        "osm_key": "highway",
                        "osm_value": "residential",
                        "osm_type": "W",
                        "osm_id": 7709,
                    },
                }
            ]
        },
        "23 road, festac": {
            "features": [
                {
                    "geometry": {"coordinates": [3.2830, 6.4680]},
                    "properties": {
                        "name": "23 Road",
                        "district": "Festac Town",
                        "city": "Lagos",
                        "state": "Lagos",
                        "country": "Nigeria",
                        "type": "street",
                        "osm_key": "highway",
                        "osm_value": "secondary",
                        "osm_type": "W",
                        "osm_id": 7710,
                    },
                }
            ]
        },
        "magodo phase ii": {
            "features": [
                {
                    "geometry": {"coordinates": [3.3812, 6.6184]},
                    "properties": {
                        "name": "Magodo Phase II",
                        "city": "Lagos",
                        "state": "Lagos",
                        "country": "Nigeria",
                        "type": "district",
                        "osm_key": "place",
                        "osm_value": "suburb",
                        "osm_type": "N",
                        "osm_id": 7711,
                    },
                }
            ]
        },
    }

    class _MockClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def get(self, url, params=None, headers=None):
            q = (params or {}).get("q", "").lower()
            return _FakePhotonHTTPResponse(payloads.get(q, {"features": []}))

    monkeypatch.setattr("app.services.search.geocoding.httpx.Client", _MockClient)
    provider = PhotonGeocodingProvider(cache_ttl_seconds=300, max_per_minute=60)

    # Entrance precision
    out_gate = provider.resolve_address("UNILAG Main Gate, Akoka")
    assert out_gate.results[0].precision == "entrance"
    assert out_gate.results[0].category == "entrance"

    # Large university campus without house number is neighbourhood (NOT exact building)
    out_uni = provider.resolve_address("University of Lagos, Akoka")
    assert out_uni.results[0].precision == "neighbourhood"
    assert out_uni.results[0].is_exact is False
    assert out_uni.results[0].needs_pin_confirmation is True

    # 7 Toyin Street rejects 7 Emmanuel Street and resolves Toyin Street honestly as non-exact
    out_toyin = provider.resolve_address("7 Toyin Street, Ikeja")
    assert out_toyin.results[0].name == "Toyin Street"
    assert out_toyin.results[0].precision == "street"
    assert out_toyin.housenumber_matched is False
    assert out_toyin.results[0].is_exact is False
    assert out_toyin.results[0].needs_pin_confirmation is True

    # 24 Isaac John Street ranks street ahead of Reddington Hospital and NEVER marks exact
    out_isaac = provider.resolve_address("24 Isaac John Street, GRA Ikeja")
    assert out_isaac.results[0].name == "Isaac John Street"
    assert out_isaac.results[0].precision == "street"
    assert out_isaac.results[0].is_exact is False
    assert all(r.is_exact is False for r in out_isaac.results)

    # Gbagada Phase 2 rejects Burger King and resolves Gbagada Phase II as neighbourhood
    out_gbagada = provider.resolve_address("Gbagada Phase 2, Lagos")
    assert out_gbagada.results[0].name == "Gbagada Phase II"
    assert out_gbagada.results[0].precision == "neighbourhood"
    assert out_gbagada.results[0].is_exact is False

    # Festac Town 23 Road rejects 209 Road and recovers 23 Road via Festac fallback
    out_festac = provider.resolve_address("Festac Town 23 Road, Lagos")
    assert out_festac.results[0].name == "23 Road"
    assert out_festac.results[0].precision == "street"
    assert out_festac.results[0].is_exact is False

    # Unmapped street inside Magodo Phase 2 falls back honestly to Magodo Phase II area
    out_area_fb = provider.resolve_address("Unmapped Lane, Magodo Phase 2, Lagos")
    assert out_area_fb.results[0].name == "Magodo Phase II"
    assert out_area_fb.results[0].precision == "neighbourhood"
    assert out_area_fb.results[0].is_exact is False
    assert out_area_fb.results[0].needs_pin_confirmation is True

    # Nominatim never emits invalid "poi" precision and detects entrance/gate
    nom = NominatimGeocodingProvider(min_interval_seconds=0.0)
    assert nom._classify_item({"category": "barrier", "type": "gate", "name": "Estate Gate"})[2] == "entrance"
    assert nom._classify_item({"category": "amenity", "type": "university", "name": "UNILAG"})[2] == "neighbourhood"
    assert nom._classify_item({"category": "amenity", "type": "bank", "name": "GTBank"})[2] == "building"

    # Reverse geocode unavailable fallback is NEVER marked building/exact
    _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)
    set_geocoding_provider_for_tests(_FakeGeocodingProvider({}, status="unavailable"))
    try:
        rev_fail = client.get("/api/v1/search/reverse", params={"lat": 6.6200, "lng": 3.3820})
        assert rev_fail.status_code == 200
        rev_loc = rev_fail.json()["data"]["location"]
        assert rev_loc["precision"] == "area_centroid"
        assert rev_loc["is_exact"] is False
        assert rev_loc["needs_pin_confirmation"] is True

        # Local fuzzy typo lookup finds curated Oshodi stop when spelled "Oshodii"
        fuzzy_stop = client.get("/api/v1/search", params={"q": "Oshodii"})
        assert fuzzy_stop.status_code == 200
        fuzzy_items = fuzzy_stop.json()["data"]["suggestions"]
        assert any(i["bus_stop_id"] == "lag-oshodi" and i["spelling_corrected"] is True for i in fuzzy_items)
    finally:
        set_geocoding_provider_for_tests(None)
        get_graph_provider().clear()

    # 3. Coverage benchmark runner measures coverage cleanly with 0 false-exact violations
    report = evaluate_residential_coverage(
        provider=provider,
        cases=[
            AddressBenchmarkCase("entrance_gate", "UNILAG Main Gate, Akoka", ("gate",)),
            AddressBenchmarkCase("exact_house", "7 Toyin Street, Ikeja", ("toyin",)),
            AddressBenchmarkCase("estate_area", "Gbagada Phase 2, Lagos", ("gbagada",)),
            AddressBenchmarkCase("nonexistent", "999 Zyxwvut Imaginary Crescent, Lagos", expect_unresolved=True),
        ],
    )
    assert report.valid_cases == 3
    assert report.valid_coherent == 3
    assert report.negative_false_positives == 0
    assert report.false_exact_violations == 0
    assert report.precision_breakdown["entrance"] == 1
    assert report.precision_breakdown["street"] == 1
    assert report.precision_breakdown["neighbourhood"] == 1


def test_pelias_base_url_normalization_hard_failure_cooldown_and_typo_attempt_budget(monkeypatch):
    """
    Verifies final-review fixes:
    1. OpenRouteServicePeliasProvider normalizes HeiGIT routing URLs to /pelias/v1/*
       (never calling the 404 /openrouteservice/geocode/* path) while preserving custom hosts.
    2. CompositeGeocodingProvider immediately cools down on hard failures (e.g. ConnectError)
       and rate_limited responses, while tolerating a single soft timeout.
    3. NominatimGeocodingProvider skips re-sending raw typos after spelling_normalized
       and bounds numbered-address attempts cleanly.
    4. manual_pin is recognized distinctly from mapped entrance and never allowed as is_exact=True.
    """
    import httpx
    from app.services.search.coverage_benchmark import (
        AddressBenchmarkCase,
        evaluate_residential_coverage,
    )
    from app.services.search.geocoding import (
        CATEGORY_LABELS,
        CompositeGeocodingProvider,
        HEIGIT_PELIAS_BASE_URL,
        NominatimGeocodingProvider,
        OpenRouteServicePeliasProvider,
        PRECISION_NOTES,
        _resolve_pelias_base_url,
    )

    # 1. Pelias URL normalization
    assert _resolve_pelias_base_url("https://api.heigit.org/openrouteservice") == HEIGIT_PELIAS_BASE_URL
    assert _resolve_pelias_base_url("https://api.heigit.org") == HEIGIT_PELIAS_BASE_URL
    assert _resolve_pelias_base_url("https://api.openrouteservice.org") == HEIGIT_PELIAS_BASE_URL
    assert _resolve_pelias_base_url("https://pelias.internal.rydr.ng/v1/") == "https://pelias.internal.rydr.ng/v1"

    called_urls: List[str] = []

    class _MockPeliasClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def get(self, url, params=None, headers=None):
            called_urls.append(url)
            return _FakePhotonHTTPResponse(
                {
                    "features": [
                        {
                            "geometry": {"coordinates": [3.4362, 6.4471]},
                            "properties": {
                                "gid": "osm:way:1",
                                "layer": "street",
                                "name": "Bourdillon Road",
                                "street": "Bourdillon Road",
                                "neighbourhood": "Ikoyi",
                                "locality": "Lagos",
                                "region": "Lagos",
                                "country": "Nigeria",
                            },
                        }
                    ]
                }
            )

    monkeypatch.setattr("app.services.search.geocoding.httpx.Client", _MockPeliasClient)
    pelias = OpenRouteServicePeliasProvider(
        api_key="test-key",
        base_url="https://api.heigit.org/openrouteservice",
        cache_ttl_seconds=60,
    )
    assert pelias.base_url == "https://api.heigit.org/pelias/v1"
    out_ac = pelias.autocomplete("Bourdillon Road, Ikoyi")
    out_res = pelias.resolve_address("15 Bourdillon Road, Ikoyi")
    out_rev = pelias.reverse(6.4471, 3.4362)
    assert out_ac.status == "ok" and len(out_ac.results) == 1
    assert out_res.status == "ok" and out_res.results[0].is_exact is False
    assert out_rev.status == "ok" and out_rev.result is not None
    assert called_urls == [
        "https://api.heigit.org/pelias/v1/autocomplete",
        "https://api.heigit.org/pelias/v1/search",
        "https://api.heigit.org/pelias/v1/reverse",
    ]

    # 2. Hard failure triggers immediate cooldown; single soft timeout does not
    class _CountingFailProvider(GeocodingProvider):
        provider_id = "photon_osm"

        def __init__(self, hard: bool):
            self.hard = hard
            self.calls = 0

        def autocomplete(self, query, *, lat=None, lng=None, limit=8):
            self.calls += 1
            return GeocodingOutcome(results=[], provider=self.provider_id, status="unavailable", hard_failure=self.hard)

        def reverse(self, lat, lng):
            return ReverseGeocodingOutcome(result=None, provider=self.provider_id, status="unavailable")

    healthy_backup = _FakeGeocodingProvider(
        {
            "bourdillon": [
                SearchResult(
                    id="nom:1",
                    name="Bourdillon Road",
                    type="Street",
                    latitude=6.4471,
                    longitude=3.4362,
                    subtitle="Ikoyi, Lagos",
                    category="street",
                    category_label="Street",
                    precision="street",
                    provider="nominatim_osm",
                )
            ]
        }
    )

    hard_fail = _CountingFailProvider(hard=True)
    comp_hard = CompositeGeocodingProvider([hard_fail, healthy_backup], hard_outage_cooldown_seconds=30.0)
    comp_hard.resolve_address("Bourdillon Road, Ikoyi")
    comp_hard.resolve_address("Bourdillon Road, Ikoyi")
    assert hard_fail.calls == 1  # Immediately cooled down after first hard failure

    soft_fail = _CountingFailProvider(hard=False)
    comp_soft = CompositeGeocodingProvider([soft_fail, healthy_backup], outage_cooldown_seconds=30.0)
    comp_soft.resolve_address("Bourdillon Road, Ikoyi")
    comp_soft.resolve_address("Bourdillon Road, Ikoyi")
    comp_soft.resolve_address("Bourdillon Road, Ikoyi")
    assert soft_fail.calls == 2  # Tolerated 1st soft timeout, cooled down after 2nd

    # 3. Nominatim skips known raw typo and caps numbered attempts to <= 2
    nom_queries: List[str] = []

    class _MockNomClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def get(self, url, params=None, headers=None):
            nom_queries.append((params or {}).get("q", ""))
            return _FakePhotonHTTPResponse([])

    monkeypatch.setattr("app.services.search.geocoding.httpx.Client", _MockNomClient)
    nom = NominatimGeocodingProvider(min_interval_seconds=0.0)
    nom.resolve_address("Akin Olasukanmi, Magodo Phase 2")
    assert all("olasukanmi" not in q.lower() for q in nom_queries)

    nom_queries.clear()
    nom.resolve_address("999 Zyxwvut Imaginary Crescent, Lagos")
    assert len(nom_queries) <= 2

    # 4. manual_pin metadata & false-exact guard
    assert CATEGORY_LABELS["manual_pin"] == "Map pin"
    assert CATEGORY_LABELS["entrance"] == "Mapped entrance / gate"
    assert PRECISION_NOTES["manual_pin"] is not None

    bad_manual_provider = _FakeGeocodingProvider(
        {
            "bourdillon": [
                SearchResult(
                    id="pin:1",
                    name="Bourdillon Road",
                    type="Map pin",
                    latitude=6.4471,
                    longitude=3.4362,
                    subtitle="Ikoyi, Lagos",
                    category="manual_pin",
                    category_label="Map pin",
                    precision="manual_pin",
                    is_exact=True,  # Intentionally invalid to confirm benchmark catches it
                    provider="map_pin",
                )
            ]
        }
    )
    bad_report = evaluate_residential_coverage(
        provider=bad_manual_provider,
        cases=[AddressBenchmarkCase("exact_house", "15 Bourdillon Road, Ikoyi", ("bourdillon",))],
    )
    assert bad_report.false_exact_violations == 1


