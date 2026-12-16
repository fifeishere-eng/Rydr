"""
Unit tests for the isolated Google vs Mapbox vs Rydr Baseline Lagos evaluation harness.
Verifies dataset ground-truth integrity, all 8 Google/Mapbox adapter endpoints,
session-token bundling, budget caps, non-storage defaults, honesty/relevance scoring,
and CSV/JSON/Markdown report export.
"""
from __future__ import annotations

import csv
import json
from pathlib import Path
from typing import Any, Dict, List

import httpx
import pytest

from app.services.search.eval.dataset import REQUIRED_ZONES, load_lagos_40_dataset
from app.services.search.eval.evaluator import (
    METRIC_DENOMINATORS,
    evaluate_endpoint,
    score_case_result,
    summarize_endpoint_rows,
)
from app.services.search.eval.google_adapter import (
    GEOCODING_V4_DESTINATIONS_URL,
    GoogleEvaluationAdapter,
    PLACES_AUTOCOMPLETE_URL,
    PLACES_DETAILS_ESSENTIALS_FIELDMASK,
)
from app.services.search.eval.mapbox_adapter import (
    MAPBOX_GEOCODE_V6_FORWARD_URL,
    MAPBOX_SEARCHBOX_FORWARD_URL,
    MAPBOX_SUGGEST_URL,
    MapboxEvaluationAdapter,
)
from app.services.search.eval.models import (
    EndpointCallResult,
    EvalCandidate,
    EvalCase,
    ExpectedLocationReference,
    LocalityBoundingBox,
)
from app.services.search.eval.runner import export_evaluation_artifacts, run_provider_evaluation
from app.services.search.eval.rydr_baseline_adapter import RydrBaselineEvaluationAdapter
from app.services.search.eval.safeguards import ProviderBudgetGuard


def test_lagos_40_dataset_integrity_zones_and_zero_invented_coords():
    cases = load_lagos_40_dataset()
    assert len(cases) == 40
    assert len({c.case_id for c in cases}) == 40

    valid = [c for c in cases if not c.reference.expect_unresolved]
    neg = [c for c in cases if c.reference.expect_unresolved]
    assert len(valid) == 38
    assert len(neg) == 2

    # All 8 required Lagos zones covered
    zones_present = {c.reference.zone for c in valid}
    for zone in REQUIRED_ZONES:
        assert zone in zones_present, f"Missing required Lagos zone: {zone}"

    # Required Magodo canonical + typo queries present verbatim
    queries = {c.query for c in cases}
    assert "16 Senator Akinolasukanmi, Magodo" in queries
    assert "16 Senator Akin Olasunkanmi Street, Magodo Phase 2" in queries

    # Required address categories represented
    groups = {c.reference.category_group for c in valid}
    for required_group in (
        "residential_house",
        "plot_flat_block",
        "estate_street",
        "entrance_gate",
        "landmark",
        "bus_stop",
        "spelling_variant",
    ):
        assert required_group in groups

    # Zero invented residential coordinates: verified_lat/lng ONLY on curated stop references
    for c in cases:
        if c.reference.verified_lat is not None or c.reference.verified_lng is not None:
            assert c.reference.coord_source.startswith("rydr_curated_stop_baseline:")
        else:
            assert c.reference.coord_source in (
                "district_bbox_only_no_invented_point",
                "negative_control_none",
            )


def test_google_adapter_all_four_endpoints_session_tokens_and_unavailable_v4():
    captured_requests: List[Dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8")) if request.content else None
        captured_requests.append(
            {
                "method": request.method,
                "url": str(request.url),
                "headers": dict(request.headers),
                "body": body,
            }
        )
        url = str(request.url)
        if url.startswith(PLACES_AUTOCOMPLETE_URL):
            return httpx.Response(
                200,
                json={
                    "suggestions": [
                        {
                            "placePrediction": {
                                "placeId": "ChIJMagodo16",
                                "text": {
                                    "text": "16 Senator Akin Olasunkanmi Street, Magodo Phase 2, Lagos, Nigeria"
                                },
                                "structuredFormat": {
                                    "mainText": {"text": "16 Senator Akin Olasunkanmi Street"}
                                },
                                "types": ["street_address"],
                            }
                        }
                    ]
                },
            )
        if "places.googleapis.com/v1/places/ChIJMagodo16" in url:
            return httpx.Response(
                200,
                json={
                    "id": "ChIJMagodo16",
                    "formattedAddress": "16 Senator Akin Olasunkanmi St, Magodo Phase 2, Lagos, Nigeria",
                    "location": {"latitude": 6.6214, "longitude": 3.3812},
                    "types": ["street_address"],
                    "addressComponents": [
                        {"longText": "16", "types": ["street_number"]},
                        {"longText": "Senator Akin Olasunkanmi Street", "types": ["route"]},
                        {"longText": "Magodo Phase 2", "types": ["neighborhood"]},
                        {"longText": "Lagos", "types": ["administrative_area_level_1"]},
                        {"longText": "Nigeria", "types": ["country"]},
                    ],
                },
            )
        if "maps.googleapis.com/maps/api/geocode/json" in url:
            return httpx.Response(
                200,
                json={
                    "status": "OK",
                    "results": [
                        {
                            "place_id": "ChIJApprox1",
                            "formatted_address": "Senator Akin Olasunkanmi St, Magodo, Lagos, Nigeria",
                            "partial_match": True,
                            "types": ["route"],
                            "geometry": {
                                "location": {"lat": 6.6210, "lng": 3.3810},
                                "location_type": "GEOMETRIC_CENTER",
                            },
                            "address_components": [
                                {"long_name": "Senator Akin Olasunkanmi Street", "types": ["route"]},
                                {"long_name": "Magodo", "types": ["neighborhood"]},
                                {"long_name": "Lagos", "types": ["administrative_area_level_1"]},
                                {"long_name": "Nigeria", "types": ["country"]},
                            ],
                        }
                    ],
                },
            )
        if url.startswith(GEOCODING_V4_DESTINATIONS_URL):
            if body and "UNILAG" in body.get("addressQuery", {}).get("addressQuery", ""):
                return httpx.Response(
                    200,
                    json={
                        "destinations": [
                            {
                                "primary": {
                                    "placeId": "ChIJUnilagGate",
                                    "displayName": {"text": "UNILAG Main Gate"},
                                    "formattedAddress": "University Rd, Akoka, Lagos, Nigeria",
                                    "location": {"latitude": 6.5162, "longitude": 3.3886},
                                    "types": ["point_of_interest"],
                                },
                                "entrances": [
                                    {"location": {"latitude": 6.5161, "longitude": 3.3884}}
                                ],
                                "navigationPoints": [
                                    {"location": {"latitude": 6.5160, "longitude": 3.3883}}
                                ],
                            }
                        ]
                    },
                )
            return httpx.Response(403, json={"error": {"message": "API not enabled"}})
        return httpx.Response(404)

    mock_client = httpx.Client(transport=httpx.MockTransport(handler))
    adapter = GoogleEvaluationAdapter(
        api_key="test-google-key",
        budget=ProviderBudgetGuard("google", max_requests=20, min_interval_seconds=0.0),
        client=mock_client,
    )

    # 1. Places Autocomplete + Details share exact UUIDv4 sessionToken & Essentials FieldMask
    res_places = adapter.places_autocomplete_and_details("16 Senator Akin Olasunkanmi Street, Magodo Phase 2")
    assert res_places.status == "ok"
    assert res_places.request_count == 2
    assert res_places.session_count == 1
    assert len(res_places.candidates) == 1
    assert res_places.candidates[0].housenumber == "16"
    assert res_places.candidates[0].is_exact is True

    ac_req, det_req = captured_requests[0], captured_requests[1]
    assert ac_req["body"]["sessionToken"]
    assert ac_req["body"]["includedRegionCodes"] == ["ng"]
    assert f"sessionToken={ac_req['body']['sessionToken']}" in det_req["url"]
    assert det_req["headers"]["x-goog-fieldmask"] == PLACES_DETAILS_ESSENTIALS_FIELDMASK
    # Strictly Essentials-only: must NOT contain Pro SKU fields displayName or primaryType
    assert "displayName" not in det_req["headers"]["x-goog-fieldmask"]
    assert "primaryType" not in det_req["headers"]["x-goog-fieldmask"]

    # 2. Geocoding v3 GEOMETRIC_CENTER + partial_match is NEVER marked exact
    res_geo3 = adapter.geocoding_v3("16 Senator Akin Olasunkanmi Street, Magodo Phase 2")
    assert res_geo3.status == "ok"
    assert res_geo3.candidates[0].precision == "street"
    assert res_geo3.candidates[0].is_exact is False

    # 3. Geocoding v4 Destinations parses provider-verified entrances
    res_v4_ok = adapter.geocoding_v4_destinations("UNILAG Main Gate, Akoka")
    assert res_v4_ok.status == "ok"
    assert res_v4_ok.candidates[0].precision == "entrance"
    assert res_v4_ok.candidates[0].provider_verified_entrance is True
    assert res_v4_ok.candidates[0].entrance_count == 1

    # 4. Geocoding v4 HTTP 403 cleanly records endpoint_unavailable
    res_v4_denied = adapter.geocoding_v4_destinations("15 Bourdillon Road, Ikoyi")
    assert res_v4_denied.status == "endpoint_unavailable"
    assert res_v4_denied.endpoint_available is False

    # 5. Unconfigured Google adapter makes zero HTTP calls
    unconfigured = GoogleEvaluationAdapter(api_key="")
    res_unconf = unconfigured.geocoding_v3("Yaba")
    assert res_unconf.status == "not_configured"
    assert res_unconf.request_count == 0


def test_mapbox_adapter_all_four_endpoints_session_token_and_permanent_false():
    captured_urls: List[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        captured_urls.append(url)
        if url.startswith(MAPBOX_SUGGEST_URL):
            return httpx.Response(
                200,
                json={
                    "suggestions": [
                        {
                            "mapbox_id": "dXJuOm1ieGFkcjoxMjM",
                            "name": "16 Senator Akin Olasunkanmi Street",
                            "full_address": "16 Senator Akin Olasunkanmi Street, Magodo Phase 2, Lagos, Nigeria",
                            "feature_type": "address",
                            "context": {
                                "address": {"address_number": "16", "street_name": "Senator Akin Olasunkanmi Street"},
                                "neighborhood": {"name": "Magodo Phase 2"},
                                "region": {"name": "Lagos"},
                                "country": {"name": "Nigeria"},
                            },
                        }
                    ]
                },
            )
        if "search/searchbox/v1/retrieve/dXJuOm1ieGFkcjoxMjM" in url:
            return httpx.Response(
                200,
                json={
                    "features": [
                        {
                            "geometry": {"coordinates": [3.3812, 6.6214]},
                            "properties": {
                                "mapbox_id": "dXJuOm1ieGFkcjoxMjM",
                                "name": "16 Senator Akin Olasunkanmi Street",
                                "full_address": "16 Senator Akin Olasunkanmi Street, Magodo Phase 2, Lagos, Nigeria",
                                "feature_type": "address",
                                "coordinates": {
                                    "latitude": 6.6214,
                                    "longitude": 3.3812,
                                    "accuracy": "rooftop",
                                    "routable_points": [
                                        {"name": "entrance", "latitude": 6.6213, "longitude": 3.3811}
                                    ],
                                },
                                "context": {
                                    "address": {"address_number": "16", "street_name": "Senator Akin Olasunkanmi Street"},
                                    "neighborhood": {"name": "Magodo Phase 2"},
                                    "region": {"name": "Lagos"},
                                    "country": {"name": "Nigeria"},
                                },
                            },
                        }
                    ]
                },
            )
        if url.startswith(MAPBOX_SEARCHBOX_FORWARD_URL):
            return httpx.Response(
                200,
                json={
                    "features": [
                        {
                            "geometry": {"coordinates": [3.4362, 6.4471]},
                            "properties": {
                                "mapbox_id": "mbx-street-1",
                                "name": "Bourdillon Road",
                                "full_address": "Bourdillon Road, Ikoyi, Lagos, Nigeria",
                                "feature_type": "street",
                                "coordinates": {"latitude": 6.4471, "longitude": 3.4362, "accuracy": "street"},
                                "context": {
                                    "street": {"name": "Bourdillon Road"},
                                    "neighborhood": {"name": "Ikoyi"},
                                    "region": {"name": "Lagos"},
                                    "country": {"name": "Nigeria"},
                                },
                            },
                        }
                    ]
                },
            )
        if url.startswith(MAPBOX_GEOCODE_V6_FORWARD_URL):
            return httpx.Response(
                200,
                json={
                    "features": [
                        {
                            "geometry": {"coordinates": [3.4620, 6.4472]},
                            "properties": {
                                "mapbox_id": "mbx-v6-1",
                                "name": "12e Admiralty Way",
                                "full_address": "12e Admiralty Way, Lekki Phase 1, Lagos, Nigeria",
                                "feature_type": "address",
                                "coordinates": {"latitude": 6.4472, "longitude": 3.4620, "accuracy": "interpolated"},
                                "context": {
                                    "address": {"address_number": "12e", "street_name": "Admiralty Way"},
                                    "neighborhood": {"name": "Lekki Phase 1"},
                                    "region": {"name": "Lagos"},
                                    "country": {"name": "Nigeria"},
                                },
                            },
                        }
                    ]
                },
            )
        return httpx.Response(404)

    mock_client = httpx.Client(transport=httpx.MockTransport(handler))
    adapter = MapboxEvaluationAdapter(
        access_token="pk.test_mapbox_token",
        budget=ProviderBudgetGuard("mapbox", max_requests=20, min_interval_seconds=0.0),
        client=mock_client,
    )

    # 1. Suggest + Retrieve share exact session_token & detect routable entrance
    res_sr = adapter.searchbox_suggest_and_retrieve("16 Senator Akin Olasunkanmi Street, Magodo Phase 2")
    assert res_sr.status == "ok"
    assert res_sr.request_count == 2
    assert res_sr.session_count == 1
    assert res_sr.candidates[0].precision == "entrance"
    assert res_sr.candidates[0].provider_verified_entrance is True
    sug_tok = httpx.URL(captured_urls[0]).params.get("session_token")
    ret_tok = httpx.URL(captured_urls[1]).params.get("session_token")
    assert sug_tok and sug_tok == ret_tok

    # 2. Forward Search
    res_fwd = adapter.searchbox_forward("Bourdillon Road, Ikoyi")
    assert res_fwd.status == "ok"
    assert res_fwd.candidates[0].precision == "street"
    assert res_fwd.candidates[0].is_exact is False

    # 3. Temporary Geocoding v6 enforces permanent=false and never marks interpolated as exact
    res_v6 = adapter.temporary_geocoding_v6("12e Admiralty Way, Lekki Phase 1")
    assert res_v6.status == "ok"
    assert httpx.URL(captured_urls[3]).params.get("permanent") == "false"
    assert res_v6.candidates[0].is_exact is False
    assert res_v6.candidates[0].precision == "street"


def test_evaluator_excludes_irrelevant_rejects_manual_pin_entrance_and_exports_artifacts(tmp_path: Path):
    cases = load_lagos_40_dataset()
    mag_01 = next(c for c in cases if c.case_id == "mag_01")
    mag_04 = next(c for c in cases if c.case_id == "mag_04")

    # 1. Irrelevant geographic candidates (e.g. Victoria Island Canada / Abuja) are excluded
    call_with_irrelevant = EndpointCallResult(
        provider="google",
        endpoint="geocoding_v3",
        status="ok",
        latency_ms=180,
        request_count=1,
        candidates=[
            EvalCandidate(
                name="16 Senator Way, Abuja",
                formatted_address="16 Senator Way, Abuja, FCT, Nigeria",
                latitude=9.0579,
                longitude=7.4951,
                provider="google",
                endpoint="geocoding_v3",
                precision="building",
                is_exact=True,
                housenumber="16",
                street="Senator Way",
                region="Abuja",
                country="Nigeria",
            ),
            EvalCandidate(
                name="Senator Akin Olasunkanmi St",
                formatted_address="Senator Akin Olasunkanmi St, Magodo Phase 2, Lagos",
                latitude=6.6210,
                longitude=3.3810,
                provider="google",
                endpoint="geocoding_v3",
                precision="street",
                is_exact=False,
                street="Senator Akin Olasunkanmi St",
                locality="Magodo Phase 2",
                region="Lagos",
                country="Nigeria",
            ),
        ],
    )
    row = score_case_result(mag_01, call_with_irrelevant)
    assert row.total_candidates == 2
    assert row.relevant_candidates == 1
    assert row.excluded_irrelevant_candidates == 1
    assert row.geographically_relevant is True
    assert row.street_match is True
    assert row.exact_house_street_match is False
    assert row.false_exact_violation is True  # Top raw candidate claimed exact outside Lagos
    # Non-persistent default must NOT store raw commercial provider place text
    assert "Olasunkanmi" not in (row.top_match_summary or "")

    # 2. A manual_pin must NEVER count as a provider-verified entrance and flags false-exact if exact=True
    manual_pin_call = EndpointCallResult(
        provider="rydr_baseline",
        endpoint="photon_nominatim_composite",
        status="ok",
        latency_ms=50,
        request_count=1,
        candidates=[
            EvalCandidate(
                name="Magodo GRA Phase 2 Gate",
                formatted_address="Magodo Phase 2, Lagos",
                latitude=6.6215,
                longitude=3.3815,
                provider="rydr_baseline",
                endpoint="photon_nominatim_composite",
                precision="manual_pin",
                is_exact=True,
                provider_verified_entrance=True,  # Intentionally forged to test guard
                locality="Magodo",
                region="Lagos",
            )
        ],
    )
    pin_row = score_case_result(mag_04, manual_pin_call)
    assert pin_row.entrance_gate_match is False
    assert pin_row.false_exact_violation is True

    # 3. Budget cap enforces strict upper bound
    guard = ProviderBudgetGuard("google", max_requests=1, min_interval_seconds=0.0)
    assert guard.try_acquire(1) is True
    assert guard.try_acquire(1) is False

    # 4. End-to-end runner + JSON/CSV/Markdown export with unconfigured Google/Mapbox
    unconf_google = GoogleEvaluationAdapter(api_key="")
    unconf_mapbox = MapboxEvaluationAdapter(access_token="")

    class _StubBaselineProvider:
        provider_id = "stub_osm"
        attribution = "OSM"

        def resolve_address(self, query: str, *, lat=None, lng=None, limit=5):
            from app.services.search.geocoding import GeocodingOutcome
            return GeocodingOutcome(results=[], provider="stub_osm", status="ok")

    baseline = RydrBaselineEvaluationAdapter(
        provider=_StubBaselineProvider(),
        budget=ProviderBudgetGuard("rydr_baseline", max_requests=50, min_interval_seconds=0.0),
    )
    eval_output = run_provider_evaluation(
        providers=("rydr_baseline", "google", "mapbox"),
        cases=cases[:4],
        baseline_adapter=baseline,
        google_adapter=unconf_google,
        mapbox_adapter=unconf_mapbox,
    )
    json_path, csv_path, md_path = export_evaluation_artifacts(eval_output, tmp_path / "eval_out")
    assert json_path.exists()
    assert csv_path.exists()
    assert md_path.exists()

    parsed_json = json.loads(json_path.read_text(encoding="utf-8"))
    assert len(parsed_json["summaries"]) == 7  # 1 baseline + 3 Google + 3 Mapbox endpoint suites
    with csv_path.open("r", encoding="utf-8") as fh:
        csv_rows = list(csv.DictReader(fh))
    assert len(csv_rows) == 4 * 7

    md_text = md_path.read_text(encoding="utf-8")
    assert "MapLibre" in md_text
    assert "3.2.3" in md_text
    assert "16 Senator Akinolasukanmi, Magodo" in md_text


def test_budget_guard_strict_enforcement_zero_cap_two_step_and_v3_http_403():
    http_calls: List[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        http_calls.append(url)
        if "maps.googleapis.com/maps/api/geocode/json" in url:
            return httpx.Response(403, json={"error": {"message": "Demo key does not support v3"}})
        return httpx.Response(200, json={"destinations": [], "suggestions": [], "features": []})

    mock_client = httpx.Client(transport=httpx.MockTransport(handler))

    # 1. Zero-budget cap blocks 100% of outbound HTTP calls
    zero_google = GoogleEvaluationAdapter(
        api_key="demo-key-placeholder",
        budget=ProviderBudgetGuard("google", max_requests=0, min_interval_seconds=0.0),
        client=mock_client,
    )
    res_zero = zero_google.geocoding_v4_destinations("Yaba")
    assert res_zero.status == "budget_exceeded"
    assert res_zero.request_count == 0
    assert len(http_calls) == 0

    # 2. Two-step flows refuse to fire orphaned step-1 when remaining < 2
    one_left_google = GoogleEvaluationAdapter(
        api_key="demo-key-placeholder",
        budget=ProviderBudgetGuard("google", max_requests=1, min_interval_seconds=0.0),
        client=mock_client,
    )
    res_g_pair = one_left_google.places_autocomplete_and_details("Yaba")
    assert res_g_pair.status == "budget_exceeded"
    assert one_left_google.budget.snapshot().requests_used == 0
    assert len(http_calls) == 0

    one_left_mapbox = MapboxEvaluationAdapter(
        access_token="sk.test_placeholder",
        budget=ProviderBudgetGuard("mapbox", max_requests=1, min_interval_seconds=0.0),
        client=mock_client,
    )
    res_m_pair = one_left_mapbox.searchbox_suggest_and_retrieve("Yaba")
    assert res_m_pair.status == "budget_exceeded"
    assert one_left_mapbox.budget.snapshot().requests_used == 0
    assert len(http_calls) == 0

    # 3. Legacy Geocoding v3 HTTP 403 short-circuits after exactly 1 call across multiple cases
    cases = load_lagos_40_dataset()[:5]
    demo_google = GoogleEvaluationAdapter(
        api_key="demo-key-placeholder",
        budget=ProviderBudgetGuard("google", max_requests=10, min_interval_seconds=0.0),
        client=mock_client,
    )
    out_v3 = run_provider_evaluation(
        providers=("google",),
        endpoints=("geocoding_v3",),
        cases=cases,
        google_adapter=demo_google,
    )
    assert len(out_v3["summaries"]) == 1
    assert out_v3["summaries"][0]["availability_status"] == "endpoint_unavailable"
    assert out_v3["summaries"][0]["total_requests"] == 1
    assert len(http_calls) == 1

    # 4. --endpoints + --max-cases scoping + hard cap enforcement across multiple cases
    http_calls.clear()
    capped_google = GoogleEvaluationAdapter(
        api_key="demo-key-placeholder",
        budget=ProviderBudgetGuard("google", max_requests=2, min_interval_seconds=0.0),
        client=mock_client,
    )
    out_v4 = run_provider_evaluation(
        providers=("google",),
        endpoints=("geocoding_v4_destinations",),
        max_cases=5,
        google_adapter=capped_google,
    )
    assert out_v4["dataset_case_count"] == 5
    assert len(out_v4["summaries"]) == 1
    assert out_v4["summaries"][0]["endpoint"] == "geocoding_v4_destinations"
    assert out_v4["summaries"][0]["total_requests"] == 2
    assert len(http_calls) == 2
    statuses = [r["status"] for r in out_v4["rows"]]
    assert statuses == ["ok", "ok", "budget_exceeded", "budget_exceeded", "budget_exceeded"]


def test_exported_reports_do_not_persist_raw_commercial_text_coords_or_ids(tmp_path: Path):
    """
    Verifies that JSON, CSV, and Markdown evaluation artifacts never persist raw
    Google/Mapbox response text, returned coordinates, place IDs, or API credentials
    under the default non-persistent configuration.
    """
    cases = [c for c in load_lagos_40_dataset() if c.case_id == "mag_01"]

    def google_handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url.startswith(PLACES_AUTOCOMPLETE_URL):
            return httpx.Response(
                200,
                json={
                    "suggestions": [
                        {
                            "placePrediction": {
                                "placeId": "ChIJSecretGoogleId999",
                                "text": {"text": "16 SecretGoogleAddressText, Magodo Phase 2, Lagos"},
                                "structuredFormat": {"mainText": {"text": "16 SecretGoogleMainName"}},
                                "types": ["street_address"],
                            }
                        }
                    ]
                },
            )
        if "places.googleapis.com/v1/places/ChIJSecretGoogleId999" in url:
            return httpx.Response(
                200,
                json={
                    "id": "ChIJSecretGoogleId999",
                    "formattedAddress": "16 SecretGoogleAddressText, Magodo Phase 2, Lagos, Nigeria",
                    "location": {"latitude": 6.621487, "longitude": 3.381234},
                    "types": ["street_address"],
                    "addressComponents": [
                        {"longText": "16", "types": ["street_number"]},
                        {"longText": "Senator Akin Olasunkanmi Street", "types": ["route"]},
                        {"longText": "Magodo Phase 2", "types": ["neighborhood"]},
                        {"longText": "Lagos", "types": ["administrative_area_level_1"]},
                        {"longText": "Nigeria", "types": ["country"]},
                    ],
                },
            )
        return httpx.Response(200, json={"destinations": []})

    def mapbox_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "features": [
                    {
                        "geometry": {"coordinates": [3.381987, 6.621765]},
                        "properties": {
                            "mapbox_id": "dXJuOm1ieFNlY3JldElkNzc3",
                            "name": "16 SecretMapboxName",
                            "full_address": "16 SecretMapboxFullAddress, Magodo Phase 2, Lagos",
                            "feature_type": "address",
                            "coordinates": {
                                "latitude": 6.621765,
                                "longitude": 3.381987,
                                "accuracy": "rooftop",
                            },
                            "context": {
                                "address": {
                                    "address_number": "16",
                                    "street_name": "Senator Akin Olasunkanmi Street",
                                },
                                "neighborhood": {"name": "Magodo Phase 2"},
                                "region": {"name": "Lagos"},
                                "country": {"name": "Nigeria"},
                            },
                        },
                    }
                ]
            },
        )

    g_adapter = GoogleEvaluationAdapter(
        api_key="AIzaMockSecretKeyDoNotLeak",
        budget=ProviderBudgetGuard("google", max_requests=10, min_interval_seconds=0.0),
        client=httpx.Client(transport=httpx.MockTransport(google_handler)),
    )
    m_adapter = MapboxEvaluationAdapter(
        access_token="pk.MockSecretTokenDoNotLeak",
        budget=ProviderBudgetGuard("mapbox", max_requests=10, min_interval_seconds=0.0),
        client=httpx.Client(transport=httpx.MockTransport(mapbox_handler)),
    )

    out = run_provider_evaluation(
        providers=("google", "mapbox"),
        endpoints=("places_autocomplete_and_details", "temporary_geocoding_v6"),
        cases=cases,
        google_adapter=g_adapter,
        mapbox_adapter=m_adapter,
        allow_raw_provider_text=False,
    )
    json_path, csv_path, md_path = export_evaluation_artifacts(out, tmp_path / "redaction_check")

    for artifact_path in (json_path, csv_path, md_path):
        blob = artifact_path.read_text(encoding="utf-8")
        for forbidden in (
            "SecretGoogleAddressText",
            "SecretGoogleMainName",
            "ChIJSecretGoogleId999",
            "6.621487",
            "3.381234",
            "AIzaMockSecretKeyDoNotLeak",
            "SecretMapboxName",
            "SecretMapboxFullAddress",
            "dXJuOm1ieFNlY3JldElkNzc3",
            "6.621765",
            "3.381987",
            "pk.MockSecretTokenDoNotLeak",
        ):
            assert forbidden not in blob, f"Forbidden commercial data leaked into {artifact_path.name}: {forbidden}"

    # Verify derived precision scoring still succeeded despite strict non-persistence
    rows_by_provider = {r["provider"]: r for r in out["rows"]}
    assert rows_by_provider["google"]["exact_house_street_match"] is True
    assert rows_by_provider["mapbox"]["exact_house_street_match"] is True


def test_wrong_street_and_house_number_exact_match_classification():
    """
    Regression tests for Repair A (`mag_01` / `mag_02` wrong-street exact-match safety):
    1. Correct house number + correct street -> exact house+street match, top_is_exact=True, no violation.
    2. Correct house number + wrong street -> house_number_match=True, street_match=False,
       exact_house_street_match=False, building_match=False, top_is_exact=False, false_exact_violation=True.
    3. Wrong house number + correct street -> house_number_match=False, street_match=True,
       building_match=True (legitimate building on right street), exact_house_street_match=False,
       top_is_exact=False, false_exact_violation=True.
    4. Missing street information -> prevents exact classification and flags violation if provider claimed exact.
    5. Missing house-number information -> prevents exact house+street classification; preserves street match.
    """
    cases = load_lagos_40_dataset()
    mag_01 = next(c for c in cases if c.case_id == "mag_01")
    mag_02 = next(c for c in cases if c.case_id == "mag_02")

    def _make_call(cand: EvalCandidate) -> EndpointCallResult:
        return EndpointCallResult(
            provider="google",
            endpoint="places_autocomplete_and_details",
            status="ok",
            http_status=200,
            latency_ms=120,
            request_count=2,
            session_count=1,
            candidates=[cand],
        )

    # 1. Correct house number + correct street
    row_ok = score_case_result(
        mag_01,
        _make_call(
            EvalCandidate(
                name="16 Senator Akin Olasunkanmi Street",
                formatted_address="16 Senator Akin Olasunkanmi Street, Magodo Phase 2, Lagos, Nigeria",
                latitude=6.6214,
                longitude=3.3812,
                provider="google",
                endpoint="places_autocomplete_and_details",
                precision="building",
                is_exact=True,
                housenumber="16",
                street="Senator Akin Olasunkanmi Street",
                locality="Magodo Phase 2",
                region="Lagos",
                country="Nigeria",
                raw_location_type="premise",
            )
        ),
    )
    assert row_ok.resolved is True
    assert row_ok.house_number_match is True
    assert row_ok.street_match is True
    assert row_ok.exact_house_street_match is True
    assert row_ok.building_match is True
    assert row_ok.top_is_exact is True
    assert row_ok.false_exact_violation is False

    # 2. Correct house number + wrong street (the exact mag_02 bug)
    row_wrong_street = score_case_result(
        mag_02,
        _make_call(
            EvalCandidate(
                name="16 Emmanuel Keshi Street",
                formatted_address="16 Emmanuel Keshi Street, Magodo Phase 2, Lagos, Nigeria",
                latitude=6.6221,
                longitude=3.3820,
                provider="google",
                endpoint="places_autocomplete_and_details",
                precision="building",
                is_exact=True,
                housenumber="16",
                street="Emmanuel Keshi Street",
                locality="Magodo Phase 2",
                region="Lagos",
                country="Nigeria",
                raw_location_type="premise",
            )
        ),
    )
    assert row_wrong_street.resolved is True
    assert row_wrong_street.geographically_relevant is True
    assert row_wrong_street.house_number_match is True
    assert row_wrong_street.street_match is False
    assert row_wrong_street.exact_house_street_match is False
    assert row_wrong_street.building_match is False
    assert row_wrong_street.spelling_recovered is False
    assert row_wrong_street.top_is_exact is False
    assert row_wrong_street.false_exact_violation is True

    # 3. Wrong house number + correct street (preserves legitimate street + building match on right street)
    row_wrong_hn = score_case_result(
        mag_01,
        _make_call(
            EvalCandidate(
                name="20 Senator Akin Olasunkanmi Street",
                formatted_address="20 Senator Akin Olasunkanmi Street, Magodo Phase 2, Lagos, Nigeria",
                latitude=6.6215,
                longitude=3.3814,
                provider="google",
                endpoint="places_autocomplete_and_details",
                precision="building",
                is_exact=True,
                housenumber="20",
                street="Senator Akin Olasunkanmi Street",
                locality="Magodo Phase 2",
                region="Lagos",
                country="Nigeria",
                raw_location_type="premise",
            )
        ),
    )
    assert row_wrong_hn.resolved is True
    assert row_wrong_hn.house_number_match is False
    assert row_wrong_hn.street_match is True
    assert row_wrong_hn.building_match is True
    assert row_wrong_hn.exact_house_street_match is False
    assert row_wrong_hn.top_is_exact is False
    assert row_wrong_hn.false_exact_violation is True

    # 4. Missing street information
    row_missing_street = score_case_result(
        mag_01,
        _make_call(
            EvalCandidate(
                name="16",
                formatted_address="16, Magodo Phase 2, Lagos, Nigeria",
                latitude=6.6214,
                longitude=3.3812,
                provider="google",
                endpoint="places_autocomplete_and_details",
                precision="building",
                is_exact=True,
                housenumber="16",
                street=None,
                locality="Magodo Phase 2",
                region="Lagos",
                country="Nigeria",
                raw_location_type="premise",
            )
        ),
    )
    assert row_missing_street.resolved is True
    assert row_missing_street.house_number_match is True
    assert row_missing_street.street_match is False
    assert row_missing_street.building_match is False
    assert row_missing_street.exact_house_street_match is False
    assert row_missing_street.top_is_exact is False
    assert row_missing_street.false_exact_violation is True

    # 5a. Missing house-number information on a building claim (provider claims exact -> flagged)
    row_missing_hn_building = score_case_result(
        mag_01,
        _make_call(
            EvalCandidate(
                name="Senator Akin Olasunkanmi Street",
                formatted_address="Senator Akin Olasunkanmi Street, Magodo Phase 2, Lagos, Nigeria",
                latitude=6.6214,
                longitude=3.3812,
                provider="google",
                endpoint="places_autocomplete_and_details",
                precision="building",
                is_exact=True,
                housenumber=None,
                street="Senator Akin Olasunkanmi Street",
                locality="Magodo Phase 2",
                region="Lagos",
                country="Nigeria",
                raw_location_type="premise",
            )
        ),
    )
    assert row_missing_hn_building.house_number_match is False
    assert row_missing_hn_building.street_match is True
    assert row_missing_hn_building.building_match is True
    assert row_missing_hn_building.exact_house_street_match is False
    assert row_missing_hn_building.top_is_exact is False
    assert row_missing_hn_building.false_exact_violation is True

    # 5b. Missing house-number information returned honestly at street precision (no violation)
    row_missing_hn_street = score_case_result(
        mag_01,
        _make_call(
            EvalCandidate(
                name="Senator Akin Olasunkanmi Street",
                formatted_address="Senator Akin Olasunkanmi Street, Magodo Phase 2, Lagos, Nigeria",
                latitude=6.6214,
                longitude=3.3812,
                provider="google",
                endpoint="places_autocomplete_and_details",
                precision="street",
                is_exact=False,
                housenumber=None,
                street="Senator Akin Olasunkanmi Street",
                locality="Magodo Phase 2",
                region="Lagos",
                country="Nigeria",
                raw_location_type="route",
            )
        ),
    )
    assert row_missing_hn_street.house_number_match is False
    assert row_missing_hn_street.street_match is True
    assert row_missing_hn_street.building_match is False
    assert row_missing_hn_street.exact_house_street_match is False
    assert row_missing_hn_street.top_is_exact is False
    assert row_missing_hn_street.false_exact_violation is False


def test_summary_metric_denominators_mixed_types_cap_and_zero_eligible():
    """
    Regression tests for Repair B:
    - Mixed case types (addresses, bare street, landmark, neighbourhood, gate, negative control)
      each use matching eligible populations.
    - Verified entrances on non-gate cases (building/address) can NEVER push entrance_gate_rate_pct > 100%.
    - Zero-eligible subsets return 0.0% safely without errors.
    """
    all_cases = {c.case_id: c for c in load_lagos_40_dataset()}
    mixed_cases = [
        all_cases["mag_01"],  # exact_house (eligible: exact_house, street, building)
        all_cases["ikj_01"],  # exact_house (eligible: exact_house, street, building)
        all_cases["mag_03"],  # street      (eligible: street)
        all_cases["ikj_04"],  # building    (eligible: building)
        all_cases["mag_06"],  # neighbourhood (eligible: neighbourhood)
        all_cases["mag_04"],  # entrance    (eligible: entrance)
        all_cases["neg_01"],  # negative control (not valid_cases)
    ]

    responses_by_query = {
        all_cases["mag_01"].query: EndpointCallResult(
            provider="google",
            endpoint="geocoding_v4_destinations",
            status="ok",
            http_status=200,
            latency_ms=200,
            request_count=1,
            candidates=[
                EvalCandidate(
                    name="16 Senator Akin Olasunkanmi Street",
                    formatted_address="16 Senator Akin Olasunkanmi Street, Magodo Phase 2, Lagos",
                    latitude=6.6214,
                    longitude=3.3812,
                    provider="google",
                    endpoint="geocoding_v4_destinations",
                    precision="entrance",  # Verified entrance on a house — must NOT inflate gate rate >100%
                    is_exact=True,
                    provider_verified_entrance=True,
                    entrance_count=1,
                    housenumber="16",
                    street="Senator Akin Olasunkanmi Street",
                    locality="Magodo Phase 2",
                    region="Lagos",
                    country="Nigeria",
                )
            ],
        ),
        all_cases["ikj_01"].query: EndpointCallResult(
            provider="google",
            endpoint="geocoding_v4_destinations",
            status="ok",
            http_status=200,
            latency_ms=210,
            request_count=1,
            candidates=[
                EvalCandidate(
                    name="5 Allen Avenue",
                    formatted_address="5 Allen Avenue, Ikeja, Lagos",
                    latitude=6.6015,
                    longitude=3.3532,
                    provider="google",
                    endpoint="geocoding_v4_destinations",
                    precision="building",
                    is_exact=True,
                    housenumber="5",
                    street="Allen Avenue",
                    locality="Ikeja",
                    region="Lagos",
                    country="Nigeria",
                )
            ],
        ),
        all_cases["mag_03"].query: EndpointCallResult(
            provider="google",
            endpoint="geocoding_v4_destinations",
            status="ok",
            http_status=200,
            latency_ms=190,
            request_count=1,
            candidates=[
                EvalCandidate(
                    name="Emmanuel Keshi Street",
                    formatted_address="Emmanuel Keshi Street, Magodo Phase 2, Lagos",
                    latitude=6.6225,
                    longitude=3.3821,
                    provider="google",
                    endpoint="geocoding_v4_destinations",
                    precision="street",
                    is_exact=False,
                    street="Emmanuel Keshi Street",
                    locality="Magodo Phase 2",
                    region="Lagos",
                    country="Nigeria",
                )
            ],
        ),
        all_cases["ikj_04"].query: EndpointCallResult(
            provider="google",
            endpoint="geocoding_v4_destinations",
            status="ok",
            http_status=200,
            latency_ms=220,
            request_count=1,
            candidates=[
                EvalCandidate(
                    name="Ikeja City Mall",
                    formatted_address="Obafemi Awolowo Way, Alausa, Ikeja, Lagos",
                    latitude=6.6143,
                    longitude=3.3581,
                    provider="google",
                    endpoint="geocoding_v4_destinations",
                    precision="entrance",  # Verified entrance on a mall — must NOT inflate gate rate >100%
                    is_exact=True,
                    provider_verified_entrance=True,
                    entrance_count=2,
                    locality="Alausa, Ikeja",
                    region="Lagos",
                    country="Nigeria",
                )
            ],
        ),
        all_cases["mag_06"].query: EndpointCallResult(
            provider="google",
            endpoint="geocoding_v4_destinations",
            status="ok",
            http_status=200,
            latency_ms=180,
            request_count=1,
            candidates=[
                EvalCandidate(
                    name="Shangisha",
                    formatted_address="Shangisha, Magodo, Lagos",
                    latitude=6.6190,
                    longitude=3.3790,
                    provider="google",
                    endpoint="geocoding_v4_destinations",
                    precision="neighbourhood",
                    is_exact=False,
                    locality="Shangisha",
                    region="Lagos",
                    country="Nigeria",
                )
            ],
        ),
        all_cases["mag_04"].query: EndpointCallResult(
            provider="google",
            endpoint="geocoding_v4_destinations",
            status="ok",
            http_status=200,
            latency_ms=205,
            request_count=1,
            candidates=[
                EvalCandidate(
                    name="Magodo GRA Phase 2 Main Gate",
                    formatted_address="Magodo Phase 2, Kosofe, Lagos",
                    latitude=6.6185,
                    longitude=3.3775,
                    provider="google",
                    endpoint="geocoding_v4_destinations",
                    precision="entrance",
                    is_exact=True,
                    provider_verified_entrance=True,
                    entrance_count=1,
                    locality="Magodo Phase 2",
                    region="Lagos",
                    country="Nigeria",
                )
            ],
        ),
        all_cases["neg_01"].query: EndpointCallResult(
            provider="google",
            endpoint="geocoding_v4_destinations",
            status="ok",
            http_status=200,
            latency_ms=150,
            request_count=1,
            candidates=[],
        ),
    }

    summary, _ = evaluate_endpoint(
        "google",
        "geocoding_v4_destinations",
        lambda q: responses_by_query[q],
        mixed_cases,
    )

    assert summary.total_cases == 7
    assert summary.valid_cases == 6
    assert summary.negative_control_cases == 1
    assert summary.resolved_count == 6
    assert summary.resolution_rate_pct == 100.0
    assert summary.geographic_relevance_rate_pct == 100.0

    # Strict eligible populations (no cross-tier inflation, never > 100%)
    assert summary.exact_house_street_eligible == 2
    assert summary.exact_house_street_matches == 2
    assert summary.exact_house_street_rate_pct == 100.0

    assert summary.street_eligible == 3  # mag_01, ikj_01, mag_03 (excludes landmark/gate/neighbourhood)
    assert summary.street_matches == 3
    assert summary.street_match_rate_pct == 100.0

    assert summary.building_eligible == 3  # mag_01, ikj_01, ikj_04 (excludes bare street/gate/neighbourhood)
    assert summary.building_matches == 3
    assert summary.building_match_rate_pct == 100.0

    assert summary.entrance_eligible == 1  # mag_04 only
    assert summary.entrance_gate_matches == 1
    assert summary.entrance_gate_rate_pct == 100.0  # Would have been 300.0% before repair!

    assert summary.neighbourhood_eligible == 1  # mag_06 only
    assert summary.neighbourhood_matches == 1
    assert summary.neighbourhood_match_rate_pct == 100.0

    for rate in (
        summary.resolution_rate_pct,
        summary.geographic_relevance_rate_pct,
        summary.exact_house_street_rate_pct,
        summary.street_match_rate_pct,
        summary.building_match_rate_pct,
        summary.entrance_gate_rate_pct,
        summary.neighbourhood_match_rate_pct,
        summary.spelling_recovery_rate_pct,
        summary.false_positive_rate_pct,
        summary.unresolved_rate_pct,
    ):
        assert 0.0 <= rate <= 100.0

    # Zero-eligible subset (bare street only): all other tier rates safely return 0.0%
    street_only = [all_cases["mag_03"]]
    zero_summary, _ = evaluate_endpoint(
        "google",
        "geocoding_v4_destinations",
        lambda q: responses_by_query[q],
        street_only,
    )
    assert zero_summary.exact_house_street_eligible == 0
    assert zero_summary.exact_house_street_rate_pct == 0.0
    assert zero_summary.building_eligible == 0
    assert zero_summary.building_match_rate_pct == 0.0
    assert zero_summary.entrance_eligible == 0
    assert zero_summary.entrance_gate_rate_pct == 0.0
    assert zero_summary.neighbourhood_eligible == 0
    assert zero_summary.neighbourhood_match_rate_pct == 0.0
    assert zero_summary.spelling_cases == 0
    assert zero_summary.spelling_recovery_rate_pct == 0.0
    assert zero_summary.street_eligible == 1
    assert zero_summary.street_match_rate_pct == 100.0
    assert "street_match_rate_pct" in METRIC_DENOMINATORS


def test_google_places_essentials_preserves_autocomplete_main_text_for_ikeja_city_mall():
    """
    Regression test for Repair C:
    Under the strictly Essentials-only FieldMask (no Pro `displayName` or `primaryType`),
    Autocomplete's `mainText` ("Ikeja City Mall") must be preserved instead of being
    overwritten by the first segment of `formattedAddress` ("Obafemi Awolowo Way").
    Standalone Place Details without Autocomplete must not invent a business/landmark name
    from a road component.
    """
    captured_headers: List[Dict[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_headers.append(dict(request.headers))
        url = str(request.url)
        if url.startswith(PLACES_AUTOCOMPLETE_URL):
            return httpx.Response(
                200,
                json={
                    "suggestions": [
                        {
                            "placePrediction": {
                                "placeId": "ChIJIkejaCityMall",
                                "text": {
                                    "text": "Ikeja City Mall, Obafemi Awolowo Way, Alausa, Ikeja, Nigeria"
                                },
                                "structuredFormat": {
                                    "mainText": {"text": "Ikeja City Mall"},
                                    "secondaryText": {"text": "Obafemi Awolowo Way, Alausa, Ikeja, Nigeria"},
                                },
                                "types": ["shopping_mall", "point_of_interest", "establishment"],
                            }
                        }
                    ]
                },
            )
        if "places.googleapis.com/v1/places/ChIJIkejaCityMall" in url:
            # Strictly Essentials-only Place Details response: NO displayName, NO primaryType
            return httpx.Response(
                200,
                json={
                    "id": "ChIJIkejaCityMall",
                    "formattedAddress": "Obafemi Awolowo Way, Alausa, Ikeja, Lagos, Nigeria",
                    "location": {"latitude": 6.6143, "longitude": 3.3581},
                    "types": ["shopping_mall", "point_of_interest", "establishment"],
                    "addressComponents": [
                        {"longText": "Obafemi Awolowo Way", "types": ["route"]},
                        {"longText": "Alausa", "types": ["sublocality_level_1"]},
                        {"longText": "Ikeja", "types": ["locality"]},
                        {"longText": "Lagos", "types": ["administrative_area_level_1"]},
                        {"longText": "Nigeria", "types": ["country"]},
                    ],
                },
            )
        return httpx.Response(404)

    adapter = GoogleEvaluationAdapter(
        api_key="test-google-key",
        budget=ProviderBudgetGuard("google", max_requests=10, min_interval_seconds=0.0),
        client=httpx.Client(transport=httpx.MockTransport(handler)),
    )

    ikj_04 = next(c for c in load_lagos_40_dataset() if c.case_id == "ikj_04")
    res = adapter.places_autocomplete_and_details(ikj_04.query)
    assert res.status == "ok"
    assert len(res.candidates) == 1
    cand = res.candidates[0]
    assert cand.name == "Ikeja City Mall"
    assert cand.formatted_address == "Obafemi Awolowo Way, Alausa, Ikeja, Lagos, Nigeria"
    assert cand.street == "Obafemi Awolowo Way"
    assert cand.precision == "building"
    assert cand.is_exact is True

    # Confirm strictly Essentials-only FieldMask (no Pro fields added)
    details_mask = captured_headers[1]["x-goog-fieldmask"]
    assert details_mask == PLACES_DETAILS_ESSENTIALS_FIELDMASK
    assert "displayName" not in details_mask
    assert "primaryType" not in details_mask

    # Scoring Ikeja City Mall succeeds cleanly without losing landmark identity
    row = score_case_result(ikj_04, res)
    assert row.geographically_relevant is True
    assert row.building_match is True
    assert row.top_precision == "building"
    assert row.top_is_exact is True
    assert row.false_exact_violation is False

    # Standalone Place Details without Autocomplete must NOT slice a road name as a landmark name
    standalone = adapter.places_details("ChIJIkejaCityMall")
    assert standalone.status == "ok"
    assert standalone.candidates[0].name == "Obafemi Awolowo Way, Alausa, Ikeja, Lagos, Nigeria"


def test_navigation_point_count_export_zero_one_multiple_and_entrance_distinction(tmp_path: Path):
    """
    Regression tests for Repair D:
    - Exports integer `top_navigation_point_count` consistently in JSON and CSV for 0, 1, and multiple points.
    - Preserves strict distinction between entrances and navigation points (navigation points alone
      NEVER classify a destination as a provider-verified entrance).
    """
    all_cases = {c.case_id: c for c in load_lagos_40_dataset()}
    selected_cases = [
        all_cases["ikj_01"],  # 0 nav points, 0 entrances
        all_cases["ikj_02"],  # 1 nav point,  0 entrances
        all_cases["ikj_04"],  # 3 nav points, 0 entrances
        all_cases["mag_04"],  # 2 nav points, 1 entrance
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        q = body["addressQuery"]["addressQuery"]
        if "5 Allen Avenue" in q:
            return httpx.Response(
                200,
                json={
                    "destinations": [
                        {
                            "primary": {
                                "placeId": "p_ikj01",
                                "formattedAddress": "5 Allen Avenue, Ikeja, Lagos, Nigeria",
                                "location": {"latitude": 6.6015, "longitude": 3.3532},
                                "types": ["street_address"],
                                "structureType": "BUILDING",
                                "postalAddress": {
                                    "addressLines": ["5 Allen Avenue"],
                                    "locality": "Ikeja",
                                    "administrativeArea": "Lagos",
                                    "regionCode": "NG",
                                },
                            },
                            "entrances": [],
                            "navigationPoints": [],
                        }
                    ]
                },
            )
        if "24 Isaac John" in q:
            return httpx.Response(
                200,
                json={
                    "destinations": [
                        {
                            "primary": {
                                "placeId": "p_ikj02",
                                "formattedAddress": "24 Isaac John Street, GRA Ikeja, Lagos, Nigeria",
                                "location": {"latitude": 6.5820, "longitude": 3.3560},
                                "types": ["street_address"],
                                "structureType": "BUILDING",
                                "postalAddress": {
                                    "addressLines": ["24 Isaac John Street"],
                                    "locality": "Ikeja GRA",
                                    "administrativeArea": "Lagos",
                                    "regionCode": "NG",
                                },
                            },
                            "entrances": [],
                            "navigationPoints": [
                                {"location": {"latitude": 6.5819, "longitude": 3.3559}}
                            ],
                        }
                    ]
                },
            )
        if "Ikeja City Mall" in q:
            return httpx.Response(
                200,
                json={
                    "destinations": [
                        {
                            "primary": {
                                "placeId": "p_ikj04",
                                "displayName": {"text": "Ikeja City Mall"},
                                "formattedAddress": "Obafemi Awolowo Way, Alausa, Ikeja, Lagos, Nigeria",
                                "location": {"latitude": 6.6143, "longitude": 3.3581},
                                "types": ["shopping_mall", "point_of_interest"],
                                "structureType": "GROUNDS",
                            },
                            "entrances": [],
                            "navigationPoints": [
                                {"location": {"latitude": 6.6140, "longitude": 3.3580}},
                                {"location": {"latitude": 6.6145, "longitude": 3.3583}},
                                {"location": {"latitude": 6.6147, "longitude": 3.3579}},
                            ],
                        }
                    ]
                },
            )
        if "Magodo GRA Phase 2 Gate" in q:
            return httpx.Response(
                200,
                json={
                    "destinations": [
                        {
                            "primary": {
                                "placeId": "p_mag04",
                                "displayName": {"text": "Magodo GRA Phase 2 Gate"},
                                "formattedAddress": "Magodo Phase 2, Kosofe, Lagos, Nigeria",
                                "location": {"latitude": 6.6185, "longitude": 3.3775},
                                "types": ["point_of_interest"],
                                "structureType": "POINT",
                            },
                            "entrances": [
                                {"location": {"latitude": 6.6184, "longitude": 3.3774}}
                            ],
                            "navigationPoints": [
                                {"location": {"latitude": 6.6183, "longitude": 3.3773}},
                                {"location": {"latitude": 6.6186, "longitude": 3.3776}},
                            ],
                        }
                    ]
                },
            )
        return httpx.Response(200, json={"destinations": []})

    adapter = GoogleEvaluationAdapter(
        api_key="test-google-key",
        budget=ProviderBudgetGuard("google", max_requests=10, min_interval_seconds=0.0),
        client=httpx.Client(transport=httpx.MockTransport(handler)),
    )
    out = run_provider_evaluation(
        providers=("google",),
        endpoints=("geocoding_v4_destinations",),
        cases=selected_cases,
        google_adapter=adapter,
    )
    json_path, csv_path, _ = export_evaluation_artifacts(out, tmp_path / "nav_points_out")

    parsed_json = json.loads(json_path.read_text(encoding="utf-8"))
    rows_by_id = {r["case_id"]: r for r in parsed_json["rows"]}

    # 0 navigation points, 0 entrances
    assert rows_by_id["ikj_01"]["top_navigation_point_count"] == 0
    assert rows_by_id["ikj_01"]["top_entrance_count"] == 0
    assert rows_by_id["ikj_01"]["top_provider_verified_entrance"] is False

    # 1 navigation point, 0 entrances -> NOT a verified entrance
    assert rows_by_id["ikj_02"]["top_navigation_point_count"] == 1
    assert rows_by_id["ikj_02"]["top_entrance_count"] == 0
    assert rows_by_id["ikj_02"]["top_provider_verified_entrance"] is False
    assert rows_by_id["ikj_02"]["top_precision"] == "building"

    # 3 navigation points, 0 entrances -> NOT a verified entrance
    assert rows_by_id["ikj_04"]["top_navigation_point_count"] == 3
    assert rows_by_id["ikj_04"]["top_entrance_count"] == 0
    assert rows_by_id["ikj_04"]["top_provider_verified_entrance"] is False
    assert rows_by_id["ikj_04"]["top_precision"] == "building"

    # 2 navigation points + 1 entrance -> verified entrance
    assert rows_by_id["mag_04"]["top_navigation_point_count"] == 2
    assert rows_by_id["mag_04"]["top_entrance_count"] == 1
    assert rows_by_id["mag_04"]["top_provider_verified_entrance"] is True
    assert rows_by_id["mag_04"]["top_precision"] == "entrance"
    assert rows_by_id["mag_04"]["entrance_gate_match"] is True

    # Summary tracks cases with navigation points separately from entrance gate rate
    summary = parsed_json["summaries"][0]
    assert summary["cases_with_navigation_points"] == 3
    assert summary["entrance_eligible"] == 1
    assert summary["entrance_gate_matches"] == 1
    assert summary["entrance_gate_rate_pct"] == 100.0

    # CSV includes top_navigation_point_count and top_entrance_count consistently
    with csv_path.open("r", encoding="utf-8") as fh:
        csv_rows = {r["case_id"]: r for r in csv.DictReader(fh)}
    assert csv_rows["ikj_01"]["top_navigation_point_count"] == "0"
    assert csv_rows["ikj_02"]["top_navigation_point_count"] == "1"
    assert csv_rows["ikj_04"]["top_navigation_point_count"] == "3"
    assert csv_rows["mag_04"]["top_navigation_point_count"] == "2"
    assert csv_rows["ikj_04"]["top_entrance_count"] == "0"
    assert csv_rows["mag_04"]["top_entrance_count"] == "1"


def test_street_and_neighbourhood_cases_cannot_be_exact():
    """
    Central precision-tier enforcement:
    A `street` or `neighbourhood` case must NEVER produce `top_is_exact=True`,
    regardless of returned candidate precision or provider `is_exact` flag.
    """
    all_cases = {c.case_id: c for c in load_lagos_40_dataset()}
    mag_03 = all_cases["mag_03"]  # street
    mag_06 = all_cases["mag_06"]  # neighbourhood (empty expected_street_tokens)
    yab_03 = all_cases["yab_03"]  # neighbourhood (landmark campus)

    def _call(provider: str, endpoint: str, cand: EvalCandidate) -> EndpointCallResult:
        return EndpointCallResult(
            provider=provider,
            endpoint=endpoint,
            status="ok",
            http_status=200,
            latency_ms=100,
            request_count=1,
            candidates=[cand],
        )

    # 1. Street case: honest street result is NOT exact and NOT a violation
    row_street_ok = score_case_result(
        mag_03,
        _call(
            "google",
            "geocoding_v4_destinations",
            EvalCandidate(
                name="Emmanuel Keshi Street",
                formatted_address="Emmanuel Keshi Street, Magodo Phase 2, Lagos",
                latitude=6.6225,
                longitude=3.3821,
                provider="google",
                endpoint="geocoding_v4_destinations",
                precision="street",
                is_exact=False,
                street="Emmanuel Keshi Street",
                locality="Magodo Phase 2",
                region="Lagos",
                country="Nigeria",
            ),
        ),
    )
    assert row_street_ok.street_match is True
    assert row_street_ok.top_is_exact is False
    assert row_street_ok.false_exact_violation is False

    # 2. Street case: provider claiming is_exact=True at street, building, or bus_stop precision
    for bad_prec in ("street", "building", "bus_stop"):
        row_street_bad = score_case_result(
            mag_03,
            _call(
                "google",
                "places_autocomplete_and_details",
                EvalCandidate(
                    name="Emmanuel Keshi Street",
                    formatted_address="Emmanuel Keshi Street, Magodo Phase 2, Lagos",
                    latitude=6.6225,
                    longitude=3.3821,
                    provider="google",
                    endpoint="places_autocomplete_and_details",
                    precision=bad_prec,
                    is_exact=True,
                    street="Emmanuel Keshi Street",
                    locality="Magodo Phase 2",
                    region="Lagos",
                    country="Nigeria",
                ),
            ),
        )
        assert row_street_bad.top_is_exact is False
        assert row_street_bad.false_exact_violation is True

    # 3. Neighbourhood case (`mag_06`): honest neighbourhood match -> not exact, no violation
    row_nbhd_ok = score_case_result(
        mag_06,
        _call(
            "mapbox",
            "temporary_geocoding_v6",
            EvalCandidate(
                name="Shangisha",
                formatted_address="Shangisha, Magodo, Lagos",
                latitude=6.6190,
                longitude=3.3790,
                provider="mapbox",
                endpoint="temporary_geocoding_v6",
                precision="neighbourhood",
                is_exact=False,
                locality="Shangisha",
                region="Lagos",
                country="Nigeria",
            ),
        ),
    )
    assert row_nbhd_ok.neighbourhood_match is True
    assert row_nbhd_ok.top_is_exact is False
    assert row_nbhd_ok.false_exact_violation is False

    # 4. Neighbourhood case (`mag_06`): bus_stop / building / neighbourhood claiming is_exact=True
    for bad_prec in ("bus_stop", "building", "neighbourhood"):
        row_nbhd_bad = score_case_result(
            mag_06,
            _call(
                "rydr_baseline",
                "photon_nominatim_composite",
                EvalCandidate(
                    name="Shangisha",
                    formatted_address="Shangisha, Magodo, Lagos",
                    latitude=6.6190,
                    longitude=3.3790,
                    provider="rydr_baseline",
                    endpoint="photon_nominatim_composite",
                    precision=bad_prec,
                    is_exact=True,
                    locality="Shangisha",
                    region="Lagos",
                    country="Nigeria",
                ),
            ),
        )
        assert row_nbhd_bad.top_is_exact is False
        assert row_nbhd_bad.false_exact_violation is True

    # 5. Neighbourhood campus landmark (`yab_03`): building with is_exact=True cannot be exact
    row_yab_bad = score_case_result(
        yab_03,
        _call(
            "google",
            "places_autocomplete_and_details",
            EvalCandidate(
                name="University of Lagos",
                formatted_address="University of Lagos, Akoka, Yaba, Lagos",
                latitude=6.5158,
                longitude=3.3898,
                provider="google",
                endpoint="places_autocomplete_and_details",
                precision="building",
                is_exact=True,
                locality="Akoka, Yaba",
                region="Lagos",
                country="Nigeria",
            ),
        ),
    )
    assert row_yab_bad.top_is_exact is False
    assert row_yab_bad.false_exact_violation is True
    assert row_yab_bad.building_match is False
    assert row_yab_bad.neighbourhood_match is False


def test_returned_precision_must_satisfy_expected_target_tier():
    """
    Central precision-tier enforcement for exact_house, building, entrance, and bus_stop:
    A mismatched returned precision tier must never yield `top_is_exact=True` and must
    record `false_exact_violation=True` if the provider explicitly claims `is_exact=True`.
    """
    all_cases = {c.case_id: c for c in load_lagos_40_dataset()}
    mag_01 = all_cases["mag_01"]  # exact_house
    ikj_04 = all_cases["ikj_04"]  # building
    mag_04 = all_cases["mag_04"]  # entrance
    ikj_05 = all_cases["ikj_05"]  # bus_stop

    def _score(case: EvalCase, cand: EvalCandidate):
        return score_case_result(
            case,
            EndpointCallResult(
                provider=cand.provider,
                endpoint=cand.endpoint,
                status="ok",
                http_status=200,
                latency_ms=80,
                request_count=1,
                candidates=[cand],
            ),
        )

    # exact_house rejects bus_stop claiming exact
    r_house_bus = _score(
        mag_01,
        EvalCandidate(
            name="16 Senator Akin Olasunkanmi Street Bus Stop",
            formatted_address="16 Senator Akin Olasunkanmi Street, Magodo Phase 2, Lagos",
            latitude=6.6214,
            longitude=3.3812,
            provider="google",
            endpoint="places_autocomplete_and_details",
            precision="bus_stop",
            is_exact=True,
            housenumber="16",
            street="Senator Akin Olasunkanmi Street",
            locality="Magodo Phase 2",
            region="Lagos",
            country="Nigeria",
        ),
    )
    assert r_house_bus.top_is_exact is False
    assert r_house_bus.exact_house_street_match is False
    assert r_house_bus.false_exact_violation is True

    # building rejects bus_stop claiming exact
    r_bldg_bus = _score(
        ikj_04,
        EvalCandidate(
            name="Ikeja City Mall Bus Stop",
            formatted_address="Ikeja City Mall, Alausa, Ikeja, Lagos",
            latitude=6.6143,
            longitude=3.3581,
            provider="google",
            endpoint="places_autocomplete_and_details",
            precision="bus_stop",
            is_exact=True,
            locality="Alausa, Ikeja",
            region="Lagos",
            country="Nigeria",
        ),
    )
    assert r_bldg_bus.top_is_exact is False
    assert r_bldg_bus.building_match is False
    assert r_bldg_bus.false_exact_violation is True

    # entrance rejects building, bus_stop, and unverified entrance claiming exact
    for prec, verified in (("building", False), ("bus_stop", False), ("entrance", False)):
        r_ent_bad = _score(
            mag_04,
            EvalCandidate(
                name="Magodo GRA Phase 2 Gate",
                formatted_address="Magodo Phase 2, Kosofe, Lagos",
                latitude=6.6185,
                longitude=3.3775,
                provider="google",
                endpoint="places_autocomplete_and_details",
                precision=prec,
                is_exact=True,
                provider_verified_entrance=verified,
                locality="Magodo Phase 2",
                region="Lagos",
                country="Nigeria",
            ),
        )
        assert r_ent_bad.top_is_exact is False
        assert r_ent_bad.entrance_gate_match is False
        assert r_ent_bad.false_exact_violation is True

    # entrance accepts provider-verified entrance
    r_ent_ok = _score(
        mag_04,
        EvalCandidate(
            name="Magodo GRA Phase 2 Gate",
            formatted_address="Magodo Phase 2, Kosofe, Lagos",
            latitude=6.6185,
            longitude=3.3775,
            provider="google",
            endpoint="geocoding_v4_destinations",
            precision="entrance",
            is_exact=True,
            provider_verified_entrance=True,
            entrance_count=1,
            locality="Magodo Phase 2",
            region="Lagos",
            country="Nigeria",
        ),
    )
    assert r_ent_ok.top_is_exact is True
    assert r_ent_ok.entrance_gate_match is True
    assert r_ent_ok.false_exact_violation is False

    # bus_stop rejects building claiming exact, accepts bus_stop
    r_stop_bldg = _score(
        ikj_05,
        EvalCandidate(
            name="Ikeja Bus Terminal",
            formatted_address="Ikeja Bus Terminal, Ikeja, Lagos",
            latitude=6.6018,
            longitude=3.3515,
            provider="google",
            endpoint="places_autocomplete_and_details",
            precision="building",
            is_exact=True,
            locality="Ikeja",
            region="Lagos",
            country="Nigeria",
        ),
    )
    assert r_stop_bldg.top_is_exact is False
    assert r_stop_bldg.false_exact_violation is True

    r_stop_ok = _score(
        ikj_05,
        EvalCandidate(
            name="Ikeja Bus Terminal",
            formatted_address="Ikeja Bus Terminal, Ikeja, Lagos",
            latitude=6.6018,
            longitude=3.3515,
            provider="google",
            endpoint="places_autocomplete_and_details",
            precision="bus_stop",
            is_exact=True,
            locality="Ikeja",
            region="Lagos",
            country="Nigeria",
        ),
    )
    assert r_stop_ok.top_is_exact is True
    assert r_stop_ok.false_exact_violation is False


def test_suggestion_only_candidates_cannot_be_exact_or_verified_entrance():
    """
    Autocomplete suggestion-only predictions can NEVER count as an exact resolved
    destination or a provider-verified entrance, even if coordinates or flags are forged.
    """
    all_cases = {c.case_id: c for c in load_lagos_40_dataset()}
    mag_01 = all_cases["mag_01"]
    mag_04 = all_cases["mag_04"]

    # 1. Suggestion-only claiming is_exact=True -> blocked and flagged as false-exact violation
    row_forged_exact = score_case_result(
        mag_01,
        EndpointCallResult(
            provider="google",
            endpoint="places_autocomplete_new",
            status="ok",
            http_status=200,
            latency_ms=75,
            request_count=1,
            candidates=[
                EvalCandidate(
                    name="16 Senator Akin Olasunkanmi Street",
                    formatted_address="16 Senator Akin Olasunkanmi Street, Magodo Phase 2, Lagos",
                    latitude=None,
                    longitude=None,
                    provider="google",
                    endpoint="places_autocomplete_new",
                    precision="building",
                    is_exact=True,
                    housenumber="16",
                    street="Senator Akin Olasunkanmi Street",
                    locality="Magodo Phase 2",
                    region="Lagos",
                    country="Nigeria",
                    is_autocomplete_suggestion_only=True,
                )
            ],
        ),
    )
    assert row_forged_exact.geographically_relevant is True
    assert row_forged_exact.exact_house_street_match is False
    assert row_forged_exact.top_is_exact is False
    assert row_forged_exact.false_exact_violation is True

    # 2. Honest suggestion-only (is_exact=False) -> not exact, no violation
    row_honest_sug = score_case_result(
        mag_01,
        EndpointCallResult(
            provider="mapbox",
            endpoint="searchbox_suggest",
            status="ok",
            http_status=200,
            latency_ms=70,
            request_count=1,
            candidates=[
                EvalCandidate(
                    name="16 Senator Akin Olasunkanmi Street",
                    formatted_address="16 Senator Akin Olasunkanmi Street, Magodo Phase 2, Lagos",
                    latitude=None,
                    longitude=None,
                    provider="mapbox",
                    endpoint="searchbox_suggest",
                    precision="building",
                    is_exact=False,
                    housenumber="16",
                    street="Senator Akin Olasunkanmi Street",
                    locality="Magodo Phase 2",
                    region="Lagos",
                    country="Nigeria",
                    is_autocomplete_suggestion_only=True,
                )
            ],
        ),
    )
    assert row_honest_sug.exact_house_street_match is False
    assert row_honest_sug.top_is_exact is False
    assert row_honest_sug.false_exact_violation is False

    # 3. Suggestion-only cannot forge a verified entrance even on an entrance case
    row_sug_ent = score_case_result(
        mag_04,
        EndpointCallResult(
            provider="google",
            endpoint="places_autocomplete_new",
            status="ok",
            http_status=200,
            latency_ms=60,
            request_count=1,
            candidates=[
                EvalCandidate(
                    name="Magodo GRA Phase 2 Main Gate",
                    formatted_address="Magodo Phase 2, Kosofe, Lagos",
                    latitude=None,
                    longitude=None,
                    provider="google",
                    endpoint="places_autocomplete_new",
                    precision="entrance",
                    is_exact=True,
                    provider_verified_entrance=True,
                    entrance_count=1,
                    locality="Magodo Phase 2",
                    region="Lagos",
                    country="Nigeria",
                    is_autocomplete_suggestion_only=True,
                )
            ],
        ),
    )
    assert row_sug_ent.entrance_gate_match is False
    assert row_sug_ent.top_provider_verified_entrance is False
    assert row_sug_ent.top_entrance_count == 0
    assert row_sug_ent.top_is_exact is False
    assert row_sug_ent.false_exact_violation is True


def test_false_exact_violation_accounting_for_selected_secondary_candidate():
    """
    False-exact violation accounting:
    - When `all_cands[0]` is geographically irrelevant (`is_exact=False`) and the selected
      relevant candidate (`all_cands[1]`) makes a false-exact claim, `false_exact_violation`
      MUST be True and reflected in `ProviderEndpointSummary.false_exact_violations`.
    - When BOTH `all_cands[0]` and `all_cands[1]` make false-exact claims, the case is
      counted ONCE (never double-counted).
    - When neither claims `is_exact=True` (merely imprecise), `false_exact_violation` stays False.
    """
    all_cases = {c.case_id: c for c in load_lagos_40_dataset()}
    mag_01 = all_cases["mag_01"]
    mag_02 = all_cases["mag_02"]

    irrelevant_not_exact = EvalCandidate(
        name="16 Senator Way, Abuja",
        formatted_address="16 Senator Way, Abuja, FCT, Nigeria",
        latitude=9.0579,
        longitude=7.4951,
        provider="google",
        endpoint="places_autocomplete_and_details",
        precision="street",
        is_exact=False,
        region="Abuja",
        country="Nigeria",
    )
    irrelevant_exact = EvalCandidate(
        name="16 Senator Way, Abuja",
        formatted_address="16 Senator Way, Abuja, FCT, Nigeria",
        latitude=9.0579,
        longitude=7.4951,
        provider="google",
        endpoint="places_autocomplete_and_details",
        precision="building",
        is_exact=True,
        housenumber="16",
        street="Senator Way",
        region="Abuja",
        country="Nigeria",
    )
    relevant_wrong_street_exact = EvalCandidate(
        name="16 Emmanuel Keshi Street",
        formatted_address="16 Emmanuel Keshi Street, Magodo Phase 2, Lagos",
        latitude=6.6221,
        longitude=3.3820,
        provider="google",
        endpoint="places_autocomplete_and_details",
        precision="building",
        is_exact=True,
        housenumber="16",
        street="Emmanuel Keshi Street",
        locality="Magodo Phase 2",
        region="Lagos",
        country="Nigeria",
    )
    relevant_imprecise_street = EvalCandidate(
        name="Emmanuel Keshi Street",
        formatted_address="Emmanuel Keshi Street, Magodo Phase 2, Lagos",
        latitude=6.6221,
        longitude=3.3820,
        provider="google",
        endpoint="places_autocomplete_and_details",
        precision="street",
        is_exact=False,
        street="Emmanuel Keshi Street",
        locality="Magodo Phase 2",
        region="Lagos",
        country="Nigeria",
    )
    relevant_valid_exact = EvalCandidate(
        name="16 Senator Akin Olasunkanmi Street",
        formatted_address="16 Senator Akin Olasunkanmi Street, Magodo Phase 2, Lagos",
        latitude=6.6214,
        longitude=3.3812,
        provider="google",
        endpoint="places_autocomplete_and_details",
        precision="building",
        is_exact=True,
        housenumber="16",
        street="Senator Akin Olasunkanmi Street",
        locality="Magodo Phase 2",
        region="Lagos",
        country="Nigeria",
    )

    # 1. Selected secondary candidate (`all_cands[1]`) makes false-exact claim while `all_cands[0]` did not
    row_secondary_only = score_case_result(
        mag_02,
        EndpointCallResult(
            provider="google",
            endpoint="places_autocomplete_and_details",
            status="ok",
            http_status=200,
            latency_ms=110,
            request_count=2,
            candidates=[irrelevant_not_exact, relevant_wrong_street_exact],
        ),
    )
    assert row_secondary_only.geographically_relevant is True
    assert row_secondary_only.excluded_irrelevant_candidates == 1
    assert row_secondary_only.top_is_exact is False
    assert row_secondary_only.false_exact_violation is True
    sum_secondary = summarize_endpoint_rows(
        "google", "places_autocomplete_and_details", [mag_02], [row_secondary_only]
    )
    assert sum_secondary.false_exact_violations == 1

    # 2. Both `all_cands[0]` and `all_cands[1]` make false-exact claims -> counted ONCE (no double-counting)
    row_both_bad = score_case_result(
        mag_02,
        EndpointCallResult(
            provider="google",
            endpoint="places_autocomplete_and_details",
            status="ok",
            http_status=200,
            latency_ms=110,
            request_count=2,
            candidates=[irrelevant_exact, relevant_wrong_street_exact],
        ),
    )
    assert row_both_bad.top_is_exact is False
    assert row_both_bad.false_exact_violation is True
    sum_both = summarize_endpoint_rows(
        "google", "places_autocomplete_and_details", [mag_02], [row_both_bad]
    )
    assert sum_both.false_exact_violations == 1

    # 3. Neither claims exactness (merely imprecise) -> false_exact_violation stays False
    row_imprecise = score_case_result(
        mag_02,
        EndpointCallResult(
            provider="google",
            endpoint="places_autocomplete_and_details",
            status="ok",
            http_status=200,
            latency_ms=110,
            request_count=2,
            candidates=[irrelevant_not_exact, relevant_imprecise_street],
        ),
    )
    assert row_imprecise.top_is_exact is False
    assert row_imprecise.false_exact_violation is False
    sum_imprecise = summarize_endpoint_rows(
        "google", "places_autocomplete_and_details", [mag_02], [row_imprecise]
    )
    assert sum_imprecise.false_exact_violations == 0

    # 4. Raw #1 outside Lagos claimed exact, while selected #2 is a valid exact match
    row_raw_bad_selected_ok = score_case_result(
        mag_01,
        EndpointCallResult(
            provider="google",
            endpoint="places_autocomplete_and_details",
            status="ok",
            http_status=200,
            latency_ms=110,
            request_count=2,
            candidates=[irrelevant_exact, relevant_valid_exact],
        ),
    )
    assert row_raw_bad_selected_ok.exact_house_street_match is True
    assert row_raw_bad_selected_ok.top_is_exact is True
    assert row_raw_bad_selected_ok.false_exact_violation is True


def test_landmark_identity_rejects_unrelated_buildings_and_generic_neighbourhoods():
    """
    Landmark & campus identity hardening:
    - `ikj_04` (Ikeja City Mall) rejects unrelated nearby buildings sharing locality/generic
      tokens such as "City Plaza, Ikeja" or "Alausa Mall, Ikeja", while preserving
      legitimate "Ikeja City Mall" matching.
    - `yab_03` (University of Lagos, Akoka) rejects generic "Yaba" or "Akoka" neighbourhood
      results while preserving legitimate "University of Lagos, Akoka" matching.
    - Word-boundary matching prevents uncorrected typos like "Adeola Odekun" from matching "odeku".
    """
    all_cases = {c.case_id: c for c in load_lagos_40_dataset()}
    ikj_04 = all_cases["ikj_04"]
    yab_03 = all_cases["yab_03"]
    vi_03 = all_cases["vi_03"]

    def _call(cand: EvalCandidate) -> EndpointCallResult:
        return EndpointCallResult(
            provider=cand.provider,
            endpoint=cand.endpoint,
            status="ok",
            http_status=200,
            latency_ms=90,
            request_count=1,
            candidates=[cand],
        )

    # 1. "City Plaza, Ikeja" shares "ikeja" + "city" (2/3 tokens) but misses "mall" -> REJECTED
    row_city_plaza_exact = score_case_result(
        ikj_04,
        _call(
            EvalCandidate(
                name="City Plaza",
                formatted_address="City Plaza, Alausa, Ikeja, Lagos, Nigeria",
                latitude=6.6140,
                longitude=3.3570,
                provider="google",
                endpoint="places_autocomplete_and_details",
                precision="building",
                is_exact=True,
                locality="Alausa, Ikeja",
                region="Lagos",
                country="Nigeria",
            )
        ),
    )
    assert row_city_plaza_exact.geographically_relevant is True
    assert row_city_plaza_exact.building_match is False
    assert row_city_plaza_exact.top_is_exact is False
    assert row_city_plaza_exact.false_exact_violation is True

    # Imprecise "City Plaza, Ikeja" (is_exact=False) -> rejected without false_exact_violation
    row_city_plaza_imprecise = score_case_result(
        ikj_04,
        _call(
            EvalCandidate(
                name="City Plaza",
                formatted_address="City Plaza, Alausa, Ikeja, Lagos, Nigeria",
                latitude=6.6140,
                longitude=3.3570,
                provider="mapbox",
                endpoint="searchbox_forward",
                precision="building",
                is_exact=False,
                locality="Alausa, Ikeja",
                region="Lagos",
                country="Nigeria",
            )
        ),
    )
    assert row_city_plaza_imprecise.building_match is False
    assert row_city_plaza_imprecise.top_is_exact is False
    assert row_city_plaza_imprecise.false_exact_violation is False

    # Legitimate "Ikeja City Mall" still passes cleanly
    row_icm = score_case_result(
        ikj_04,
        _call(
            EvalCandidate(
                name="Ikeja City Mall",
                formatted_address="Obafemi Awolowo Way, Alausa, Ikeja, Lagos, Nigeria",
                latitude=6.6143,
                longitude=3.3581,
                provider="google",
                endpoint="places_autocomplete_and_details",
                precision="building",
                is_exact=True,
                locality="Alausa, Ikeja",
                region="Lagos",
                country="Nigeria",
            )
        ),
    )
    assert row_icm.building_match is True
    assert row_icm.top_is_exact is True
    assert row_icm.false_exact_violation is False

    # 2. University of Lagos (`yab_03`): generic "Yaba" or "Akoka" must NOT get neighbourhood_match
    for generic_name, generic_addr in (
        ("Yaba", "Yaba, Lagos, Nigeria"),
        ("Akoka", "Akoka, Yaba, Lagos, Nigeria"),
    ):
        row_generic = score_case_result(
            yab_03,
            _call(
                EvalCandidate(
                    name=generic_name,
                    formatted_address=generic_addr,
                    latitude=6.5150,
                    longitude=3.3850,
                    provider="mapbox",
                    endpoint="temporary_geocoding_v6",
                    precision="neighbourhood",
                    is_exact=False,
                    locality=generic_name,
                    region="Lagos",
                    country="Nigeria",
                )
            ),
        )
        assert row_generic.geographically_relevant is True
        assert row_generic.neighbourhood_match is False
        assert row_generic.top_is_exact is False
        assert row_generic.false_exact_violation is False

    # Legitimate "University of Lagos, Akoka" passes neighbourhood_match cleanly
    row_unilag = score_case_result(
        yab_03,
        _call(
            EvalCandidate(
                name="University of Lagos",
                formatted_address="University of Lagos, Akoka, Yaba, Lagos, Nigeria",
                latitude=6.5158,
                longitude=3.3898,
                provider="google",
                endpoint="places_autocomplete_and_details",
                precision="neighbourhood",
                is_exact=False,
                locality="Akoka, Yaba",
                region="Lagos",
                country="Nigeria",
            )
        ),
    )
    assert row_unilag.neighbourhood_match is True
    assert row_unilag.top_is_exact is False
    assert row_unilag.false_exact_violation is False

    # 3. Uncorrected typo "Adeola Odekun" does NOT score as spelling recovery for "Adeola Odeku"
    row_uncorrected = score_case_result(
        vi_03,
        _call(
            EvalCandidate(
                name="Adeola Odekun Street",
                formatted_address="Adeola Odekun Street, Victoria Island, Lagos",
                latitude=6.4281,
                longitude=3.4219,
                provider="mapbox",
                endpoint="searchbox_forward",
                precision="street",
                is_exact=False,
                street="Adeola Odekun Street",
                locality="Victoria Island",
                region="Lagos",
                country="Nigeria",
            )
        ),
    )
    assert row_uncorrected.street_match is False
    assert row_uncorrected.spelling_recovered is False

    row_corrected = score_case_result(
        vi_03,
        _call(
            EvalCandidate(
                name="Adeola Odeku Street",
                formatted_address="Adeola Odeku Street, Victoria Island, Lagos",
                latitude=6.4281,
                longitude=3.4219,
                provider="mapbox",
                endpoint="searchbox_forward",
                precision="street",
                is_exact=False,
                street="Adeola Odeku Street",
                locality="Victoria Island",
                region="Lagos",
                country="Nigeria",
            )
        ),
    )
    assert row_corrected.street_match is True
    assert row_corrected.spelling_recovered is True


def test_empty_expected_street_tokens_cannot_produce_unsupported_building_or_exact_matches():
    """
    Cases with empty `expected_street_tokens` on `building` or `exact_house` tiers must
    NEVER silently fall back to broad locality matching to produce unsupported
    `building_match=True` or `top_is_exact=True`.
    """
    ikeja_bbox = LocalityBoundingBox(
        zone_name="Ikeja / GRA",
        lat_min=6.565,
        lat_max=6.640,
        lng_min=3.320,
        lng_max=3.385,
    )
    empty_building_case = EvalCase(
        case_id="synthetic_bldg_empty",
        query="Unnamed Building, Ikeja",
        reference=ExpectedLocationReference(
            case_id="synthetic_bldg_empty",
            zone="ikeja_gra",
            category_group="landmark",
            expected_locality="Ikeja, Lagos",
            expected_locality_tokens=("ikeja", "alausa"),
            expected_street_tokens=(),
            expected_housenumber=None,
            expected_precision_tier="building",
            expect_unresolved=False,
            locality_bbox=ikeja_bbox,
        ),
    )
    empty_house_case = EvalCase(
        case_id="synthetic_house_empty",
        query="16 Unnamed Street, Ikeja",
        reference=ExpectedLocationReference(
            case_id="synthetic_house_empty",
            zone="ikeja_gra",
            category_group="residential_house",
            expected_locality="Ikeja, Lagos",
            expected_locality_tokens=("ikeja", "alausa"),
            expected_street_tokens=(),
            expected_housenumber="16",
            expected_precision_tier="exact_house",
            expect_unresolved=False,
            locality_bbox=ikeja_bbox,
        ),
    )

    cand_bldg_exact = EvalCandidate(
        name="Random Office Tower",
        formatted_address="Random Office Tower, Ikeja, Lagos, Nigeria",
        latitude=6.6050,
        longitude=3.3550,
        provider="google",
        endpoint="places_autocomplete_and_details",
        precision="building",
        is_exact=True,
        locality="Ikeja",
        region="Lagos",
        country="Nigeria",
    )
    cand_bldg_imprecise = EvalCandidate(
        name="Random Office Tower",
        formatted_address="Random Office Tower, Ikeja, Lagos, Nigeria",
        latitude=6.6050,
        longitude=3.3550,
        provider="mapbox",
        endpoint="searchbox_forward",
        precision="building",
        is_exact=False,
        locality="Ikeja",
        region="Lagos",
        country="Nigeria",
    )
    cand_house_exact = EvalCandidate(
        name="16 Random Lane",
        formatted_address="16 Random Lane, Ikeja, Lagos, Nigeria",
        latitude=6.6050,
        longitude=3.3550,
        provider="google",
        endpoint="places_autocomplete_and_details",
        precision="building",
        is_exact=True,
        housenumber="16",
        street="Random Lane",
        locality="Ikeja",
        region="Lagos",
        country="Nigeria",
    )

    row_bldg_exact = score_case_result(
        empty_building_case,
        EndpointCallResult(
            provider="google",
            endpoint="places_autocomplete_and_details",
            status="ok",
            http_status=200,
            latency_ms=80,
            request_count=2,
            candidates=[cand_bldg_exact],
        ),
    )
    assert row_bldg_exact.geographically_relevant is True
    assert row_bldg_exact.building_match is False
    assert row_bldg_exact.top_is_exact is False
    assert row_bldg_exact.false_exact_violation is True

    row_bldg_imprecise = score_case_result(
        empty_building_case,
        EndpointCallResult(
            provider="mapbox",
            endpoint="searchbox_forward",
            status="ok",
            http_status=200,
            latency_ms=80,
            request_count=1,
            candidates=[cand_bldg_imprecise],
        ),
    )
    assert row_bldg_imprecise.building_match is False
    assert row_bldg_imprecise.top_is_exact is False
    assert row_bldg_imprecise.false_exact_violation is False

    row_house_exact = score_case_result(
        empty_house_case,
        EndpointCallResult(
            provider="google",
            endpoint="places_autocomplete_and_details",
            status="ok",
            http_status=200,
            latency_ms=80,
            request_count=2,
            candidates=[cand_house_exact],
        ),
    )
    assert row_house_exact.exact_house_street_match is False
    assert row_house_exact.building_match is False
    assert row_house_exact.top_is_exact is False
    assert row_house_exact.false_exact_violation is True

    summary = summarize_endpoint_rows(
        "google",
        "places_autocomplete_and_details",
        [empty_building_case, empty_house_case],
        [row_bldg_exact, row_house_exact],
    )
    assert summary.building_eligible == 0
    assert summary.building_matches == 0
    assert summary.exact_house_street_eligible == 0
    assert summary.exact_house_street_matches == 0


def test_cross_provider_consistency_and_verified_entrance_evidence_across_adapters():
    """
    Cross-provider consistency test (100% offline mocked adapters):
    1. Name-only gate POIs (matching a gate regex WITHOUT structured entrance evidence)
       NEVER set `provider_verified_entrance=True` or score `entrance_gate_match=True`
       across Google Places, Google Geocoding v4, Mapbox Search Box, and Rydr Baseline (Pelias / map_pin).
    2. Structured entrance evidence (`destinations.entrances` on Google v4, `routable_points`
       entrance/gate on Mapbox, OSM entrance on Rydr Baseline) consistently passes `entrance_gate_match=True`.
    3. Equivalent `neighbourhood` (`mag_06`) and `street` (`mag_03`) responses pass through
       the same central evaluator rules across Google, Mapbox, and Rydr Baseline.
    """
    from app.schemas.search import AddressComponents, SearchResult
    from app.services.search.geocoding import GeocodingOutcome

    all_cases = {c.case_id: c for c in load_lagos_40_dataset()}
    yab_02 = all_cases["yab_02"]  # UNILAG Main Gate, Akoka (entrance)
    mag_06 = all_cases["mag_06"]  # Shangisha, Magodo, Lagos (neighbourhood)

    def google_handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        body = json.loads(request.content.decode("utf-8")) if request.content else {}
        if url.startswith(PLACES_AUTOCOMPLETE_URL):
            q = body.get("input", "")
            if "UNILAG" in q:
                return httpx.Response(
                    200,
                    json={
                        "suggestions": [
                            {
                                "placePrediction": {
                                    "placeId": "ChIJUnilagNameOnly",
                                    "text": {"text": "UNILAG Main Gate, Akoka, Yaba, Lagos, Nigeria"},
                                    "structuredFormat": {"mainText": {"text": "UNILAG Main Gate"}},
                                    "types": ["point_of_interest", "establishment"],
                                }
                            }
                        ]
                    },
                )
            return httpx.Response(
                200,
                json={
                    "suggestions": [
                        {
                            "placePrediction": {
                                "placeId": "ChIJShangishaPoi",
                                "text": {"text": "Shangisha, Magodo, Lagos, Nigeria"},
                                "structuredFormat": {"mainText": {"text": "Shangisha"}},
                                "types": ["bus_station", "transit_station"],
                            }
                        }
                    ]
                },
            )
        if "places.googleapis.com/v1/places/ChIJUnilagNameOnly" in url:
            return httpx.Response(
                200,
                json={
                    "id": "ChIJUnilagNameOnly",
                    "formattedAddress": "University Rd, Akoka, Yaba, Lagos, Nigeria",
                    "location": {"latitude": 6.5162, "longitude": 3.3886},
                    "types": ["point_of_interest", "establishment"],
                    "addressComponents": [
                        {"longText": "Akoka", "types": ["neighborhood"]},
                        {"longText": "Lagos", "types": ["administrative_area_level_1"]},
                        {"longText": "Nigeria", "types": ["country"]},
                    ],
                },
            )
        if "places.googleapis.com/v1/places/ChIJShangishaPoi" in url:
            return httpx.Response(
                200,
                json={
                    "id": "ChIJShangishaPoi",
                    "formattedAddress": "Shangisha, Magodo, Lagos, Nigeria",
                    "location": {"latitude": 6.6190, "longitude": 3.3790},
                    "types": ["bus_station", "transit_station"],
                    "addressComponents": [
                        {"longText": "Shangisha", "types": ["neighborhood"]},
                        {"longText": "Lagos", "types": ["administrative_area_level_1"]},
                        {"longText": "Nigeria", "types": ["country"]},
                    ],
                },
            )
        if url.startswith(GEOCODING_V4_DESTINATIONS_URL):
            q = body.get("addressQuery", {}).get("addressQuery", "")
            if "UNILAG" in q and "verified" not in q:
                # Name matches gate regex + navigationPoints present, but NO entrances!
                return httpx.Response(
                    200,
                    json={
                        "destinations": [
                            {
                                "primary": {
                                    "placeId": "v4_unilag_no_ent",
                                    "displayName": {"text": "UNILAG Main Gate"},
                                    "formattedAddress": "UNILAG Main Gate, Akoka, Lagos, Nigeria",
                                    "location": {"latitude": 6.5162, "longitude": 3.3886},
                                    "types": ["point_of_interest"],
                                    "structureType": "POINT",
                                },
                                "entrances": [],
                                "navigationPoints": [
                                    {"location": {"latitude": 6.5160, "longitude": 3.3885}}
                                ],
                            }
                        ]
                    },
                )
            return httpx.Response(
                200,
                json={
                    "destinations": [
                        {
                            "primary": {
                                "placeId": "v4_unilag_with_ent",
                                "displayName": {"text": "UNILAG Main Gate"},
                                "formattedAddress": "UNILAG Main Gate, Akoka, Lagos, Nigeria",
                                "location": {"latitude": 6.5162, "longitude": 3.3886},
                                "types": ["point_of_interest"],
                                "structureType": "POINT",
                            },
                            "entrances": [
                                {"location": {"latitude": 6.5161, "longitude": 3.3884}}
                            ],
                            "navigationPoints": [
                                {"location": {"latitude": 6.5160, "longitude": 3.3885}}
                            ],
                        }
                    ]
                },
            )
        return httpx.Response(404)

    def mapbox_handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        q = httpx.URL(url).params.get("q", "")
        if url.startswith(MAPBOX_SUGGEST_URL):
            mid = "mbx_gate_verified" if "verified" in q else "mbx_gate_name_only"
            return httpx.Response(
                200,
                json={
                    "suggestions": [
                        {
                            "mapbox_id": mid,
                            "name": "UNILAG Main Gate",
                            "full_address": "UNILAG Main Gate, Akoka, Yaba, Lagos, Nigeria",
                            "feature_type": "poi",
                            "context": {
                                "neighborhood": {"name": "Akoka"},
                                "region": {"name": "Lagos"},
                                "country": {"name": "Nigeria"},
                            },
                        }
                    ]
                },
            )
        if "retrieve/mbx_gate_name_only" in url:
            # Default routable point only (NOT entrance/gate) -> must NOT be provider_verified_entrance
            return httpx.Response(
                200,
                json={
                    "features": [
                        {
                            "geometry": {"coordinates": [3.3886, 6.5162]},
                            "properties": {
                                "mapbox_id": "mbx_gate_name_only",
                                "name": "UNILAG Main Gate",
                                "full_address": "UNILAG Main Gate, Akoka, Yaba, Lagos, Nigeria",
                                "feature_type": "poi",
                                "coordinates": {
                                    "latitude": 6.5162,
                                    "longitude": 3.3886,
                                    "accuracy": "rooftop",
                                    "routable_points": [
                                        {"name": "default", "latitude": 6.5160, "longitude": 3.3885}
                                    ],
                                },
                                "context": {
                                    "neighborhood": {"name": "Akoka"},
                                    "region": {"name": "Lagos"},
                                    "country": {"name": "Nigeria"},
                                },
                            },
                        }
                    ]
                },
            )
        if "retrieve/mbx_gate_verified" in url:
            return httpx.Response(
                200,
                json={
                    "features": [
                        {
                            "geometry": {"coordinates": [3.3886, 6.5162]},
                            "properties": {
                                "mapbox_id": "mbx_gate_verified",
                                "name": "UNILAG Main Gate",
                                "full_address": "UNILAG Main Gate, Akoka, Yaba, Lagos, Nigeria",
                                "feature_type": "poi",
                                "coordinates": {
                                    "latitude": 6.5162,
                                    "longitude": 3.3886,
                                    "accuracy": "rooftop",
                                    "routable_points": [
                                        {"name": "entrance", "latitude": 6.5161, "longitude": 3.3884}
                                    ],
                                },
                                "context": {
                                    "neighborhood": {"name": "Akoka"},
                                    "region": {"name": "Lagos"},
                                    "country": {"name": "Nigeria"},
                                },
                            },
                        }
                    ]
                },
            )
        if url.startswith(MAPBOX_SEARCHBOX_FORWARD_URL):
            # Bus stop POI on a neighbourhood case (mag_06) -> central evaluator blocks exactness
            return httpx.Response(
                200,
                json={
                    "features": [
                        {
                            "geometry": {"coordinates": [3.3790, 6.6190]},
                            "properties": {
                                "mapbox_id": "mbx_shangisha_stop",
                                "name": "Shangisha",
                                "full_address": "Shangisha, Magodo, Lagos, Nigeria",
                                "feature_type": "poi",
                                "poi_category_ids": ["bus_stop"],
                                "coordinates": {
                                    "latitude": 6.6190,
                                    "longitude": 3.3790,
                                    "accuracy": "rooftop",
                                },
                                "context": {
                                    "neighborhood": {"name": "Shangisha"},
                                    "region": {"name": "Lagos"},
                                    "country": {"name": "Nigeria"},
                                },
                            },
                        }
                    ]
                },
            )
        return httpx.Response(404)

    class _StubRydrProvider:
        def __init__(self, result: SearchResult, provider_name: str):
            self._result = result
            self._provider_name = provider_name

        def resolve_address(self, query: str, *, lat=None, lng=None, limit=5):
            return GeocodingOutcome(
                results=[self._result], provider=self._provider_name, status="ok"
            )

    g_adapter = GoogleEvaluationAdapter(
        api_key="test-google-key",
        budget=ProviderBudgetGuard("google", max_requests=20, min_interval_seconds=0.0),
        client=httpx.Client(transport=httpx.MockTransport(google_handler)),
    )
    m_adapter = MapboxEvaluationAdapter(
        access_token="pk.test_mapbox_token",
        budget=ProviderBudgetGuard("mapbox", max_requests=20, min_interval_seconds=0.0),
        client=httpx.Client(transport=httpx.MockTransport(mapbox_handler)),
    )

    # A. Name-only gate POIs NEVER produce provider_verified_entrance=True across all providers
    g_places_res = g_adapter.places_autocomplete_and_details(yab_02.query)
    assert g_places_res.candidates[0].provider_verified_entrance is False
    g_places_row = score_case_result(yab_02, g_places_res)
    assert g_places_row.top_provider_verified_entrance is False
    assert g_places_row.entrance_gate_match is False
    assert g_places_row.top_is_exact is False
    assert g_places_row.false_exact_violation is False

    g_v4_no_ent_res = g_adapter.geocoding_v4_destinations(yab_02.query)
    assert g_v4_no_ent_res.candidates[0].provider_verified_entrance is False
    g_v4_no_ent_row = score_case_result(yab_02, g_v4_no_ent_res)
    assert g_v4_no_ent_row.top_provider_verified_entrance is False
    assert g_v4_no_ent_row.top_entrance_count == 0
    assert g_v4_no_ent_row.top_navigation_point_count == 1
    assert g_v4_no_ent_row.entrance_gate_match is False
    assert g_v4_no_ent_row.top_is_exact is False
    assert g_v4_no_ent_row.false_exact_violation is False

    m_no_ent_res = m_adapter.searchbox_suggest_and_retrieve(yab_02.query)
    assert m_no_ent_res.candidates[0].provider_verified_entrance is False
    m_no_ent_row = score_case_result(yab_02, m_no_ent_res)
    assert m_no_ent_row.top_provider_verified_entrance is False
    assert m_no_ent_row.top_entrance_count == 0
    assert m_no_ent_row.top_navigation_point_count == 1
    assert m_no_ent_row.entrance_gate_match is False
    assert m_no_ent_row.top_is_exact is False
    assert m_no_ent_row.false_exact_violation is False

    pelias_gate = SearchResult(
        id="pelias-gate-1",
        name="UNILAG Main Gate",
        type="Mapped entrance / gate",
        subtitle="Akoka, Yaba, Lagos",
        latitude=6.5162,
        longitude=3.3886,
        category="entrance",
        precision="entrance",
        is_exact=False,
        provider="openrouteservice_pelias",
        address_components=AddressComponents(neighbourhood="Akoka", state="Lagos", country="Nigeria"),
    )
    rydr_pelias = RydrBaselineEvaluationAdapter(
        provider=_StubRydrProvider(pelias_gate, "openrouteservice_pelias"),
        budget=ProviderBudgetGuard("rydr_baseline", max_requests=10, min_interval_seconds=0.0),
    )
    r_pelias_res = rydr_pelias.resolve(yab_02.query)
    assert r_pelias_res.candidates[0].provider_verified_entrance is False
    r_pelias_row = score_case_result(yab_02, r_pelias_res)
    assert r_pelias_row.top_provider_verified_entrance is False
    assert r_pelias_row.entrance_gate_match is False
    assert r_pelias_row.top_is_exact is False

    # B. Structured provider-verified entrance consistently passes across Google v4, Mapbox, and OSM Baseline
    g_v4_ent_row = score_case_result(yab_02, g_adapter.geocoding_v4_destinations("UNILAG Main Gate verified"))
    m_ent_row = score_case_result(yab_02, m_adapter.searchbox_suggest_and_retrieve("UNILAG Main Gate verified"))
    osm_gate = SearchResult(
        id="osm-gate-1",
        name="UNILAG Main Gate",
        type="Mapped entrance / gate",
        subtitle="Akoka, Yaba, Lagos",
        latitude=6.5162,
        longitude=3.3886,
        category="entrance",
        precision="entrance",
        is_exact=True,
        provider="photon_osm",
        address_components=AddressComponents(neighbourhood="Akoka", state="Lagos", country="Nigeria"),
    )
    rydr_osm_gate = RydrBaselineEvaluationAdapter(
        provider=_StubRydrProvider(osm_gate, "photon_osm"),
        budget=ProviderBudgetGuard("rydr_baseline", max_requests=10, min_interval_seconds=0.0),
    )
    r_osm_ent_row = score_case_result(yab_02, rydr_osm_gate.resolve(yab_02.query))

    for verified_row in (g_v4_ent_row, m_ent_row, r_osm_ent_row):
        assert verified_row.top_provider_verified_entrance is True
        assert verified_row.top_entrance_count == 1
        assert verified_row.entrance_gate_match is True
        assert verified_row.top_is_exact is True
        assert verified_row.false_exact_violation is False

    # C. Equivalent `neighbourhood` (`mag_06`) receiving a bus_stop claiming is_exact=True
    # is enforced identically across Google, Mapbox, and Rydr Baseline
    g_nbhd_bus = score_case_result(mag_06, g_adapter.places_autocomplete_and_details(mag_06.query))
    m_nbhd_bus = score_case_result(mag_06, m_adapter.searchbox_forward(mag_06.query))
    osm_bus = SearchResult(
        id="osm-shangisha-stop",
        name="Shangisha",
        type="Bus stop",
        subtitle="Magodo, Lagos",
        latitude=6.6190,
        longitude=3.3790,
        category="bus_stop",
        precision="bus_stop",
        is_exact=True,
        is_transit_stop=True,
        provider="photon_osm",
        address_components=AddressComponents(neighbourhood="Shangisha", state="Lagos", country="Nigeria"),
    )
    rydr_osm_bus = RydrBaselineEvaluationAdapter(
        provider=_StubRydrProvider(osm_bus, "photon_osm"),
        budget=ProviderBudgetGuard("rydr_baseline", max_requests=10, min_interval_seconds=0.0),
    )
    r_nbhd_bus = score_case_result(mag_06, rydr_osm_bus.resolve(mag_06.query))

    for row_bus in (g_nbhd_bus, m_nbhd_bus, r_nbhd_bus):
        assert row_bus.top_precision == "bus_stop"
        assert row_bus.neighbourhood_match is False
        assert row_bus.top_is_exact is False
        assert row_bus.false_exact_violation is True
