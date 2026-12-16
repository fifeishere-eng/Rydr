"""
P1 — Transport Coverage Expansion, Shuttle Mode, Honest Provenance & Interchange Tests.
"""
from datetime import datetime
import json
import pytest

from app.core import security as security_mod
from app.services.pipeline.adapters import (
    CommunityFeedAdapter,
    CuratedRecordsAdapter,
    OSMLagosTransitAdapter,
)
from app.services.pipeline.importer import TransitImporter
from app.services.pipeline.lagos_corridors import LAGOS_CURATED_BASELINE
from app.services.pipeline.road_geometry import MODE_TO_ORS_PROFILE
from app.services.graph.builder import TransitGraphBuilder
from app.services.routing.estimators import ETAEstimator, FareEstimator
from app.services.routing.graph_provider import get_graph_provider
from app.services.routing.interchanges import (
    compute_stop_connectivity,
    describe_interchange_hub,
    summarize_verification_statuses,
)


DAYTIME_WAT = "2026-12-07T10:00:00+01:00"


def _seed_and_activate(db_session, tmp_path, monkeypatch):
    monkeypatch.setattr(security_mod.settings, "GRAPH_ARTIFACT_DIR", str(tmp_path / "graphs"))
    importer = TransitImporter(db_session, CuratedRecordsAdapter())
    report = importer.import_data_with_report(
        json.dumps(LAGOS_CURATED_BASELINE),
        source_name="rydr_curated_lagos_p1",
    )
    assert report["success"] is True

    builder = TransitGraphBuilder(db_session)
    snapshot = builder.build_and_snapshot("rydr_curated_lagos_p1")
    snapshot.status = "Active"
    db_session.commit()

    provider = get_graph_provider()
    provider.load_snapshot(snapshot)
    return snapshot, provider


def test_p1_brt_intermediate_stops_and_single_wait_per_leg(
    client, db_session, tmp_path, monkeypatch
):
    """BRT-1, BRT-2, and BRT-3 include real intermediate stops and route cleanly between them."""
    _, provider = _seed_and_activate(db_session, tmp_path, monkeypatch)
    try:
        g = provider.get_graph()
        for stop_id in (
            "lag-majidun",
            "lag-owode-onirin",
            "lag-idiroko",
            "lag-anthony",
            "lag-palmgrove",
            "lag-onipanu",
            "lag-dopemu",
            "lag-cement",
            "lag-ikeja-along",
            "lag-bolade",
            "lag-idi-oro",
            "lag-ojuelegba",
        ):
            assert stop_id in g.nodes, f"Missing P1 BRT intermediate stop {stop_id}"

        # Dopemu -> Oshodi on BRT-2 passes Cement, Ikeja Along, Bolade in a single BRT leg
        resp_brt2 = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.6169,
                "origin_lng": 3.3129,
                "origin_bus_stop_id": "lag-dopemu",
                "destination_id": "lag-oshodi",
                "departure_time": DAYTIME_WAT,
            },
        )
        assert resp_brt2.status_code == 200
        j2 = resp_brt2.json()["data"]["journeys"][0]
        brt2_legs = [l for l in j2["legs"] if l["mode"] == "brt"]
        assert len(brt2_legs) == 1
        brt2_stop_ids = [s["id"] for s in brt2_legs[0]["stops"]]
        assert brt2_stop_ids == ["lag-dopemu", "lag-cement", "lag-ikeja-along", "lag-bolade", "lag-oshodi"]
        assert brt2_legs[0]["wait_time_minutes"] == 5  # freq=10 -> single boarding wait

        # Palmgrove -> Onipanu -> Fadeyi -> Jibowu -> Costain -> CMS on BRT-1
        resp_brt1 = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.5405,
                "origin_lng": 3.3642,
                "origin_bus_stop_id": "lag-palmgrove",
                "destination_id": "lag-cms",
                "departure_time": DAYTIME_WAT,
            },
        )
        assert resp_brt1.status_code == 200
        j1 = resp_brt1.json()["data"]["journeys"][0]
        assert any(
            l["mode"] == "brt" and any(s["id"] == "lag-onipanu" for s in l.get("stops", []))
            for l in j1["legs"]
        )
    finally:
        provider.clear()


@pytest.mark.parametrize(
    "label,orig_lat,orig_lng,orig_stop,dest_lat,dest_lng,dest_stop,expected_mode",
    [
        ("UNILAG Senate -> Tejuosho", 6.5193, 3.3988, None, 6.5099, 3.3687, None, "shuttle"),
        ("Ikeja City Mall -> Ikeja Terminal", 6.6144, 3.3578, None, 6.6018, 3.3515, "lag-ikeja", "keke"),
        ("Magodo Phase 2 -> CMS", 6.6172, 3.3847, None, 6.4531, 3.3889, "lag-cms", "danfo"),
        ("15 Bourdillon Ikoyi -> VI", 6.4475, 3.4365, None, 6.4281, 3.4219, "lag-vi", "keke"),
        ("Gbagada Phase 2 -> Oshodi", 6.5434, 3.3925, None, 6.5568, 3.3488, "lag-oshodi", "danfo"),
        ("Sangotedo -> Lekki Phase 1", 6.4674, 3.6390, None, 6.4474, 3.4723, "lag-lekki1", "danfo"),
        ("Festac 23 Rd -> Mile 2", 6.4693, 3.2749, None, 6.4638, 3.3156, "lag-mile2", "keke"),
        ("Bode Thomas -> Costain", 6.4901, 3.3549, None, 6.4820, 3.3677, "lag-costain", "danfo"),
    ],
)
def test_p1_residential_estate_and_campus_feeders_connect_cleanly(
    client,
    db_session,
    tmp_path,
    monkeypatch,
    label,
    orig_lat,
    orig_lng,
    orig_stop,
    dest_lat,
    dest_lng,
    dest_stop,
    expected_mode,
):
    """Residential estates, campuses, and malls now resolve to multimodal transit without loops."""
    _, provider = _seed_and_activate(db_session, tmp_path, monkeypatch)
    try:
        payload = {
            "origin_lat": orig_lat,
            "origin_lng": orig_lng,
            "origin_name": label.split(" -> ")[0],
            "destination_lat": dest_lat,
            "destination_lng": dest_lng,
            "destination_name": label.split(" -> ")[1],
            "departure_time": DAYTIME_WAT,
        }
        if orig_stop:
            payload["origin_bus_stop_id"] = orig_stop
        if dest_stop:
            payload["destination_id"] = dest_stop

        resp = client.post("/api/v1/routing/generate", json=payload)
        assert resp.status_code == 200, label
        body = resp.json()
        assert body["success"] is True, f"{label} failed: {body}"
        journeys = body["data"]["journeys"]
        assert len(journeys) >= 1

        top = journeys[0]
        modes = {l["mode"] for l in top["legs"]}
        assert any(
            expected_mode in {l["mode"] for l in j["legs"]} for j in journeys
        ), f"Expected mode {expected_mode} among journeys for {label}, got {[ [l['mode'] for l in j['legs']] for j in journeys ]}"

        # Strictly loop-free stop sequence
        visited = []
        for l in top["legs"]:
            for s in l.get("stops", []):
                if s.get("id") and (not visited or visited[-1] != s["id"]):
                    visited.append(s["id"])
        assert len(visited) == len(set(visited)), f"Loop in {label}: {visited}"
    finally:
        provider.clear()


def test_p1_shuttle_mode_estimators_routing_and_geometry():
    """Shuttle mode has realistic speed/fare/ORS profile and routes UNILAG/Island shuttles."""
    assert MODE_TO_ORS_PROFILE["shuttle"] == "driving-car"
    eta = ETAEstimator.estimate_minutes("shuttle", 5000.0)
    fare = FareEstimator.estimate_fare("shuttle", 5000.0)
    assert eta == 15  # 5km @ 20 km/h
    assert fare == 200.0  # 5km * 40 NGN/km


def test_p1_honest_provenance_blocks_fake_verified_keke_and_unverified_osm(
    client, db_session, tmp_path, monkeypatch
):
    """
    User Constraint B:
    - CommunityFeedAdapter refuses self-claimed 'verified' status and caps confidence <= 0.70.
    - OSMLagosTransitAdapter parses Overpass JSON/GeoJSON strictly as 'unverified' (0.55).
    - Estimated/community Keke journeys NEVER return verification_status == 'verified'.
    """
    _, provider = _seed_and_activate(db_session, tmp_path, monkeypatch)
    try:
        # 1. CommunityFeedAdapter enforcement
        fake_verified_community = json.dumps({
            "stops": [
                {"id": "comm-1", "name": "Estate Stop A", "lat": 6.51, "lng": 3.38, "verification_status": "verified", "confidence_score": 0.99},
                {"id": "comm-2", "name": "Estate Stop B", "lat": 6.52, "lng": 3.39, "verification_status": "verified", "confidence_score": 0.99},
            ],
            "corridors": [
                {
                    "id": "comm-keke-1",
                    "name": "Local Community Keke",
                    "transport_type": "keke",
                    "verification_status": "verified",
                    "confidence_score": 0.99,
                    "segments": [{"origin_stop_id": "comm-1", "dest_stop_id": "comm-2", "duration_minutes": 7, "fare_ngn": 150}],
                }
            ],
        })
        parsed_comm = CommunityFeedAdapter().parse(fake_verified_community)
        assert parsed_comm["edges"][0]["verification_status"] == "community_submitted"
        assert parsed_comm["edges"][0]["confidence_score"] <= 0.70
        assert parsed_comm["stops"][0]["verification_status"] == "community_submitted"

        # 2. OSMLagosTransitAdapter enforcement (Overpass format)
        overpass_payload = json.dumps({
            "elements": [
                {"type": "node", "id": 1001, "lat": 6.510, "lon": 3.380, "tags": {"name": "OSM Stop One", "highway": "bus_stop"}},
                {"type": "node", "id": 1002, "lat": 6.518, "lon": 3.385, "tags": {"name": "OSM Stop Two", "highway": "bus_stop"}},
                {
                    "type": "relation",
                    "id": 9001,
                    "tags": {"name": "OSM Danfo Line", "type": "route", "route": "bus", "ref": "OSM-1"},
                    "members": [
                        {"type": "node", "ref": 1001, "role": "stop"},
                        {"type": "node", "ref": 1002, "role": "stop"},
                    ],
                },
            ]
        })
        parsed_osm = OSMLagosTransitAdapter().parse(overpass_payload)
        assert len(parsed_osm["stops"]) == 2
        assert all(s["verification_status"] == "unverified" for s in parsed_osm["stops"])
        assert all(e["verification_status"] == "unverified" for e in parsed_osm["edges"])
        assert all(e["confidence_score"] <= 0.60 for e in parsed_osm["edges"])

        # 3. API journey provenance for Keke feeder must NEVER report 'verified'
        resp = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.6144,
                "origin_lng": 3.3578,
                "origin_name": "Ikeja City Mall",
                "destination_id": "lag-ikeja",
                "departure_time": DAYTIME_WAT,
            },
        )
        assert resp.status_code == 200
        j = resp.json()["data"]["journeys"][0]
        assert j["verification_status"] in ("community_submitted", "estimated", "mixed")
        assert j["verification_status"] != "verified"
        for leg in j["legs"]:
            if leg["mode"] == "keke":
                assert leg["verification_status"] in ("community_submitted", "estimated")
                assert "verified" not in j["explanation"].lower() or "unverified" in j["explanation"].lower() or "community" in j["explanation"].lower() or "estimated" in j["explanation"].lower()
    finally:
        provider.clear()


def test_p1_interchange_hub_metadata_and_nearby_stops_hints(
    client, db_session, tmp_path, monkeypatch
):
    """Multi-leg transfers emit structured interchange_hub, transfer_tip, and nearby hub hints."""
    _, provider = _seed_and_activate(db_session, tmp_path, monkeypatch)
    try:
        g = provider.get_graph()
        conn = compute_stop_connectivity(g, "lag-oshodi")
        assert conn["route_count"] >= 3
        assert "brt" in conn["modes"]
        hub = describe_interchange_hub(
            g,
            "lag-oshodi",
            "Oshodi Transport Interchange",
            from_mode="danfo",
            to_mode="brt",
        )
        assert hub["is_interchange"] is True
        assert "BRT" in (hub["transfer_tip"] or "")
        assert hub["safety_landmark"] is not None

        assert summarize_verification_statuses(["estimated", "community_submitted"])["verification_status"] == "mixed"
        assert summarize_verification_statuses(["community_submitted"])["verification_status"] == "community_submitted"
        assert summarize_verification_statuses([])["verification_status"] == "estimated"

        # Ikeja -> VI multi-leg transfer carries structured interchange metadata
        resp = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.6018,
                "origin_lng": 3.3515,
                "origin_bus_stop_id": "lag-ikeja",
                "destination_id": "lag-vi",
                "departure_time": DAYTIME_WAT,
            },
        )
        assert resp.status_code == 200
        journeys = resp.json()["data"]["journeys"]
        transfer_journey = next(j for j in journeys if j["number_of_transfers"] >= 1)
        assert len(transfer_journey["provenance"]["interchanges"]) >= 1
        assert any(
            leg.get("interchange_hub") is not None and leg.get("transfer_tip") is not None
            for leg in transfer_journey["legs"][1:]
        )

        # Nearby stops endpoint exposes is_interchange and interchange_hint
        nearby = client.get(
            "/api/v1/location/nearby-stops",
            params={"lat": 6.5568, "lng": 3.3488, "limit": 3},
        )
        assert nearby.status_code == 200
        first_stop = nearby.json()["data"][0]
        assert first_stop["id"] == "lag-oshodi"
        assert first_stop["is_interchange"] is True
        assert first_stop["interchange_hint"] is not None
        assert first_stop["verification_status"] == "estimated"
    finally:
        provider.clear()
