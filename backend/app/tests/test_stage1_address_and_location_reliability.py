"""
Stage 1 — Address Search & Location Reliability Regression Tests (Offline Only).

Covers:
1. Nigerian Plot/Block/Flat subunit parsing (no bare 'Block C' fallbacks, subunit-stripped coherence filtering).
2. Multi-part commercial / store-in-mall queries ('Shoprite, Ikeja City Mall, Alausa') without breaking strict street guards.
3. Concatenated typos ('akinolasukanmi'), abbreviations ('Wy', 'Admrty'), and no-comma Lagos locality fallbacks.
4. Photon SW-Nigeria bbox query parameter enforcement ('2.50,6.15,4.65,7.35').
5. CompositeGeocodingProvider single-token fallback, coarse-hit upgrade, and shared wall-clock deadline cap.
6. GPS snapping tightened to <= 150m (600m GPS stays Custom with exact coords & bus_stop_id=None).
7. Reverse-geocode fallback stops hijacking residential pins 36m–120m from a bus stop.
"""
import time
from typing import Dict, List, Optional

from app.core.config import settings
from app.models.base import make_wkt_point
from app.models.transit import BusStop
from app.schemas.search import AddressComponents, SearchResult
from app.services.location_service import LocationService
from app.services.service_area import get_service_area_bounds
from app.services.search.geocoding import (
    CompositeGeocodingProvider,
    GeocodingOutcome,
    GeocodingProvider,
    NominatimGeocodingProvider,
    PhotonGeocodingProvider,
    ReverseGeocodingOutcome,
    SW_NIGERIA_LAT_MAX,
    SW_NIGERIA_LAT_MIN,
    SW_NIGERIA_LNG_MAX,
    SW_NIGERIA_LNG_MIN,
    _filter_incoherent_results,
    _select_fallback_variants,
    parse_address_query,
)
from app.services.search.pipeline import SearchPipeline


class _FakeHTTPResp:
    def __init__(self, payload, status_code: int = 200):
        self._payload = payload
        self.status_code = status_code

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")

    def json(self):
        return self._payload


def test_plot_block_and_subunit_parsing_never_falls_back_to_bare_subunit():
    """Plot 5, Block C, Chevron Drive, Lekki must extract Chevron Drive — never 'Block C'."""
    pq_plot = parse_address_query("Plot 5, Block C, Chevron Drive, Lekki")
    assert pq_plot.housenumber == "5"
    assert pq_plot.street_part == "Chevron Drive, Lekki"
    ladder_texts = [t for t, _ in _select_fallback_variants(pq_plot, pq_plot.cleaned, max_variants=3)]
    assert all(t.lower() != "block c" for t in ladder_texts)
    assert any("chevron drive" in t.lower() for t in ladder_texts)

    # Coherence filter must keep Chevron Drive and reject unrelated streets
    good_chevron = SearchResult(
        id="p:chevron",
        name="Chevron Drive",
        type="Street",
        latitude=6.4496,
        longitude=3.5307,
        subtitle="Lekki, Eti-Osa, Lagos",
        category="street",
        precision="street",
        address_components=AddressComponents(street="Chevron Drive", district="Lekki", state="Lagos", country="Nigeria"),
    )
    wrong_street = SearchResult(
        id="p:wrong",
        name="Random Unrelated Close",
        type="Street",
        latitude=6.4600,
        longitude=3.5200,
        subtitle="Ajah, Lagos",
        category="street",
        precision="street",
        address_components=AddressComponents(street="Random Unrelated Close", district="Ajah", state="Lagos", country="Nigeria"),
    )
    kept = _filter_incoherent_results(pq_plot, [good_chevron, wrong_street])
    assert [r.id for r in kept] == ["p:chevron"]

    # Leading subunits ("Block 4, Flat 3, Jakande Estate, Isolo") must NOT disable coherence filtering
    pq_sub = parse_address_query("Block 4, Flat 3, Jakande Estate, Isolo")
    assert pq_sub.core_query == "Jakande Estate, Isolo"
    good_estate = SearchResult(
        id="p:jakande",
        name="Jakande Estate",
        type="Neighbourhood",
        latitude=6.5190,
        longitude=3.3100,
        subtitle="Isolo, Lagos",
        category="neighbourhood",
        precision="neighbourhood",
        address_components=AddressComponents(district="Isolo", state="Lagos", country="Nigeria"),
    )
    kept_sub = _filter_incoherent_results(pq_sub, [good_estate, wrong_street])
    assert [r.id for r in kept_sub] == ["p:jakande"]


def test_commercial_store_in_mall_query_kept_while_wrong_street_stays_blocked():
    """'Shoprite, Ikeja City Mall, Alausa' keeps Ikeja City Mall; '7 Toyin Street' still rejects '7 Emmanuel Street'."""
    pq_mall = parse_address_query("Shoprite, Ikeja City Mall, Alausa")
    fallback_texts = [t for t, _ in pq_mall.fallback_variants]
    assert "Ikeja City Mall, Alausa" in fallback_texts
    assert fallback_texts.index("Ikeja City Mall, Alausa") < fallback_texts.index("Shoprite")

    icm = SearchResult(
        id="p:icm",
        name="Ikeja City Mall",
        type="Landmark",
        latitude=6.6144,
        longitude=3.3578,
        subtitle="Obafemi Awolowo Way, Alausa, Ikeja, Lagos",
        category="landmark",
        precision="building",
        address_components=AddressComponents(
            street="Obafemi Awolowo Way", district="Alausa", city="Ikeja", state="Lagos", country="Nigeria"
        ),
    )
    assert len(_filter_incoherent_results(pq_mall, [icm])) == 1

    # Strict residential street guard must remain intact
    pq_toyin = parse_address_query("7 Toyin Street, Ikeja")
    wrong_emmanuel = SearchResult(
        id="p:emm",
        name="7 Emmanuel Street",
        type="Address",
        latitude=6.5990,
        longitude=3.3520,
        subtitle="Ikeja, Lagos",
        category="address",
        precision="building",
        address_components=AddressComponents(
            housenumber="7", street="Emmanuel Street", city="Ikeja", state="Lagos", country="Nigeria"
        ),
    )
    assert _filter_incoherent_results(pq_toyin, [wrong_emmanuel]) == []


def test_concatenated_typo_abbreviations_and_no_comma_lagos_area_fallback():
    """Handles concatenated 'akinolasukanmi', 'Wy'/'Admrty', and space-only Lagos localities."""
    pq_magodo = parse_address_query("16 senator akinolasukanmi magodo")
    assert pq_magodo.housenumber == "16"
    assert pq_magodo.spelling_changed is True
    assert pq_magodo.spelling_normalized is not None
    assert "akin olasunkanmi" in pq_magodo.spelling_normalized.lower()
    assert any("magodo" in a.lower() for a in pq_magodo.area_fallback_variants)

    pq_vi = parse_address_query("12 Admrty Wy VI")
    assert pq_vi.housenumber == "12"
    assert pq_vi.spelling_changed is True
    assert pq_vi.street_part == "Admiralty Way Victoria Island"
    assert any("victoria island" in a.lower() for a in pq_vi.area_fallback_variants)

    # Nonexistent street with bare ", Lagos" must NOT invent a bare Lagos fallback
    pq_bare = parse_address_query("999 Zyxwvut Imaginary Crescent, Lagos")
    assert pq_bare.area_fallback_variants == []


def test_photon_sends_sw_nigeria_bbox_param(monkeypatch):
    """Photon autocomplete MUST pass bbox restricting results to Greater Lagos / SW Nigeria."""
    seen_params: List[Dict[str, str]] = []

    class _MockClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def get(self, url, params=None, headers=None):
            seen_params.append(dict(params or {}))
            return _FakeHTTPResp(
                {
                    "features": [
                        {
                            "geometry": {"coordinates": [3.4325, 6.4535]},
                            "properties": {
                                "name": "Glover Road",
                                "street": "Glover Road",
                                "district": "Ikoyi",
                                "city": "Lagos",
                                "state": "Lagos",
                                "country": "Nigeria",
                                "type": "street",
                                "osm_key": "highway",
                                "osm_value": "residential",
                                "osm_type": "W",
                                "osm_id": 12345,
                            },
                        }
                    ]
                }
            )

    monkeypatch.setattr("app.services.search.geocoding.httpx.Client", _MockClient)
    provider = PhotonGeocodingProvider(cache_ttl_seconds=60)
    outcome = provider.autocomplete("Glover Road")
    assert outcome.status == "ok"
    assert len(outcome.results) == 1
    assert len(seen_params) == 1
    expected_bbox = get_service_area_bounds().as_photon_bbox()
    assert seen_params[0].get("bbox") == expected_bbox


def test_composite_single_token_fallback_coarse_upgrade_and_shared_deadline():
    """
    1. Single-token query ('chevron') falls back when Photon returns empty.
    2. Coarse area hit on an explicit street query ('15 Bourdillon Road') upgrades to fallback street hit.
    3. Shared wall-clock deadline stops backup provider from running when budget is exhausted.
    """
    class _StubProvider(GeocodingProvider):
        _supports_deadline = True

        def __init__(self, pid: str, results: List[SearchResult], sleep_s: float = 0.0):
            self.provider_id = pid
            self._results = results
            self._sleep_s = sleep_s
            self.calls = 0

        def autocomplete(self, query, *, lat=None, lng=None, limit=8, deadline=None):
            self.calls += 1
            if self._sleep_s > 0:
                time.sleep(self._sleep_s)
            return GeocodingOutcome(results=list(self._results), provider=self.provider_id, status="ok")

        def resolve_address(self, query, *, lat=None, lng=None, limit=8, deadline=None):
            return self.autocomplete(query, lat=lat, lng=lng, limit=limit, deadline=deadline)

        def reverse(self, lat, lng):
            return ReverseGeocodingOutcome(result=None, provider=self.provider_id, status="ok")

    # 1. Single-token fallback
    chevron_hit = SearchResult(
        id="nom:chevron",
        name="Chevron Drive",
        type="Street",
        latitude=6.4496,
        longitude=3.5307,
        subtitle="Lekki, Lagos",
        category="street",
        precision="street",
        provider="nominatim_osm",
    )
    p_empty = _StubProvider("photon_osm", [])
    p_backup = _StubProvider("nominatim_osm", [chevron_hit])
    comp1 = CompositeGeocodingProvider([p_empty, p_backup])
    out1 = comp1.autocomplete("chevron")
    assert p_backup.calls == 1
    assert len(out1.results) == 1 and out1.results[0].id == "nom:chevron"

    # 2. Coarse area hit on explicit street/house query upgrades to street hit from fallback
    coarse_area = SearchResult(
        id="photon:ikoyi",
        name="Ikoyi",
        type="Neighbourhood",
        latitude=6.4549,
        longitude=3.4346,
        subtitle="Lagos",
        category="neighbourhood",
        precision="neighbourhood",
        provider="photon_osm",
    )
    street_hit = SearchResult(
        id="nom:bourdillon",
        name="Bourdillon Road",
        type="Street",
        latitude=6.4470,
        longitude=3.4365,
        subtitle="Ikoyi, Lagos",
        category="street",
        precision="street",
        provider="nominatim_osm",
    )
    p_coarse = _StubProvider("photon_osm", [coarse_area])
    p_street = _StubProvider("nominatim_osm", [street_hit])
    comp2 = CompositeGeocodingProvider([p_coarse, p_street])
    out2 = comp2.autocomplete("15 Bourdillon Road, Ikoyi")
    assert p_street.calls == 1
    assert out2.results[0].id == "nom:bourdillon"

    # 3. Shared wall-clock deadline prevents secondary call when primary exhausts budget
    p_slow = _StubProvider("photon_osm", [], sleep_s=0.25)
    p_never = _StubProvider("nominatim_osm", [chevron_hit])
    comp3 = CompositeGeocodingProvider([p_slow, p_never], max_wall_clock_seconds=0.3)
    out3 = comp3.autocomplete("chevron")
    assert p_slow.calls == 1
    assert p_never.calls == 0
    assert out3.results == []


def test_gps_snap_tightened_to_150m_and_reverse_geocode_preserves_nearby_house_pin(db_session):
    """
    - MAX_SNAP_DISTANCE_METERS defaults to 150.0m (never 1000m).
    - GPS at 600m from Yaba returns Custom with exact GPS coords and bus_stop_id=None.
    - Reverse-geocode fallback does NOT hijack a residential pin 80m from Yaba into a bus stop,
      while a pin placed literally on top of Yaba (20m) still resolves cleanly.
    """
    assert settings.MAX_SNAP_DISTANCE_METERS == 150.0

    yaba = BusStop(
        id="stop-yaba",
        name="Yaba Bus Terminal",
        administrative_area="Lagos Mainland",
        latitude=6.5095,
        longitude=3.3711,
        geom=make_wkt_point(3.3711, 6.5095),
        status="active",
        stop_type="terminal",
    )
    db_session.add(yaba)
    db_session.commit()

    loc = LocationService(db_session)

    # 1. GPS ~120m from Yaba -> genuinely at terminal -> snaps
    near_res = loc.resolve_origin(6.5105, 3.3715, accuracy=12.0)
    assert near_res.snapped is True
    assert near_res.bus_stop_id == "stop-yaba"

    # 2. GPS ~600m north of Yaba -> MUST NOT snap; preserves actual GPS coordinates & clears bus_stop_id
    mid_res = loc.resolve_origin(6.5149, 3.3711, accuracy=12.0)
    assert mid_res.snapped is False
    assert mid_res.type == "Custom"
    assert mid_res.bus_stop_id is None
    assert mid_res.latitude == 6.5149
    assert mid_res.longitude == 3.3711
    assert mid_res.distance_to_bus_stop is not None and 550.0 <= mid_res.distance_to_bus_stop <= 650.0

    # 3. Reverse geocode when external provider unavailable:
    class _UnavailableReverseProvider(GeocodingProvider):
        provider_id = "photon_osm"

        def autocomplete(self, query, *, lat=None, lng=None, limit=8):
            return GeocodingOutcome(results=[], provider=self.provider_id, status="unavailable")

        def reverse(self, lat, lng):
            return ReverseGeocodingOutcome(result=None, provider=self.provider_id, status="unavailable")

    pipeline = SearchPipeline(db_session, geocoding_provider=_UnavailableReverseProvider())

    # House pin ~80m from Yaba -> MUST stay non-stop pin (not hijacked as bus_stop)
    rev_house = pipeline.reverse_geocode(6.51022, 3.3711)
    assert rev_house.location.is_transit_stop is False
    assert rev_house.location.bus_stop_id is None
    assert rev_house.location.precision == "area_centroid"
    assert "Yaba Bus Terminal" in (rev_house.location.subtitle or "")

    # Pin ~20m directly on Yaba -> resolves as stop
    rev_stop = pipeline.reverse_geocode(6.50965, 3.3711)
    assert rev_stop.location.is_transit_stop is True
    assert rev_stop.location.bus_stop_id == "stop-yaba"


# ===========================================================================
# Stage 1C — Focused Regression Tests for All 11 Live-Validated Defects
# ===========================================================================


def test_stage1c_pure_subunit_queries_blocked_before_external_geocoding(monkeypatch, db_session):
    """Req 1: 'Block C', 'Flat 3', 'Block 4, Flat 3', 'Plot 5, Block C, Lagos' must make 0 external calls."""
    from app.services.search.geocoding import INCOMPLETE_SUBUNIT_NOTE, is_pure_subunit_query

    http_calls = {"count": 0}

    class _FailIfCalledClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def get(self, url, params=None, headers=None):
            http_calls["count"] += 1
            raise AssertionError(f"External geocoder MUST NOT be called for pure subunit query: {params}")

    monkeypatch.setattr("app.services.search.geocoding.httpx.Client", _FailIfCalledClient)

    photon = PhotonGeocodingProvider(cache_ttl_seconds=60)
    nom = NominatimGeocodingProvider(min_interval_seconds=0.0)
    comp = CompositeGeocodingProvider([photon, nom])
    pipeline = SearchPipeline(db_session, geocoding_provider=comp)

    for incomplete in ("Block C", "Flat 3", "Block 4, Flat 3", "Plot 5, Block C, Lagos"):
        assert is_pure_subunit_query(incomplete) is True
        for out in (
            photon.autocomplete(incomplete),
            nom.resolve_address(incomplete),
            comp.autocomplete(incomplete),
            comp.resolve_address(incomplete),
        ):
            assert out.status == "ok"
            assert out.results == []
            assert out.resolution_note == INCOMPLETE_SUBUNIT_NOTE

        resp = pipeline.execute(incomplete)
        assert resp.suggestions == []
        assert resp.provider_status == "ok"
        assert resp.resolution_note == INCOMPLETE_SUBUNIT_NOTE

    assert http_calls["count"] == 0


def test_stage1c_nominatim_enforces_sw_nigeria_bounds_and_never_fabricates_lagos(monkeypatch):
    """Req 2 & 3: Nominatim sends bounded=1 SW-Nigeria viewbox, drops Abuja/Oyo, never invents 'Lagos'."""
    seen_params: List[Dict[str, str]] = []

    class _MockNomClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def get(self, url, params=None, headers=None):
            seen_params.append(dict(params or {}))
            return _FakeHTTPResp(
                [
                    # Out-of-bounds Abuja item (must be dropped)
                    {
                        "osm_type": "way",
                        "osm_id": 9001,
                        "lat": "9.0256284",
                        "lon": "7.4719948",
                        "category": "building",
                        "type": "yes",
                        "name": "Block C",
                        "display_name": "Block C, Garki, Abuja, Federal Capital Territory, Nigeria",
                        "address": {
                            "road": "Nnamdi Azikiwe Expressway",
                            "suburb": "Garki",
                            "state": "Federal Capital Territory",
                            "country": "Nigeria",
                        },
                    },
                    # Out-of-bounds Oyo East item with missing city (must be dropped)
                    {
                        "osm_type": "node",
                        "osm_id": 9002,
                        "lat": "7.8407992",
                        "lon": "3.9507361",
                        "category": "building",
                        "type": "house",
                        "name": "Flat 3 and 4 Library Road",
                        "display_name": "Flat 3 and 4 Library Road, Oyo East, Oyo, Nigeria",
                        "address": {
                            "county": "Oyo East",
                            "state": "Oyo",
                            "country": "Nigeria",
                        },
                    },
                ]
            )

    monkeypatch.setattr("app.services.search.geocoding.httpx.Client", _MockNomClient)
    nom = NominatimGeocodingProvider(min_interval_seconds=0.0)
    outcome = nom.resolve_address("Library Road, Ikeja")
    assert outcome.results == []
    assert len(seen_params) >= 1
    assert seen_params[0].get("bounded") == "1"
    expected_viewbox = get_service_area_bounds().as_nominatim_viewbox()
    assert seen_params[0].get("viewbox") == expected_viewbox

    # Even when SW bounds are bypassed (e.g. reverse geocode), missing city/state must NEVER fabricate 'Lagos'
    oyo_parsed = nom._parse_nominatim_items(
        [
            {
                "osm_type": "node",
                "osm_id": 9002,
                "lat": "7.8407992",
                "lon": "3.9507361",
                "category": "building",
                "type": "house",
                "name": "Library Road House",
                "display_name": "Library Road House, Oyo East, Oyo, Nigeria",
                "address": {"county": "Oyo East", "state": "Oyo", "country": "Nigeria"},
            }
        ],
        limit=5,
        enforce_sw_bounds=False,
    )
    assert len(oyo_parsed) == 1
    assert "lagos" not in (oyo_parsed[0].subtitle or "").lower()
    assert oyo_parsed[0].address_components.city is None
    assert oyo_parsed[0].address_components.state == "Oyo"


def test_stage1c_explicit_locality_survives_fallback_and_filters_wrong_areas():
    """Req 4: 'Jakande Estate, Isolo' never strips 'Isolo' and rejects Mile 2 & Lekki/Eti-Osa matches."""
    pq_sub = parse_address_query("Block 4, Flat 3, Jakande Estate, Isolo")
    assert pq_sub.explicit_localities == ["Isolo"]
    fb_texts = [t.lower() for t, _ in pq_sub.fallback_variants]
    assert "jakande estate" not in fb_texts
    assert "jakande estate, isolo" in fb_texts

    pq_plain = parse_address_query("Jakande Estate, Isolo, Lagos")
    assert pq_plain.explicit_localities == ["Isolo"]

    mile2_wrong = SearchResult(
        id="p:mile2",
        name="Jes And Jes Mosque Road Jakande Estate",
        type="Landmark",
        latitude=6.4631738,
        longitude=3.311706,
        subtitle="Adeola Johnson Street, Amuwo Odofin, Mile 2, Lagos",
        category="landmark",
        precision="building",
        address_components=AddressComponents(district="Amuwo Odofin", city="Mile 2", state="Lagos"),
    )
    lekki_wrong = SearchResult(
        id="n:lekki",
        name="Cowrie Creek Estate",
        type="Neighbourhood",
        latitude=6.4522626,
        longitude=3.4941801,
        subtitle="Osapa London, Eti Osa, Jakande, Lagos",
        category="neighbourhood",
        precision="neighbourhood",
        address_components=AddressComponents(district="Osapa London", lga="Eti Osa", city="Jakande", state="Lagos"),
    )
    isolo_valid = SearchResult(
        id="p:isolo",
        name="Jakande Estate",
        type="Neighbourhood",
        latitude=6.5280,
        longitude=3.3140,
        subtitle="Isolo, Oshodi-Isolo, Lagos",
        category="neighbourhood",
        precision="neighbourhood",
        address_components=AddressComponents(district="Isolo", lga="Oshodi-Isolo", state="Lagos"),
    )
    for pq in (pq_sub, pq_plain):
        kept = _filter_incoherent_results(pq, [mile2_wrong, lekki_wrong, isolo_valid])
        assert [r.id for r in kept] == ["p:isolo"]

    # Adjacent OSM neighbourhood label must NOT break legitimate Alausa/Agidingbi match for Ikeja City Mall
    pq_mall = parse_address_query("Shoprite, Ikeja City Mall, Alausa, Lagos")
    icm = SearchResult(
        id="p:icm",
        name="Ikeja City Mall",
        type="Landmark",
        latitude=6.6143785,
        longitude=3.357768,
        subtitle="174/194 Obafemi Awolowo Way, Agidingbi, Ikeja, Lagos",
        category="landmark",
        precision="building",
        address_components=AddressComponents(street="Obafemi Awolowo Way", district="Agidingbi", city="Ikeja", state="Lagos"),
    )
    assert [r.id for r in _filter_incoherent_results(pq_mall, [icm])] == ["p:icm"]


def test_stage1c_wrong_street_house_match_rejected_and_distinctive_street_token_required():
    """
    Req 5: '5 Wood Dove Drive' (district='Chevron') is rejected for 'Plot 5, Block C, Chevron Drive, Lekki'.
    Req 6: 'Akinola Street, Fadeyi' is rejected when the second distinctive street token does not match,
           and 'Akinola Sukanmi Street, Lagos' normalizes to 'Akin Olasunkanmi Street, Lagos'.
    """
    from app.services.search.geocoding import normalize_spelling_variations

    # Req 5: wrong street inside Chevron district
    pq_chevron = parse_address_query("Plot 5, Block C, Chevron Drive, Lekki")
    wrong_wood_dove = SearchResult(
        id="p:wood_dove",
        name="5",
        type="Address",
        latitude=6.44326,
        longitude=3.53377,
        subtitle="Wood Dove Drive, Chevron, Lekki Peninsula II, Eti Osa, Lagos",
        category="address",
        precision="building",
        address_components=AddressComponents(
            housenumber="5",
            street="Wood Dove Drive",
            district="Chevron",
            city="Lekki Peninsula II",
            state="Lagos",
        ),
    )
    good_chevron = SearchResult(
        id="p:chevron_drive",
        name="Chevron Drive",
        type="Street",
        latitude=6.45203,
        longitude=3.53063,
        subtitle="Chevron, Lekki Peninsula II, Eti Osa, Lagos",
        category="street",
        precision="street",
        address_components=AddressComponents(
            street="Chevron Drive",
            district="Chevron",
            city="Lekki Peninsula II",
            state="Lagos",
        ),
    )
    assert [r.id for r in _filter_incoherent_results(pq_chevron, [wrong_wood_dove, good_chevron])] == [
        "p:chevron_drive"
    ]

    # Req 6a: spelling normalization for 'Akinola Sukanmi'
    norm_text, changed = normalize_spelling_variations("Akinola Sukanmi Street, Lagos")
    assert changed is True
    assert "akin olasunkanmi street" in norm_text.lower()

    # Req 6b: structural multi-token guard (even without regex spelling rule)
    pq_two_word = parse_address_query("Akinola Zzzz Street, Lagos")
    wrong_single_tok = SearchResult(
        id="p:fadeyi",
        name="Akinola Street",
        type="Street",
        latitude=6.52860,
        longitude=3.36632,
        subtitle="Fadeyi, Mushin, Lagos",
        category="street",
        precision="street",
        address_components=AddressComponents(street="Akinola Street", district="Fadeyi", city="Mushin", state="Lagos"),
    )
    assert _filter_incoherent_results(pq_two_word, [wrong_single_tok]) == []


def test_stage1c_estate_dead_code_fixed_and_neighbourhood_never_marked_exact(db_session):
    """
    Req 7: Estate/campus area preference executes when housenumber is None (not dead code).
    Req 10: Neighbourhood query 'Agidingbi, Ikeja, Lagos' ranks neighbourhood ahead of school and
            NEVER marks any result is_exact=True.
    """
    from app.services.search.geocoding import _postprocess_housenumber_results

    # Req 7: University campus query reorders neighbourhood ahead of interior building
    pq_unilag = parse_address_query("University of Lagos, Akoka, Lagos")
    interior_bldg = SearchResult(
        id="p:cits",
        name="Centre for Information Technology and Systems, University of Lagos",
        type="Address",
        latitude=6.51822,
        longitude=3.39556,
        subtitle="Kosoko Drive, Akoka, Lagos",
        category="address",
        precision="building",
    )
    campus_area = SearchResult(
        id="p:unilag",
        name="University of Lagos",
        type="Landmark",
        latitude=6.5158,
        longitude=3.3898,
        subtitle="Akoka, Lagos",
        category="landmark",
        precision="neighbourhood",
    )
    ordered_uni, _, _ = _postprocess_housenumber_results(
        [interior_bldg, campus_area],
        pq_unilag,
        spelling_corrected=False,
        dropped_housenumber=False,
        area_fallback=False,
    )
    assert ordered_uni[0].id == "p:unilag"
    assert all(r.is_exact is False for r in ordered_uni)

    # Req 10: 'Agidingbi, Ikeja, Lagos' ranks Agidingbi neighbourhood #1 and never sets is_exact=True
    pq_agid = parse_address_query("Agidingbi, Ikeja, Lagos")
    school = SearchResult(
        id="p:gtc",
        name="Government Technical College Agidingbi",
        type="Landmark",
        latitude=6.62276,
        longitude=3.35383,
        subtitle="Lateef Jakande Road, Agidingbi, Ikeja, Lagos",
        category="landmark",
        precision="building",
    )
    hood = SearchResult(
        id="p:agid",
        name="Agidingbi",
        type="Neighbourhood",
        latitude=6.62226,
        longitude=3.35561,
        subtitle="Ikeja, Lagos",
        category="neighbourhood",
        precision="neighbourhood",
    )
    ordered_agid, _, _ = _postprocess_housenumber_results(
        [school, hood],
        pq_agid,
        spelling_corrected=False,
        dropped_housenumber=False,
        area_fallback=False,
    )
    assert ordered_agid[0].id == "p:agid"
    assert all(r.is_exact is False and r.needs_pin_confirmation is True for r in ordered_agid)

    # Verify full SearchPipeline + RankingEngine preserves neighbourhood #1 and is_exact=False
    class _StaticProvider(GeocodingProvider):
        provider_id = "photon_osm"

        def autocomplete(self, query, *, lat=None, lng=None, limit=8):
            return GeocodingOutcome(results=list(ordered_agid), provider=self.provider_id, status="ok")

        def reverse(self, lat, lng):
            return ReverseGeocodingOutcome(result=None, provider=self.provider_id, status="ok")

    pipe = SearchPipeline(db_session, geocoding_provider=_StaticProvider())
    resp = pipe.execute("Agidingbi, Ikeja, Lagos")
    assert resp.suggestions[0].id == "p:agid"
    assert all(s.is_exact is False for s in resp.suggestions)


def test_stage1c_curated_stops_searchable_with_lagos_and_weak_landmark_triggers_backup(db_session):
    """
    Req 8: Curated stops remain searchable when user includes 'Lagos' or neighbourhood context
           ('Magodo Phase 2, Lagos', 'Magodo Phase 2 Lagos', 'Tejuosho Market, Yaba, Lagos').
    Req 9: Low-confidence area-fallback landmark result from primary triggers Nominatim backup.
    Defect 11a: Leading Lagos locality ('Magodo Brooks Estate, Lagos') generates 'Magodo, Lagos' area fallback.
    """
    db_session.add_all(
        [
            BusStop(
                id="lag-magodo-cmd",
                name="Magodo Phase 2 (CMD Road Gate)",
                administrative_area="Kosofe",
                city="Lagos",
                latitude=6.6212,
                longitude=3.3847,
                geom=make_wkt_point(3.3847, 6.6212),
                status="active",
                stop_type="estate_gate",
            ),
            BusStop(
                id="lag-tejuosho",
                name="Tejuosho Market",
                administrative_area="Lagos Mainland",
                city="Lagos",
                latitude=6.5082,
                longitude=3.3698,
                geom=make_wkt_point(3.3698, 6.5082),
                status="active",
                stop_type="hub",
            ),
        ]
    )
    db_session.commit()

    class _EmptyProvider(GeocodingProvider):
        provider_id = "photon_osm"

        def autocomplete(self, query, *, lat=None, lng=None, limit=8):
            return GeocodingOutcome(results=[], provider=self.provider_id, status="ok")

        def reverse(self, lat, lng):
            return ReverseGeocodingOutcome(result=None, provider=self.provider_id, status="ok")

    pipe = SearchPipeline(db_session, geocoding_provider=_EmptyProvider())
    for q in ("Magodo Phase 2, Lagos", "Magodo Phase 2 Lagos"):
        r = pipe.execute(q)
        assert any(s.bus_stop_id == "lag-magodo-cmd" for s in r.suggestions), f"Missed stop for {q}"

    r_tej = pipe.execute("Tejuosho Market, Yaba, Lagos")
    assert any(s.bus_stop_id == "lag-tejuosho" for s in r_tej.suggestions)

    # Contradictory locality ('Ikeja') must NOT falsely return Yaba's Tejuosho Market stop
    r_tej_wrong_loc = pipe.execute("Tejuosho Market, Ikeja, Lagos")
    assert not any(s.bus_stop_id == "lag-tejuosho" for s in r_tej_wrong_loc.suggestions)

    # Req 9: Area-fallback landmark result triggers backup provider lookup
    class _WeakPrimary(GeocodingProvider):
        provider_id = "photon_osm"
        _supports_deadline = True

        def __init__(self):
            self.calls = 0

        def autocomplete(self, query, *, lat=None, lng=None, limit=8, deadline=None):
            self.calls += 1
            return GeocodingOutcome(
                results=[
                    SearchResult(
                        id="p:yabatech",
                        name="Yaba College of Technology",
                        type="Landmark",
                        latitude=6.5187,
                        longitude=3.3741,
                        subtitle="Yaba, Lagos",
                        category="landmark",
                        precision="neighbourhood",
                        confidence="low",
                        is_exact=False,
                        provider="photon_osm",
                    )
                ],
                provider=self.provider_id,
                status="ok",
                matched_query="Yaba",
                used_area_fallback=True,
            )

        def resolve_address(self, query, *, lat=None, lng=None, limit=8, deadline=None):
            return self.autocomplete(query, lat=lat, lng=lng, limit=limit, deadline=deadline)

        def reverse(self, lat, lng):
            return ReverseGeocodingOutcome(result=None, provider=self.provider_id, status="ok")

    class _StrongBackup(GeocodingProvider):
        provider_id = "nominatim_osm"
        _supports_deadline = True

        def __init__(self):
            self.calls = 0

        def autocomplete(self, query, *, lat=None, lng=None, limit=8, deadline=None):
            self.calls += 1
            return GeocodingOutcome(
                results=[
                    SearchResult(
                        id="n:tejuosho",
                        name="Tejuosho Market",
                        type="Landmark",
                        latitude=6.5085,
                        longitude=3.3686,
                        subtitle="Yaba, Lagos",
                        category="landmark",
                        precision="building",
                        confidence="high",
                        provider="nominatim_osm",
                    )
                ],
                provider=self.provider_id,
                status="ok",
                used_area_fallback=False,
            )

        def resolve_address(self, query, *, lat=None, lng=None, limit=8, deadline=None):
            return self.autocomplete(query, lat=lat, lng=lng, limit=limit, deadline=deadline)

        def reverse(self, lat, lng):
            return ReverseGeocodingOutcome(result=None, provider=self.provider_id, status="ok")

    weak_p = _WeakPrimary()
    strong_b = _StrongBackup()
    comp = CompositeGeocodingProvider([weak_p, strong_b])
    out_ac = comp.autocomplete("Tejuosho Market, Yaba, Lagos")
    assert weak_p.calls == 1 and strong_b.calls == 1
    assert out_ac.provider == "nominatim_osm"
    assert out_ac.results[0].id == "n:tejuosho"

    out_res = comp.resolve_address("Tejuosho Market, Yaba, Lagos")
    assert strong_b.calls == 2
    assert out_res.results[0].id == "n:tejuosho"

    # Defect 11a: Leading Lagos locality ('Magodo Brooks Estate, Lagos') triggers 'Magodo, Lagos' area fallback
    pq_brooks = parse_address_query("Magodo Brooks Estate, Lagos")
    assert pq_brooks.area_fallback_variants == ["Magodo, Lagos"]
    pq_unknown = parse_address_query("999 Zyxwvut Imaginary Crescent, Lagos")
    assert pq_unknown.area_fallback_variants == []


# ===========================================================================
# Phase A — Restore Address Search (0001 Compatibility, CORS-on-500, Redaction)
# ===========================================================================


def test_phase_a_nearby_stops_and_search_resolve_work_without_migration_0002_columns():
    """
    Phase A: LocationService.get_nearby_stops() must project only the 4 Edge columns it
    needs so /search/resolve and /location/nearby-stops succeed even on a 0001-only schema
    lacking edges.geometry_polyline and edges.geometry_source.
    """
    import importlib.util
    from pathlib import Path
    from alembic.operations import Operations
    from alembic.runtime.migration import MigrationContext
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine, inspect as sa_inspect, text
    from sqlalchemy.orm import sessionmaker
    from sqlalchemy.pool import StaticPool
    from app.core.database import get_db
    from app.main import app
    from app.services.search.geocoding import set_geocoding_provider_for_tests

    mig_path = (
        Path(__file__).resolve().parents[2]
        / "alembic"
        / "versions"
        / "0001_initial_rydr_schema.py"
    )
    spec = importlib.util.spec_from_file_location("rydr_m0001_phase_a", str(mig_path))
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    with engine.begin() as conn:
        mc = MigrationContext.configure(conn)
        with Operations.context(mc):
            mod.upgrade()
        edge_cols = {c["name"] for c in sa_inspect(conn).get_columns("edges")}
        assert "geometry_polyline" not in edge_cols
        assert "geometry_source" not in edge_cols

        conn.execute(
            text(
                "INSERT INTO bus_stops (id, name, administrative_area, city, state, stop_type, "
                "latitude, longitude, geom, status, import_method, verification_status, confidence_score) "
                "VALUES (:id, :name, :area, :city, :state, :st, :lat, :lng, :geom, :status, :im, :vs, :cs)"
            ),
            [
                {
                    "id": "lag-ikeja",
                    "name": "Ikeja Bus Terminal",
                    "area": "Ikeja",
                    "city": "Lagos",
                    "state": "Lagos",
                    "st": "terminal",
                    "lat": 6.6018,
                    "lng": 3.3515,
                    "geom": "POINT(3.3515 6.6018)",
                    "status": "active",
                    "im": "manual",
                    "vs": "estimated",
                    "cs": 0.9,
                },
                {
                    "id": "lag-oshodi",
                    "name": "Oshodi Transport Interchange",
                    "area": "Oshodi-Isolo",
                    "city": "Lagos",
                    "state": "Lagos",
                    "st": "terminal",
                    "lat": 6.5568,
                    "lng": 3.3488,
                    "geom": "POINT(3.3488 6.5568)",
                    "status": "active",
                    "im": "manual",
                    "vs": "estimated",
                    "cs": 0.9,
                },
            ],
        )
        conn.execute(
            text(
                "INSERT INTO edges (id, origin_stop_id, dest_stop_id, route_id, transport_type, "
                "distance_meters, base_duration, base_cost, fare_type, confidence_score, status, verification_status) "
                "VALUES (:id, :o, :d, :r, :t, :dist, :dur, :cost, :ft, :cs, :st, :vs)"
            ),
            {
                "id": "e-ikeja-oshodi",
                "o": "lag-ikeja",
                "d": "lag-oshodi",
                "r": None,
                "t": "danfo",
                "dist": 5000.0,
                "dur": 900.0,
                "cost": 300.0,
                "ft": "model_estimate",
                "cs": 0.8,
                "st": "active",
                "vs": "estimated",
            },
        )

    Session0001 = sessionmaker(bind=engine)

    def _override_db():
        db = Session0001()
        try:
            yield db
        finally:
            db.close()

    class _FakeAllenGeo(GeocodingProvider):
        provider_id = "photon_osm"

        def autocomplete(self, query, *, lat=None, lng=None, limit=8):
            return GeocodingOutcome(
                results=[
                    SearchResult(
                        id="photon:W100",
                        name="Allen Avenue",
                        type="Street",
                        subtitle="Ikeja, Lagos",
                        latitude=6.6015,
                        longitude=3.3521,
                        category="street",
                        category_label="Street",
                        precision="street",
                        provider="photon_osm",
                    )
                ],
                provider="photon_osm",
                status="ok",
            )

        def reverse(self, lat, lng):
            return ReverseGeocodingOutcome(result=None, provider="photon_osm", status="ok")

    prev_override = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = _override_db
    set_geocoding_provider_for_tests(_FakeAllenGeo())
    try:
        client = TestClient(app, raise_server_exceptions=False)
        r_resolve = client.get(
            "/api/v1/search/resolve?q=Allen+Avenue",
            headers={"Origin": "http://localhost:8081"},
        )
        assert r_resolve.status_code == 200
        assert r_resolve.headers.get("access-control-allow-origin") == "http://localhost:8081"
        payload = r_resolve.json()["data"]
        assert payload["resolved"]["name"] == "Allen Avenue"
        assert len(payload["nearby_stops"]) >= 1
        assert payload["nearby_stops"][0]["id"] == "lag-ikeja"
        assert payload["nearby_stops"][0]["modes"] == ["danfo"]
        assert payload["nearby_stops"][0]["has_transit_routes"] is True

        r_nearby = client.get(
            "/api/v1/location/nearby-stops?lat=6.6018&lng=3.3515",
            headers={"Origin": "http://localhost:8081"},
        )
        assert r_nearby.status_code == 200
        assert r_nearby.headers.get("access-control-allow-origin") == "http://localhost:8081"
        stops = r_nearby.json()["data"]
        assert stops[0]["id"] == "lag-ikeja"
        assert stops[0]["modes"] == ["danfo"]
    finally:
        if prev_override is not None:
            app.dependency_overrides[get_db] = prev_override
        else:
            app.dependency_overrides.pop(get_db, None)
        set_geocoding_provider_for_tests(None)


def test_phase_a_unhandled_500_preserves_cors_and_redacts_internal_database_errors():
    """
    Phase A: Unhandled database exceptions must still include Access-Control-Allow-Origin for
    allowed origins (so browsers do not misreport 500s as ERR_NETWORK) AND redact all SQL,
    table/column names, and DB driver strings from the public HTTP 500 body.
    """
    from fastapi.testclient import TestClient
    from sqlalchemy.exc import ProgrammingError
    from app.core.database import get_db
    from app.main import app

    class _ExplodingDB:
        bind = None

        def query(self, *args, **kwargs):
            raise ProgrammingError(
                "SELECT edges.geometry_polyline FROM edges WHERE edges.status = 'active'",
                {},
                Exception("(psycopg2.errors.UndefinedColumn) column edges.geometry_polyline does not exist"),
            )

        def close(self):
            pass

    def _override_broken_db():
        yield _ExplodingDB()

    prev_override = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = _override_broken_db
    try:
        client = TestClient(app, raise_server_exceptions=False)
        resp = client.get(
            "/api/v1/location/nearby-stops?lat=6.6018&lng=3.3515",
            headers={"Origin": "http://localhost:8081"},
        )
        assert resp.status_code == 500
        assert resp.headers.get("access-control-allow-origin") == "http://localhost:8081"
        body = resp.json()
        assert body["success"] is False
        assert body["error"] == "internal_server_error"
        raw_text = resp.text.lower()
        for forbidden in ("psycopg2", "sqlite3", "geometry_polyline", "undefinedcolumn", "select ", "from edges"):
            assert forbidden not in raw_text

        # Non-500 validation errors also continue to preserve CORS headers cleanly
        r_422 = client.get(
            "/api/v1/location/nearby-stops?lat=not-a-number&lng=3.3515",
            headers={"Origin": "http://localhost:8081"},
        )
        assert r_422.status_code == 422
        assert r_422.headers.get("access-control-allow-origin") == "http://localhost:8081"
    finally:
        if prev_override is not None:
            app.dependency_overrides[get_db] = prev_override
        else:
            app.dependency_overrides.pop(get_db, None)
