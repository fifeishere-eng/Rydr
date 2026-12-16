"""
P0 Routing Engine Correctness Regression Suite.

Validates all six P0 correctness fixes and the three-way empty-route classification:
1. MultiDiGraph preserves parallel transit services (BRT, Danfo, Bus, Keke, Walk Transfer).
2. Strict simple-path enforcement prevents repeated stops and boomerang loops.
3. Universal transit requirement for journeys longer than configurable direct-walk threshold.
4. Strict 4-category walking limits and progressive walking penalties (including night-time).
5. Ranking prevents long free walks from beating sensible public transport (even under prefer_cheapest).
6. Unified path metrics ensure scoring metadata and built JourneyObject agree 100%, with boarding wait charged once per boarded transit leg.
7. Distinct empty reasons: no mapped connection vs no scheduled service vs unavailable/unverified data.
"""

from datetime import datetime
import json
import networkx as nx
import pytest

from app.core import security as security_mod
from app.schemas.journey import RoutingPreferences
from app.services.graph.builder import TransitGraphBuilder
from app.services.pipeline.adapters import CuratedRecordsAdapter
from app.services.pipeline.importer import TransitImporter
from app.services.pipeline.lagos_corridors import LAGOS_CURATED_BASELINE
from app.services.routing.builder import JourneyBuilder
from app.services.routing.generation import RouteGenerationEngine
from app.services.routing.graph_provider import (
    ensure_multidigraph,
    get_graph_provider,
    load_graphml_multidigraph,
)
from app.services.routing.path_metrics import WalkingPolicy, evaluate_path_metrics
from app.services.routing.scoring import RouteScoringEngine


DAYTIME_WAT = "2026-12-07T10:00:00+01:00"
DAYTIME_DT = datetime(2026, 12, 7, 10, 0, 0)
LATE_NIGHT_WAT = "2026-12-07T23:45:00+01:00"
LATE_NIGHT_DT = datetime(2026, 12, 7, 23, 45, 0)


def _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch):
    monkeypatch.setattr(
        security_mod.settings,
        "GRAPH_ARTIFACT_DIR",
        str(tmp_path / "graphs_p0_correctness"),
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


def test_multidigraph_preserves_all_76_edges_and_cms_to_tbs_offers_brt_first(
    client, db_session, tmp_path, monkeypatch
):
    """CMS -> TBS must preserve BRT-1, BRT-3, and walk transfer, and offer BRT as #1 RECOMMENDED."""
    snapshot, provider = _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)
    try:
        assert snapshot.graph_statistics["nodes"] == 54
        assert snapshot.graph_statistics["edges"] == 166

        g = provider.get_graph()
        assert isinstance(g, nx.MultiDiGraph)
        assert g.number_of_edges() == 166

        # All previously overwritten parallel corridors are preserved
        cms_tbs_modes = {d["mode"] for d in g["lag-cms"]["lag-tbs"].values()}
        assert cms_tbs_modes == {"brt", "walk"}
        assert len(g["lag-cms"]["lag-tbs"]) == 3  # BRT-1, BRT-3, walk transfer

        jibowu_yaba_modes = {d["mode"] for d in g["lag-jibowu"]["lag-yaba"].values()}
        assert jibowu_yaba_modes == {"danfo", "walk"}

        costain_cms_modes = {d["mode"] for d in g["lag-costain"]["lag-cms"].values()}
        assert costain_cms_modes == {"brt", "danfo"}

        lekki_ajah_modes = {d["mode"] for d in g["lag-lekki1"]["lag-ajah"].values()}
        assert lekki_ajah_modes == {"bus", "danfo"}

        resp = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.4531,
                "origin_lng": 3.3889,
                "origin_bus_stop_id": "lag-cms",
                "destination_id": "lag-tbs",
                "departure_time": DAYTIME_WAT,
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["success"] is True
        journeys = body["data"]["journeys"]
        assert len(journeys) >= 2

        top = journeys[0]
        assert top["legs"][0]["mode"] == "brt"
        assert top["total_walking_meters"] == 0
        assert top["total_fare"] == 100.0
        assert any(b["label"] == "RECOMMENDED" for b in top["badges"])
    finally:
        provider.clear()


def test_jibowu_to_yaba_preserves_danfo_and_ranks_above_walk_even_when_walk_allowed(
    client, db_session, tmp_path, monkeypatch
):
    """Jibowu -> Yaba preserves Danfo and ranks it #1 above the 950m walk under default and cheapest prefs."""
    _, provider = _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)
    try:
        # 1. Default settings: Danfo #1 RECOMMENDED
        resp_default = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.5198,
                "origin_lng": 3.3688,
                "origin_bus_stop_id": "lag-jibowu",
                "destination_id": "lag-yaba",
                "departure_time": DAYTIME_WAT,
            },
        )
        assert resp_default.status_code == 200
        body_default = resp_default.json()
        assert body_default["success"] is True
        top_default = body_default["data"]["journeys"][0]
        assert top_default["legs"][0]["mode"] == "danfo"
        assert top_default["total_walking_meters"] == 0

        # 2. Even if max_direct_walk_meters is raised to 1250m and prefer_cheapest=True,
        # Danfo (₦100) still beats the 950m free walk!
        resp_cheap = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.5198,
                "origin_lng": 3.3688,
                "origin_bus_stop_id": "lag-jibowu",
                "destination_id": "lag-yaba",
                "departure_time": DAYTIME_WAT,
                "preferences": {
                    "prefer_cheapest": True,
                    "prefer_fastest": False,
                    "max_direct_walk_meters": 1250.0,
                },
            },
        )
        assert resp_cheap.status_code == 200
        body_cheap = resp_cheap.json()
        assert body_cheap["success"] is True
        journeys = body_cheap["data"]["journeys"]
        assert journeys[0]["legs"][0]["mode"] == "danfo"
        assert journeys[0]["total_fare"] == 100.0
        # Walk option may appear as a secondary alternative, never ranked #1 above Danfo
        assert any(j["legs"][0]["mode"] == "walk" for j in journeys[1:])
    finally:
        provider.clear()


def test_unilag_to_tejuosho_never_produces_boomerang_or_repeated_stop_loops(
    client, db_session, tmp_path, monkeypatch
):
    """
    UNILAG -> Tejuosho must NEVER produce Yaba -> Surulere -> Yaba Keke or
    Jibowu -> Fadeyi -> Jibowu BRT boomerang loops under either default or raised access caps.
    """
    _, provider = _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)
    try:
        # 1. Under P1 expanded coverage, UNILAG -> Tejuosho connects cleanly via Keke feeder with ZERO loops.
        resp_default = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.5157,
                "origin_lng": 3.3898,
                "origin_name": "University of Lagos, Akoka",
                "destination_lat": 6.5092,
                "destination_lng": 3.3679,
                "destination_name": "Tejuosho Market",
                "departure_time": DAYTIME_WAT,
            },
        )
        assert resp_default.status_code == 200
        body_default = resp_default.json()
        assert body_default["success"] is True
        for journey in body_default["data"]["journeys"]:
            visited_stop_ids = []
            for leg in journey["legs"]:
                leg_stop_ids = [s["id"] for s in leg.get("stops", []) if s.get("id")]
                for sid in leg_stop_ids:
                    if not visited_stop_ids or visited_stop_ids[-1] != sid:
                        visited_stop_ids.append(sid)
            assert len(visited_stop_ids) == len(set(visited_stop_ids)), (
                f"Repeated stop loop detected: {visited_stop_ids}"
            )

        # 2. Even if access cap is raised to 2500m so UNILAG connects to Yaba & Jibowu,
        # NO candidate may revisit any stop or boomerang back to the same boarding stop.
        resp_wide = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.5157,
                "origin_lng": 3.3898,
                "origin_name": "University of Lagos, Akoka",
                "destination_lat": 6.5092,
                "destination_lng": 3.3679,
                "destination_name": "Tejuosho Market",
                "departure_time": DAYTIME_WAT,
                "preferences": {
                    "max_access_walk_meters": 2500.0,
                    "max_total_walk_meters": 3200.0,
                },
            },
        )
        assert resp_wide.status_code == 200
        body_wide = resp_wide.json()
        for journey in body_wide["data"]["journeys"]:
            visited_stop_ids = []
            for leg in journey["legs"]:
                leg_stop_ids = [s["id"] for s in leg.get("stops", []) if s.get("id")]
                for sid in leg_stop_ids:
                    if not visited_stop_ids or visited_stop_ids[-1] != sid:
                        visited_stop_ids.append(sid)
            assert len(visited_stop_ids) == len(set(visited_stop_ids)), (
                f"Repeated stop loop detected: {visited_stop_ids}"
            )
    finally:
        provider.clear()


def test_ikeja_city_mall_to_ikeja_terminal_blocks_19min_walk_and_uses_feeder_when_present(
    client, db_session, tmp_path, monkeypatch
):
    """
    Ikeja City Mall -> Ikeja Bus Terminal (1,564m):
    - On the 24-hub baseline (no Alausa feeder): MUST NOT recommend a 19-min walk; returns honest empty reason.
    - When a verified/fixture Alausa -> Ikeja feeder exists: returns transit #1 RECOMMENDED.
    """
    _, provider = _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)
    try:
        # 1. Without a feeder (synthetically isolated graph copy without Alausa/Shangisha feeders):
        #    MUST NOT recommend a 19-min walk; returns honest no_connecting_route.
        g_no_feeder = provider.get_graph().copy()
        for sid in ("lag-alausa-icm", "lag-allen-opebi", "lag-shangisha", "lag-magodo-cmd"):
            if sid in g_no_feeder:
                g_no_feeder.remove_node(sid)
        provider.set_graph(g_no_feeder, version="test-no-alausa-feeder")

        resp_base = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.6144,
                "origin_lng": 3.3578,
                "origin_name": "Ikeja City Mall",
                "destination_id": "lag-ikeja",
                "destination_name": "Ikeja Bus Terminal",
                "destination_lat": 6.6018,
                "destination_lng": 3.3515,
                "departure_time": DAYTIME_WAT,
            },
        )
        assert resp_base.status_code == 200
        body_base = resp_base.json()
        assert body_base["success"] is False
        assert body_base["data"]["journeys"] == []
        assert body_base["data"]["empty_reason"] == "no_connecting_route"

        # 2. Add a fixture Alausa -> Ikeja Danfo feeder on an isolated graph copy
        g = g_no_feeder.copy()
        g.add_node(
            "lag-alausa-test",
            name="Alausa Secretariat / ICM Gate",
            lat=6.6138,
            lng=3.3572,
            type="stop",
            city="Lagos",
        )
        g.add_edge(
            "lag-alausa-test",
            "lag-ikeja",
            key="feeder-alausa-ikeja:danfo:1",
            id="feeder-alausa-ikeja-1",
            route_id="danfo-alausa-ikeja",
            route_name="Alausa – Ikeja Underbridge Danfo",
            operator="Commercial Danfo Operators",
            mode="danfo",
            distance_meters=1650.0,
            duration_minutes=7.0,
            weight=7.0,
            fare_estimate=150.0,
            fare_type="model_estimate",
            confidence_score=0.85,
            verification_status="verified",
            operating_hours_start="05:30",
            operating_hours_end="22:00",
            frequency_minutes=6,
            calendar_id="daily",
        )
        provider.set_graph(g, version="test-with-alausa-feeder")

        resp_feeder = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.6144,
                "origin_lng": 3.3578,
                "origin_name": "Ikeja City Mall",
                "destination_id": "lag-ikeja",
                "destination_name": "Ikeja Bus Terminal",
                "destination_lat": 6.6018,
                "destination_lng": 3.3515,
                "departure_time": DAYTIME_WAT,
            },
        )
        assert resp_feeder.status_code == 200
        body_feeder = resp_feeder.json()
        assert body_feeder["success"] is True
        top = body_feeder["data"]["journeys"][0]
        assert any(leg["mode"] == "danfo" for leg in top["legs"])
        assert top["total_walking_meters"] < 300
        assert any(b["label"] == "RECOMMENDED" for b in top["badges"])
    finally:
        provider.clear()


@pytest.mark.parametrize(
    "label,lat,lng",
    [
        ("Badagry Roundabout", 6.4316, 2.8876),
        ("Epe T-Junction", 6.5841, 3.9834),
        ("Imota, Ikorodu", 6.6580, 3.6710),
    ],
)
def test_unserved_residential_addresses_return_honest_coverage_warning(
    client, db_session, tmp_path, monkeypatch, label, lat, lng
):
    """Residential addresses outside mapped stop access range return no_nearby_transit_stop, never invented routes or long walks."""
    _, provider = _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)
    try:
        resp = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": lat,
                "origin_lng": lng,
                "origin_name": label,
                "destination_id": "lag-cms",
                "destination_name": "CMS Bus Terminal",
                "departure_time": DAYTIME_WAT,
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["success"] is False
        assert body["data"]["journeys"] == []
        assert body["data"]["empty_reason"] == "no_nearby_transit_stop"
        assert body["data"]["coverage_detail"] is not None
        assert body["data"]["coverage_detail"]["missing_side"] == "origin"
    finally:
        provider.clear()


def test_cheapest_route_never_lets_free_30min_walk_beat_200_ngn_transit():
    """
    A free 30-minute walk (2,400m) must NEVER beat a reasonable ₦200 transport journey,
    even under prefer_cheapest=True and even if max_direct_walk_meters were relaxed.
    """
    G = nx.MultiDiGraph()
    G.add_node("stop_a", name="Stop A", lat=6.5200, lng=3.3700, type="stop")
    G.add_node("stop_b", name="Stop B", lat=6.5416, lng=3.3700, type="stop")

    # Free 30-min (2,400m) walk edge
    G.add_edge(
        "stop_a",
        "stop_b",
        key="walk:a->b",
        mode="walk",
        walk_kind="direct",
        distance_meters=2400.0,
        duration_minutes=30.0,
        weight=30.0,
        fare_estimate=0.0,
        fare_type="verified",
        confidence_score=1.0,
    )
    # Reasonable ₦200 Danfo (10 min + 4 min wait)
    G.add_edge(
        "stop_a",
        "stop_b",
        key="danfo:a->b",
        route_id="danfo-local",
        route_name="Local Danfo",
        mode="danfo",
        distance_meters=2400.0,
        duration_minutes=10.0,
        weight=10.0,
        fare_estimate=200.0,
        fare_type="model_estimate",
        frequency_minutes=8,
        confidence_score=0.85,
        operating_hours_start="05:30",
        operating_hours_end="22:00",
        calendar_id="daily",
    )

    # 1. Under default preferences, 2,400m walk is filtered out completely
    scorer = RouteScoringEngine(G)
    cheap_prefs = RoutingPreferences(prefer_cheapest=True, prefer_fastest=False)
    scored_default = scorer.score_and_rank_paths(
        [[("stop_a", "stop_b", "walk:a->b")], [("stop_a", "stop_b", "danfo:a->b")]],
        cheap_prefs,
    )
    assert len(scored_default) == 1
    assert scored_default[0][0] == [("stop_a", "stop_b", "danfo:a->b")]

    # 2. Even if max_direct_walk_meters were relaxed to 3,000m, ₦200 Danfo STILL outranks 30-min walk
    relaxed_cheap = RoutingPreferences(
        prefer_cheapest=True,
        prefer_fastest=False,
        max_direct_walk_meters=3000.0,
        max_total_walk_meters=3000.0,
    )
    scored_relaxed = scorer.score_and_rank_paths(
        [[("stop_a", "stop_b", "walk:a->b")], [("stop_a", "stop_b", "danfo:a->b")]],
        relaxed_cheap,
    )
    assert len(scored_relaxed) == 2
    assert scored_relaxed[0][0] == [("stop_a", "stop_b", "danfo:a->b")]
    assert scored_relaxed[0][2]["total_fare"] == 200.0
    assert scored_relaxed[1][2]["is_walk_only"] is True


def test_night_time_distinguishes_closed_scheduled_service_from_missing_route(
    client, db_session, tmp_path, monkeypatch
):
    """
    At 23:45 WAT:
    - Real corridors (Ikeja -> Lekki, CMS -> TBS) return no_scheduled_service (never a long walk).
    - Missing corridors (Ikeja City Mall -> Ikeja Terminal, or Magodo -> CMS) return
      no_connecting_route / no_nearby_transit_stop — NEVER misclassified as no_scheduled_service!
    """
    _, provider = _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)
    try:
        # 1. Valid daytime corridor (Ikeja -> Lekki) at 23:45 WAT -> no_scheduled_service
        resp_closed = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.6018,
                "origin_lng": 3.3515,
                "origin_bus_stop_id": "lag-ikeja",
                "destination_id": "lag-lekki1",
                "departure_time": LATE_NIGHT_WAT,
            },
        )
        assert resp_closed.status_code == 200
        body_closed = resp_closed.json()
        assert body_closed["success"] is False
        assert body_closed["data"]["empty_reason"] == "no_scheduled_service"
        assert body_closed["data"]["service_window_hint"] is not None

        # 2. Valid daytime BRT corridor (CMS -> TBS, 1,676m apart) at 23:45 WAT -> no_scheduled_service (NOT 1,100m walk)
        resp_cms_night = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.4531,
                "origin_lng": 3.3889,
                "origin_bus_stop_id": "lag-cms",
                "destination_id": "lag-tbs",
                "departure_time": LATE_NIGHT_WAT,
            },
        )
        assert resp_cms_night.status_code == 200
        body_cms_night = resp_cms_night.json()
        assert body_cms_night["success"] is False
        assert body_cms_night["data"]["journeys"] == []
        assert body_cms_night["data"]["empty_reason"] == "no_scheduled_service"

        # 3. Missing route under constraints (Ikeja -> Lekki with max_transfers=0) at 23:45 WAT -> MUST remain no_connecting_route!
        resp_missing_night = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.6018,
                "origin_lng": 3.3515,
                "origin_bus_stop_id": "lag-ikeja",
                "destination_id": "lag-lekki1",
                "departure_time": LATE_NIGHT_WAT,
                "preferences": {"max_transfers": 0},
            },
        )
        assert resp_missing_night.status_code == 200
        body_missing = resp_missing_night.json()
        assert body_missing["success"] is False
        assert body_missing["data"]["empty_reason"] == "no_connecting_route"
        assert body_missing["data"]["service_window_hint"] is None

        # 4. Outside stop coverage but INSIDE Lagos State (Epe T-Junction -> CMS) at 23:45 WAT -> MUST remain no_nearby_transit_stop!
        # (Covenant University, Ota is in Ogun State and is now rejected earlier as outside_service_area.)
        resp_unserved_night = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.5841,
                "origin_lng": 3.9834,
                "origin_name": "Epe T-Junction",
                "destination_id": "lag-cms",
                "departure_time": LATE_NIGHT_WAT,
            },
        )
        assert resp_unserved_night.status_code == 200
        assert resp_unserved_night.json()["data"]["empty_reason"] == "no_nearby_transit_stop"
    finally:
        provider.clear()


def test_disputed_only_corridor_and_unloaded_graph_emit_distinct_empty_reasons(client):
    """
    Distinguishes transport data unavailable/unverified from missing and closed routes:
    - Unloaded graph -> graph_unavailable + data_source="unavailable"
    - Corridor existing only via disputed edges -> transit_data_unverified
    """
    provider = get_graph_provider()
    provider.clear()
    try:
        # 1. Unloaded graph
        resp_unloaded = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.6018,
                "origin_lng": 3.3515,
                "origin_bus_stop_id": "lag-ikeja",
                "destination_id": "lag-vi",
                "departure_time": DAYTIME_WAT,
            },
        )
        assert resp_unloaded.status_code == 200
        body_unloaded = resp_unloaded.json()
        assert body_unloaded["success"] is False
        assert body_unloaded["data"]["data_source"] == "unavailable"
        assert body_unloaded["data"]["empty_reason"] == "graph_unavailable"

        # 2. Disputed-only corridor
        G = nx.MultiDiGraph()
        G.add_node("stop_x", name="Stop X", lat=6.5500, lng=3.3600, type="stop")
        G.add_node("stop_y", name="Stop Y", lat=6.5800, lng=3.3600, type="stop")
        G.add_edge(
            "stop_x",
            "stop_y",
            key="disputed:1",
            route_id="unverified-corridor",
            mode="danfo",
            distance_meters=3300.0,
            duration_minutes=15.0,
            weight=15.0,
            fare_estimate=200.0,
            verification_status="disputed",
            operating_hours_start="05:30",
            operating_hours_end="22:00",
            calendar_id="daily",
        )
        provider.set_graph(G, version="test-disputed")

        resp_disputed = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.5500,
                "origin_lng": 3.3600,
                "origin_bus_stop_id": "stop_x",
                "destination_id": "stop_y",
                "departure_time": DAYTIME_WAT,
            },
        )
        assert resp_disputed.status_code == 200
        body_disputed = resp_disputed.json()
        assert body_disputed["success"] is False
        assert body_disputed["data"]["journeys"] == []
        assert body_disputed["data"]["empty_reason"] == "transit_data_unverified"
        assert "unverified" in body_disputed["message"].lower()
    finally:
        provider.clear()


def test_scoring_and_builder_metrics_agree_100_percent_and_wait_charged_once_per_leg(
    db_session, tmp_path, monkeypatch
):
    """
    Verifies exact 100% agreement between RouteScoringEngine metadata and built JourneyObjects,
    and confirms multi-stop BRT legs charge boarding wait ONCE (not per intermediate segment).
    """
    snapshot, provider = _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)
    try:
        g = provider.get_graph()
        gen = RouteGenerationEngine(g)
        cands = gen.generate_candidates(
            origin_lat=6.6018,
            origin_lng=3.3515,
            origin_stop_id="lag-ikeja",
            dest_stop_id="lag-vi",
            departure_time=DAYTIME_DT,
            k=5,
        )
        assert len(cands) == 5

        scorer = RouteScoringEngine(gen.working_graph)
        scored = scorer.score_and_rank_paths(cands, RoutingPreferences())
        builder = JourneyBuilder(gen.working_graph, snapshot_version=snapshot.id)
        journeys = builder.build_journeys(scored, departure_time=DAYTIME_DT)
        assert len(journeys) == len(scored)

        for (_, _, meta), journey in zip(scored, journeys):
            assert journey.total_duration_minutes == meta["duration_minutes"]
            assert journey.total_fare == meta["total_fare"]
            assert journey.total_walking_meters == meta["walk_distance_meters"]
            assert journey.number_of_transfers == meta["transfers"]
            assert journey.confidence_score == meta["confidence_score"]
            assert journey.fare_type == meta["fare_type"]
            assert journey.total_duration_minutes == sum(
                l.duration_minutes + l.wait_time_minutes for l in journey.legs
            )

        # Verify multi-edge BRT leg charges boarding wait ONCE (frequency_minutes=8 -> 4 min wait, not 4*3=12)
        brt_gen = RouteGenerationEngine(g)
        brt_cands = brt_gen.generate_candidates(
            origin_lat=6.6194,
            origin_lng=3.5105,
            origin_stop_id="lag-ikorodu",
            dest_stop_id="lag-ojota",
            departure_time=DAYTIME_DT,
            k=1,
        )
        assert len(brt_cands) == 1
        ev = evaluate_path_metrics(brt_gen.working_graph, brt_cands[0])
        assert len(ev.legs) == 1
        assert ev.legs[0].mode == "brt"
        assert len(ev.legs[0].steps) == 6  # Ikorodu -> Agric -> Majidun -> Owode Onirin -> Mile 12 -> Ketu -> Ojota
        assert ev.legs[0].wait_time_minutes == 4  # Charged ONCE for freq=8, NOT 6x4=24
        assert ev.legs[0].duration_minutes == 8 + 5 + 9 + 5 + 6 + 6
        assert ev.total_duration_minutes == 39 + 4
    finally:
        provider.clear()


def test_legacy_digraph_graphml_snapshot_loads_and_routes_cleanly(tmp_path):
    """Backward compatibility: legacy DiGraph GraphML artifacts load as MultiDiGraph and route cleanly."""
    legacy_G = nx.DiGraph()
    legacy_G.add_node("s1", name="Oshodi", lat=6.5568, lng=3.3488, type="terminal")
    legacy_G.add_node("s2", name="Yaba", lat=6.5095, lng=3.3711, type="terminal")
    legacy_G.add_edge(
        "s1",
        "s2",
        id="legacy-edge-1",
        route_id="danfo-oshodi-yaba",
        route_name="Oshodi-Yaba Danfo",
        mode="danfo",
        distance_meters=6500.0,
        duration_minutes=18.0,
        weight=18.0,
        fare_estimate=200.0,
        fare_type="model_estimate",
        frequency_minutes=8,
        operating_hours_start="05:00",
        operating_hours_end="23:00",
        calendar_id="daily",
        confidence_score=0.82,
        verification_status="estimated",
    )

    legacy_path = str(tmp_path / "legacy_digraph.graphml")
    nx.write_graphml(legacy_G, legacy_path)

    loaded = load_graphml_multidigraph(legacy_path)
    assert isinstance(loaded, nx.MultiDiGraph)
    assert loaded.number_of_nodes() == 2
    assert loaded.number_of_edges() == 1

    gen = RouteGenerationEngine(loaded)
    cands = gen.generate_candidates(
        origin_lat=6.5568,
        origin_lng=3.3488,
        origin_stop_id="s1",
        dest_stop_id="s2",
        departure_time=DAYTIME_DT,
        k=3,
    )
    assert len(cands) == 1
    scored = RouteScoringEngine(gen.working_graph).score_and_rank_paths(cands, RoutingPreferences())
    journeys = JourneyBuilder(gen.working_graph, snapshot_version="legacy").build_journeys(
        scored, departure_time=DAYTIME_DT
    )
    assert len(journeys) == 1
    assert journeys[0].legs[0].mode == "danfo"
    assert journeys[0].total_duration_minutes == 22  # 18 min ride + 4 min wait


def test_configurable_four_category_walking_thresholds_profiles(
    db_session, tmp_path, monkeypatch
):
    """
    Verifies walking thresholds are configurable across all 4 contexts (direct, access, transfer, egress)
    and behave predictably under Strict vs Default vs Permissive profiles.
    """
    _, provider = _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)
    try:
        g = provider.get_graph()

        # 12e Admiralty Way (~723m from Admiralty/Maroko) -> Reddington Hospital (~570m from VI) = ~1,293m total walk
        strict_prefs = RoutingPreferences(
            max_access_walk_meters=600.0,
            max_egress_walk_meters=500.0,
            max_total_walk_meters=1000.0,
        )
        default_prefs = RoutingPreferences()
        permissive_prefs = RoutingPreferences(
            max_access_walk_meters=2500.0,
            max_egress_walk_meters=2500.0,
            max_total_walk_meters=3500.0,
        )

        # Strict blocks 1,138m access walk honestly
        gen_strict = RouteGenerationEngine(g)
        cands_strict = gen_strict.generate_candidates(
            origin_lat=6.4472,
            origin_lng=3.4620,
            origin_stop_id=None,
            dest_stop_id=None,
            dest_lat=6.4330,
            dest_lng=3.4204,
            departure_time=DAYTIME_DT,
            preferences=strict_prefs,
        )
        assert cands_strict == []
        assert gen_strict.last_empty_reason == "no_nearby_transit_stop"

        # Default (1,800m access/egress, 2,200m total) succeeds with multimodal Walk -> Transit -> Walk
        gen_default = RouteGenerationEngine(g)
        cands_default = gen_default.generate_candidates(
            origin_lat=6.4472,
            origin_lng=3.4620,
            origin_stop_id=None,
            dest_stop_id=None,
            dest_lat=6.4330,
            dest_lng=3.4204,
            departure_time=DAYTIME_DT,
            preferences=default_prefs,
        )
        assert len(cands_default) >= 1
        ev_def = evaluate_path_metrics(gen_default.working_graph, cands_default[0])
        assert not ev_def.is_walk_only
        assert ev_def.access_walk_meters <= 1800
        assert ev_def.egress_walk_meters <= 1800
        assert ev_def.total_walking_meters <= 2200

        # Permissive profile also respects WalkingPolicy overrides cleanly
        pol_perm = WalkingPolicy.from_settings(permissive_prefs)
        assert pol_perm.max_access_walk_meters == 2500.0
        assert pol_perm.max_egress_walk_meters == 2500.0
        assert pol_perm.max_total_walk_meters == 3500.0
    finally:
        provider.clear()


def test_stop_to_custom_over_and_under_direct_walk_limit_and_walk_kind_alignment(
    client, db_session, tmp_path, monkeypatch
):
    """
    [Baseline DB + GraphML]
    - Stop -> Custom beyond direct-walk limit (Ikeja Terminal -> Ikeja City Mall, 1,564m)
      is rejected honestly with no_connecting_route.
    - Stop -> Custom within direct-walk limit (500m) succeeds as a direct walk.
    - Walk-only walk_kind alignment: lowering max_direct_walk_meters to 400m while keeping
      max_egress_walk_meters at 1800m blocks the 500m Stop -> Custom walk in Dijkstra too.
    """
    _, provider = _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)
    try:
        # 1. Stop -> Custom > 1000m (lag-ikeja to 1.56km north-west unserved stretch, when Alausa/Shangisha feeders removed) -> blocked honestly
        g_no_icm = provider.get_graph().copy()
        for sid in ("lag-alausa-icm", "lag-allen-opebi", "lag-shangisha", "lag-magodo-cmd"):
            if sid in g_no_icm:
                g_no_icm.remove_node(sid)
        provider.set_graph(g_no_icm, version="test-stop-to-custom-isolated")

        resp_long = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.6018,
                "origin_lng": 3.3515,
                "origin_bus_stop_id": "lag-ikeja",
                "destination_id": None,
                "destination_name": "Ikeja City Mall",
                "destination_lat": 6.6144,
                "destination_lng": 3.3578,
                "departure_time": DAYTIME_WAT,
            },
        )
        assert resp_long.status_code == 200
        body_long = resp_long.json()
        assert body_long["success"] is False
        assert body_long["data"]["journeys"] == []
        assert body_long["data"]["empty_reason"] == "no_connecting_route"

        # 2. Stop -> Custom <= 1000m (~500m north of Ikeja Terminal) -> allowed short direct walk
        resp_short = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.6018,
                "origin_lng": 3.3515,
                "origin_bus_stop_id": "lag-ikeja",
                "destination_id": None,
                "destination_name": "Ikeja Nearby Street",
                "destination_lat": 6.6063,
                "destination_lng": 3.3515,
                "departure_time": DAYTIME_WAT,
            },
        )
        assert resp_short.status_code == 200
        body_short = resp_short.json()
        assert body_short["success"] is True
        j_short = body_short["data"]["journeys"][0]
        assert len(j_short["legs"]) == 1
        assert j_short["legs"][0]["mode"] == "walk"
        assert 450 <= j_short["total_walking_meters"] <= 550

        # 3. Walk-only walk_kind alignment: max_direct=400m blocks 500m Stop -> Custom walk
        # even though max_egress_walk_meters remains 1800m.
        gen = RouteGenerationEngine(provider.get_graph())
        cands_tight = gen.generate_candidates(
            origin_lat=6.6018,
            origin_lng=3.3515,
            origin_stop_id="lag-ikeja",
            dest_stop_id=None,
            dest_lat=6.6063,
            dest_lng=3.3515,
            departure_time=DAYTIME_DT,
            preferences=RoutingPreferences(max_direct_walk_meters=400.0),
        )
        assert cands_tight == []
        assert gen.last_empty_reason == "no_connecting_route"
    finally:
        provider.clear()


def test_custom_to_custom_within_direct_walk_limit_works_even_in_unserved_area(
    client, db_session, tmp_path, monkeypatch
):
    """
    [Baseline DB + GraphML]
    Custom -> Custom within max_direct_walk_meters (400m) succeeds with an honest direct walk
    even when both endpoints are in an unserved residential area (Magodo Phase 2), while
    1,200m in the same unserved area returns no_nearby_transit_stop.
    """
    _, provider = _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)
    try:
        # 400m in unserved Badagry outskirts -> honest direct walk
        resp_walk = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.4316,
                "origin_lng": 2.8876,
                "origin_name": "Badagry Roundabout",
                "destination_lat": 6.4352,
                "destination_lng": 2.8876,
                "destination_name": "Badagry Market Road",
                "departure_time": DAYTIME_WAT,
            },
        )
        assert resp_walk.status_code == 200
        body_walk = resp_walk.json()
        assert body_walk["success"] is True
        j = body_walk["data"]["journeys"][0]
        assert len(j["legs"]) == 1
        assert j["legs"][0]["mode"] == "walk"
        assert 380 <= j["total_walking_meters"] <= 420
        assert j["total_fare"] == 0.0

        # 1,200m in unserved Badagry outskirts -> no_nearby_transit_stop
        resp_far = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.4316,
                "origin_lng": 2.8876,
                "origin_name": "Badagry Roundabout",
                "destination_lat": 6.4424,
                "destination_lng": 2.8876,
                "destination_name": "Badagry Expressway Stretch",
                "departure_time": DAYTIME_WAT,
            },
        )
        assert resp_far.status_code == 200
        body_far = resp_far.json()
        assert body_far["success"] is False
        assert body_far["data"]["journeys"] == []
        assert body_far["data"]["empty_reason"] == "no_nearby_transit_stop"
    finally:
        provider.clear()


def test_custom_endpoints_with_disputed_nearby_stops_verify_reachability():
    """
    [Synthetic fixture — baseline has no disputed edges]
    - Connected disputed stop near custom origin -> transit_data_unverified.
    - Disconnected disputed dead-end stop near custom origin -> no_nearby_transit_stop
      (never misclassified as transit_data_unverified).
    - Mixed nearby stops (normal northward dead-end + disputed stop connecting to destination)
      -> transit_data_unverified.
    """
    # 1. Connected disputed stop near custom origin
    G_conn = nx.MultiDiGraph()
    G_conn.add_node("s_disp", name="Disputed Origin Stop", lat=6.5010, lng=3.3010, type="stop")
    G_conn.add_node("s_dest", name="Target Terminal", lat=6.5400, lng=3.3200, type="terminal")
    G_conn.add_edge(
        "s_disp",
        "s_dest",
        key="disp:1",
        route_id="r_disp",
        mode="danfo",
        distance_meters=4800.0,
        duration_minutes=16.0,
        fare_estimate=200.0,
        verification_status="disputed",
        operating_hours_start="05:30",
        operating_hours_end="22:00",
        calendar_id="daily",
    )
    gen_conn = RouteGenerationEngine(G_conn)
    cands_conn = gen_conn.generate_candidates(
        origin_lat=6.5000,
        origin_lng=3.3000,
        origin_stop_id=None,
        dest_stop_id="s_dest",
        departure_time=DAYTIME_DT,
    )
    assert cands_conn == []
    assert gen_conn.last_empty_reason == "transit_data_unverified"

    # 2. Disconnected disputed stop near custom origin (leads to dead-end, never reaches s_far_dest)
    G_disc = nx.MultiDiGraph()
    G_disc.add_node("s_disp", name="Disputed Dead-End Stop", lat=6.5010, lng=3.3010, type="stop")
    G_disc.add_node("s_dead", name="Dead End", lat=6.5100, lng=3.3100, type="stop")
    G_disc.add_node("s_far_dest", name="Unreachable Terminal", lat=6.6000, lng=3.4000, type="terminal")
    G_disc.add_edge(
        "s_disp",
        "s_dead",
        key="disp:dead",
        route_id="r_disp_dead",
        mode="danfo",
        distance_meters=1500.0,
        duration_minutes=8.0,
        fare_estimate=100.0,
        verification_status="disputed",
    )
    gen_disc = RouteGenerationEngine(G_disc)
    cands_disc = gen_disc.generate_candidates(
        origin_lat=6.5000,
        origin_lng=3.3000,
        origin_stop_id=None,
        dest_stop_id="s_far_dest",
        departure_time=DAYTIME_DT,
    )
    assert cands_disc == []
    assert gen_disc.last_empty_reason == "no_nearby_transit_stop"
    assert gen_disc.last_coverage_detail is not None
    assert gen_disc.last_coverage_detail["missing_side"] == "origin"

    # 3. Normal stop nearby going elsewhere + disputed stop nearby that DOES connect to destination
    G_mixed = nx.MultiDiGraph()
    G_mixed.add_node("s_norm", name="Northbound Stop", lat=6.5005, lng=3.3005, type="stop")
    G_mixed.add_node("s_north", name="North Dead End", lat=6.5200, lng=3.3005, type="stop")
    G_mixed.add_node("s_disp", name="Southbound Disputed Stop", lat=6.5012, lng=3.3010, type="stop")
    G_mixed.add_node("s_south", name="South Terminal", lat=6.4700, lng=3.3010, type="terminal")
    G_mixed.add_edge(
        "s_norm",
        "s_north",
        key="norm:1",
        route_id="r_norm",
        mode="danfo",
        distance_meters=2200.0,
        duration_minutes=10.0,
        fare_estimate=150.0,
        verification_status="verified",
    )
    G_mixed.add_edge(
        "s_disp",
        "s_south",
        key="disp:south",
        route_id="r_disp_south",
        mode="danfo",
        distance_meters=3500.0,
        duration_minutes=14.0,
        fare_estimate=200.0,
        verification_status="disputed",
    )
    gen_mixed = RouteGenerationEngine(G_mixed)
    cands_mixed = gen_mixed.generate_candidates(
        origin_lat=6.5000,
        origin_lng=3.3000,
        origin_stop_id=None,
        dest_stop_id="s_south",
        departure_time=DAYTIME_DT,
    )
    assert cands_mixed == []
    assert gen_mixed.last_empty_reason == "transit_data_unverified"


def test_reroute_endpoint_emits_all_three_empty_route_categories(
    client, db_session, tmp_path, monkeypatch
):
    """
    [Baseline DB + GraphML + synthetic disputed fixture]
    Verifies /api/v1/routing/reroute consistently distinguishes:
    - no_scheduled_service (with window hint & next departure time)
    - no_nearby_transit_stop (with coverage_detail)
    - no_connecting_route
    - graph_unavailable (data_source="unavailable")
    - transit_data_unverified
    """
    snapshot, provider = _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)
    try:
        # 1. Late-night valid corridor (Yaba GPS -> VI at 23:45 WAT) -> no_scheduled_service
        r_night = client.post(
            "/api/v1/routing/reroute",
            json={
                "current_lat": 6.5095,
                "current_lng": 3.3711,
                "destination_id": "lag-vi",
                "previous_journey_id": "prev-1",
                "departure_time": LATE_NIGHT_WAT,
            },
        )
        assert r_night.status_code == 200
        b_night = r_night.json()
        assert b_night["success"] is False
        assert b_night["data"]["data_source"] == "live_graph"
        assert b_night["data"]["empty_reason"] == "no_scheduled_service"
        assert b_night["data"]["service_window_hint"] is not None
        assert b_night["data"]["next_service_departure_time"] is not None

        # 2. Unserved GPS position inside Lagos State (Epe -> CMS) -> no_nearby_transit_stop
        r_cov = client.post(
            "/api/v1/routing/reroute",
            json={
                "current_lat": 6.5841,
                "current_lng": 3.9834,
                "destination_id": "lag-cms",
                "previous_journey_id": "prev-2",
                "departure_time": DAYTIME_WAT,
            },
        )
        assert r_cov.status_code == 200
        b_cov = r_cov.json()
        assert b_cov["success"] is False
        assert b_cov["data"]["empty_reason"] == "no_nearby_transit_stop"
        assert b_cov["data"]["coverage_detail"] is not None

        # 3. Missing corridor (unlinked Alausa -> lag-ikeja without feeders) -> no_connecting_route
        g_no_miss = provider.get_graph().copy()
        for sid in ("lag-alausa-icm", "lag-allen-opebi", "lag-shangisha", "lag-magodo-cmd"):
            if sid in g_no_miss:
                g_no_miss.remove_node(sid)
        provider.set_graph(g_no_miss, version="test-reroute-missing")
        r_miss = client.post(
            "/api/v1/routing/reroute",
            json={
                "current_lat": 6.6144,
                "current_lng": 3.3578,
                "destination_id": "lag-ikeja",
                "previous_journey_id": "prev-3",
                "departure_time": DAYTIME_WAT,
            },
        )
        assert r_miss.status_code == 200
        assert r_miss.json()["data"]["empty_reason"] == "no_connecting_route"

        # 4. Disputed-only corridor -> transit_data_unverified
        G_disp = nx.MultiDiGraph()
        G_disp.add_node("s1", name="S1", lat=6.5500, lng=3.3600, type="stop")
        G_disp.add_node("s2", name="S2", lat=6.5800, lng=3.3600, type="stop")
        G_disp.add_edge(
            "s1",
            "s2",
            key="disp:1",
            route_id="r_disp",
            mode="danfo",
            distance_meters=3300.0,
            duration_minutes=14.0,
            fare_estimate=200.0,
            verification_status="disputed",
        )
        provider.set_graph(G_disp, version="test-reroute-disputed")
        r_disp = client.post(
            "/api/v1/routing/reroute",
            json={
                "current_lat": 6.5502,
                "current_lng": 3.3600,
                "destination_id": "s2",
                "previous_journey_id": "prev-4",
                "departure_time": DAYTIME_WAT,
            },
        )
        assert r_disp.status_code == 200
        assert r_disp.json()["data"]["empty_reason"] == "transit_data_unverified"

        # 5. Unloaded graph (no active snapshot in DB or memory) -> graph_unavailable + data_source="unavailable"
        snapshot.status = "Archived"
        db_session.commit()
        provider.clear()
        r_unavail = client.post(
            "/api/v1/routing/reroute",
            json={
                "current_lat": 6.5095,
                "current_lng": 3.3711,
                "destination_id": "lag-vi",
                "previous_journey_id": "prev-5",
                "departure_time": DAYTIME_WAT,
            },
        )
        assert r_unavail.status_code == 200
        b_unavail = r_unavail.json()
        assert b_unavail["success"] is False
        assert b_unavail["data"]["data_source"] == "unavailable"
        assert b_unavail["data"]["empty_reason"] == "graph_unavailable"
    finally:
        provider.clear()


def test_consecutive_walk_edges_are_rejected_and_cannot_bypass_access_or_transfer_caps():
    """
    [Synthetic fixture — baseline has no chained walk-transfer pairs]
    Verifies Dijkstra never chains access+transfer or transfer+transfer walk edges
    to sneak past max_access_walk_meters or max_transfer_walk_meters.
    """
    # 1. Access (1500m) + Transfer walk (400m) = 1900m > 1800m access cap;
    # stop_b is 1900m from origin so FLM connects only origin -> stop_a (1500m).
    G_acc = nx.MultiDiGraph()
    G_acc.add_node("stop_a", name="Stop A", lat=6.5135, lng=3.3700, type="stop")
    G_acc.add_node("stop_b", name="Stop B", lat=6.5171, lng=3.3700, type="stop")
    G_acc.add_node("stop_c", name="Stop C", lat=6.5600, lng=3.3700, type="terminal")
    G_acc.add_node("stop_north", name="Stop North", lat=6.5300, lng=3.3900, type="stop")
    # Give stop_a an unrelated outgoing transit edge so FLM treats stop_a as transit-connected
    G_acc.add_edge("stop_a", "stop_north", key="t_other", route_id="r_other", mode="danfo", distance_meters=2500.0, duration_minutes=10.0, fare_estimate=150.0)
    # Transfer walk from stop_a -> stop_b (400m), then transit stop_b -> stop_c
    G_acc.add_edge("stop_a", "stop_b", key="w_xfer", mode="walk", walk_kind="transfer", distance_meters=400.0, duration_minutes=5.0, fare_estimate=0.0)
    G_acc.add_edge("stop_b", "stop_c", key="t_dest", route_id="r_dest", mode="brt", distance_meters=4800.0, duration_minutes=14.0, fare_estimate=200.0)

    gen_acc = RouteGenerationEngine(G_acc)
    # Origin at (6.5000, 3.3700): ~1500m from stop_a (connected), ~1900m from stop_b (> 1800m, NOT connected)
    cands_acc = gen_acc.generate_candidates(
        origin_lat=6.5000,
        origin_lng=3.3700,
        origin_stop_id=None,
        dest_stop_id="stop_c",
        departure_time=DAYTIME_DT,
    )
    assert cands_acc == []
    assert gen_acc.last_empty_reason == "no_connecting_route"

    # 2. Chained transfer+transfer walk (600m + 600m = 1200m > 1100m per-transfer cap)
    G_chain = nx.MultiDiGraph()
    for nid, lat in [("s0", 6.50), ("s1", 6.52), ("s2", 6.525), ("s3", 6.530), ("s4", 6.56)]:
        G_chain.add_node(nid, name=nid, lat=lat, lng=3.37, type="stop")
    G_chain.add_edge("s0", "s1", key="t1", route_id="r1", mode="danfo", distance_meters=2200.0, duration_minutes=10.0, fare_estimate=150.0)
    G_chain.add_edge("s1", "s2", key="w1", mode="walk", walk_kind="transfer", distance_meters=600.0, duration_minutes=8.0, fare_estimate=0.0)
    G_chain.add_edge("s2", "s3", key="w2", mode="walk", walk_kind="transfer", distance_meters=600.0, duration_minutes=8.0, fare_estimate=0.0)
    G_chain.add_edge("s3", "s4", key="t2", route_id="r2", mode="danfo", distance_meters=3300.0, duration_minutes=12.0, fare_estimate=150.0)

    gen_chain = RouteGenerationEngine(G_chain)
    cands_chain = gen_chain.generate_candidates(
        origin_lat=6.50,
        origin_lng=3.37,
        origin_stop_id="s0",
        dest_stop_id="s4",
        departure_time=DAYTIME_DT,
    )
    assert cands_chain == []
    assert gen_chain.last_empty_reason == "no_connecting_route"


def test_multiple_transfer_walks_and_standalone_scoring_engine_five_walk_limits():
    """
    [Synthetic fixture]
    1. Explicit transfer policy: max_transfer_walk_meters (1100m) applies per transfer walk,
       and max_total_walk_meters (2200m) applies cumulatively across all walking in the journey.
       - Two 900m transfer walks separated by transit (1800m total <= 2200m) -> ALLOWED.
       - Two 900m transfer walks + 600m access (2400m total > 2200m) -> REJECTED.
       - Single 1200m transfer walk (> 1100m) -> REJECTED.
    2. Standalone RouteScoringEngine independently rejects ALL FIVE limit violations
       (direct, access, transfer, egress, total) even when called without RouteGenerationEngine.
    """
    # Part 1: Multiple transfer walks separated by transit (end-to-end generation + scoring)
    G = nx.MultiDiGraph()
    coords = [
        ("orig", 6.4950, 3.3700, "Custom"),
        ("a", 6.5004, 3.3700, "stop"),
        ("b", 6.5200, 3.3700, "stop"),
        ("c", 6.5280, 3.3700, "stop"),
        ("d", 6.5500, 3.3700, "stop"),
        ("e", 6.5580, 3.3700, "stop"),
        ("f", 6.5800, 3.3700, "stop"),
    ]
    for nid, lat, lng, ntype in coords:
        G.add_node(nid, name=nid, lat=lat, lng=lng, type=ntype)
    G.add_edge("orig", "a", key="acc600", mode="walk", walk_kind="access", distance_meters=600.0, duration_minutes=8.0, fare_estimate=0.0)
    G.add_edge("a", "b", key="t1", route_id="r1", mode="danfo", distance_meters=2200.0, duration_minutes=8.0, fare_estimate=100.0, frequency_minutes=8)
    G.add_edge("b", "c", key="w1", mode="walk", walk_kind="transfer", distance_meters=900.0, duration_minutes=11.0, fare_estimate=0.0)
    G.add_edge("c", "d", key="t2", route_id="r2", mode="danfo", distance_meters=2400.0, duration_minutes=9.0, fare_estimate=100.0, frequency_minutes=8)
    G.add_edge("d", "e", key="w2", mode="walk", walk_kind="transfer", distance_meters=900.0, duration_minutes=11.0, fare_estimate=0.0)
    G.add_edge("e", "f", key="t3", route_id="r3", mode="danfo", distance_meters=2400.0, duration_minutes=9.0, fare_estimate=100.0, frequency_minutes=8)

    # a -> f: two 900m transfer walks separated by transit (each <= 1100m, total 1800m <= 2200m) -> ALLOWED
    gen_ok = RouteGenerationEngine(G)
    cands_ok = gen_ok.generate_candidates(6.5004, 3.3700, "a", "f", departure_time=DAYTIME_DT)
    assert len(cands_ok) == 1
    scored_ok = RouteScoringEngine(gen_ok.working_graph).score_and_rank_paths(cands_ok, RoutingPreferences())
    assert len(scored_ok) == 1
    assert scored_ok[0][2]["transfer_walk_meters"] == 1800
    assert scored_ok[0][2]["max_single_transfer_walk_meters"] == 900
    assert scored_ok[0][2]["walk_distance_meters"] == 1800

    # orig -> f via 600m access + 900m + 900m = 2400m > 2200m total -> REJECTED by both generation & scoring
    gen_over_total = RouteGenerationEngine(G)
    cands_over = gen_over_total.generate_candidates(6.4950, 3.3700, None, "f", departure_time=DAYTIME_DT)
    assert cands_over == []

    # Part 2: Standalone RouteScoringEngine rejects ALL FIVE walking-limit violations directly
    SG = nx.MultiDiGraph()
    for nid, ntype in [
        ("u_home", "Custom"),
        ("u_dest", "Custom"),
        ("s1", "stop"),
        ("s2", "stop"),
        ("s3", "stop"),
        ("s4", "stop"),
    ]:
        SG.add_node(nid, name=nid, lat=6.5, lng=3.3, type=ntype)

    # 1) Direct violation: 1200m > 1000m walk-only
    SG.add_edge("u_home", "u_dest", key="dir_1200", mode="walk", walk_kind="direct", distance_meters=1200.0, duration_minutes=15.0)
    # 2) Access violation: 2000m > 1800m (even though total 2000m <= 2200m)
    SG.add_edge("u_home", "s1", key="acc_2000", mode="walk", walk_kind="access", distance_meters=2000.0, duration_minutes=25.0)
    SG.add_edge("s1", "s2", key="bus_1", route_id="r1", mode="danfo", distance_meters=3000.0, duration_minutes=12.0, fare_estimate=200.0, frequency_minutes=8)
    # 3) Transfer violation: single 1200m > 1100m (even though total 1200m <= 2200m)
    SG.add_edge("s2", "s3", key="xfer_1200", mode="walk", walk_kind="transfer", distance_meters=1200.0, duration_minutes=15.0)
    SG.add_edge("s3", "s4", key="bus_2", route_id="r2", mode="danfo", distance_meters=3000.0, duration_minutes=12.0, fare_estimate=200.0, frequency_minutes=8)
    # 4) Egress violation: 2000m > 1800m (even though total 2000m <= 2200m)
    SG.add_edge("s2", "u_dest", key="egr_2000", mode="walk", walk_kind="egress", distance_meters=2000.0, duration_minutes=25.0)
    # 5) Total violation: 1500m access + 1000m egress = 2500m > 2200m (each leg <= 1800m)
    SG.add_edge("u_home", "s1", key="acc_1500", mode="walk", walk_kind="access", distance_meters=1500.0, duration_minutes=19.0)
    SG.add_edge("s2", "u_dest", key="egr_1000", mode="walk", walk_kind="egress", distance_meters=1000.0, duration_minutes=13.0)
    # Control valid path: 600m access + bus + 500m egress = 1100m total
    SG.add_edge("u_home", "s1", key="acc_600", mode="walk", walk_kind="access", distance_meters=600.0, duration_minutes=8.0)
    SG.add_edge("s2", "u_dest", key="egr_500", mode="walk", walk_kind="egress", distance_meters=500.0, duration_minutes=6.0)

    scorer = RouteScoringEngine(SG)
    prefs = RoutingPreferences()
    assert scorer.score_and_rank_paths([[("u_home", "u_dest", "dir_1200")]], prefs) == []
    assert scorer.score_and_rank_paths([[("u_home", "s1", "acc_2000"), ("s1", "s2", "bus_1")]], prefs) == []
    assert scorer.score_and_rank_paths(
        [[("s1", "s2", "bus_1"), ("s2", "s3", "xfer_1200"), ("s3", "s4", "bus_2")]], prefs
    ) == []
    assert scorer.score_and_rank_paths([[("s1", "s2", "bus_1"), ("s2", "u_dest", "egr_2000")]], prefs) == []
    assert scorer.score_and_rank_paths(
        [[("u_home", "s1", "acc_1500"), ("s1", "s2", "bus_1"), ("s2", "u_dest", "egr_1000")]], prefs
    ) == []

    valid_scored = scorer.score_and_rank_paths(
        [[("u_home", "s1", "acc_600"), ("s1", "s2", "bus_1"), ("s2", "u_dest", "egr_500")]], prefs
    )
    assert len(valid_scored) == 1
    assert valid_scored[0][2]["walk_distance_meters"] == 1100


def test_max_transfers_enforced_with_parallel_multidigraph_edges(
    client, db_session, tmp_path, monkeypatch
):
    """
    [Baseline DB + GraphML]
    Verifies max_transfers is enforced accurately on MultiDiGraph corridors with parallel edges:
    - Ikorodu -> TBS with max_transfers=0 keeps direct BRT-1 across Costain->CMS->TBS parallel edges.
    - Ikeja -> VI with max_transfers=0 has no direct 0-transfer corridor (returns no_connecting_route),
      while max_transfers=1 returns valid itineraries all having transfers <= 1.
    """
    _, provider = _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)
    try:
        # 1. Ikorodu -> TBS has a direct 0-transfer BRT-1 spanning parallel Costain->CMS and CMS->TBS edges
        resp_direct = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.6194,
                "origin_lng": 3.5105,
                "origin_bus_stop_id": "lag-ikorodu",
                "destination_id": "lag-tbs",
                "departure_time": DAYTIME_WAT,
                "preferences": {"max_transfers": 0},
            },
        )
        assert resp_direct.status_code == 200
        body_direct = resp_direct.json()
        assert body_direct["success"] is True
        assert len(body_direct["data"]["journeys"]) >= 1
        for j in body_direct["data"]["journeys"]:
            assert j["number_of_transfers"] == 0
            assert len(j["legs"]) == 1
            assert j["legs"][0]["route_id"] == "brt-ikorodu-cms"

        # 2. Ikeja -> VI with max_transfers=0 -> no 0-transfer route exists on baseline
        resp_zero = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.6018,
                "origin_lng": 3.3515,
                "origin_bus_stop_id": "lag-ikeja",
                "destination_id": "lag-vi",
                "departure_time": DAYTIME_WAT,
                "preferences": {"max_transfers": 0},
            },
        )
        assert resp_zero.status_code == 200
        assert resp_zero.json()["success"] is False
        assert resp_zero.json()["data"]["empty_reason"] == "no_connecting_route"

        # 3. Ikeja -> VI with max_transfers=2 -> every returned journey strictly obeys transfers <= 2
        resp_two = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.6018,
                "origin_lng": 3.3515,
                "origin_bus_stop_id": "lag-ikeja",
                "destination_id": "lag-vi",
                "departure_time": DAYTIME_WAT,
                "preferences": {"max_transfers": 2},
            },
        )
        assert resp_two.status_code == 200
        body_two = resp_two.json()
        assert body_two["success"] is True
        assert len(body_two["data"]["journeys"]) >= 1
        assert all(j["number_of_transfers"] <= 2 for j in body_two["data"]["journeys"])
    finally:
        provider.clear()


def test_missing_fare_estimate_sentinel_uses_fare_estimator_in_dijkstra_under_prefer_cheapest():
    """
    [Synthetic fixture — baseline edges all carry explicit fares]
    Verifies fare_estimate == -1.0 (or None) is NEVER treated as ₦0 inside Dijkstra under
    prefer_cheapest=True; Dijkstra uses FareEstimator identically to evaluate_path_metrics().
    """
    G = nx.MultiDiGraph()
    G.add_node("x", name="Stop X", lat=6.50, lng=3.30, type="stop")
    G.add_node("y", name="Stop Y", lat=6.63, lng=3.30, type="stop")

    # Unpriced 15km BRT (20 min, fare_estimate=-1.0 -> FareEstimator = ₦450 -> Dijkstra cost 24 + 18 = 42)
    G.add_edge(
        "x",
        "y",
        key="brt_unpriced",
        route_id="r_brt_unpriced",
        mode="brt",
        distance_meters=15000.0,
        duration_minutes=20.0,
        fare_estimate=-1.0,
        frequency_minutes=8,
    )
    # Explicitly priced 15km Danfo (22 min, ₦200 -> Dijkstra cost 26 + 8 = 34 < 42)
    G.add_edge(
        "x",
        "y",
        key="danfo_priced",
        route_id="r_danfo_priced",
        mode="danfo",
        distance_meters=15000.0,
        duration_minutes=22.0,
        fare_estimate=200.0,
        frequency_minutes=8,
    )

    cheap_prefs = RoutingPreferences(prefer_cheapest=True, prefer_fastest=False)
    gen = RouteGenerationEngine(G)
    # Request k=1: if Dijkstra wrongly treated -1.0 as ₦0, brt_unpriced (24.0) would beat danfo_priced (34.0)!
    top_only = gen.generate_candidates(
        origin_lat=6.50,
        origin_lng=3.30,
        origin_stop_id="x",
        dest_stop_id="y",
        departure_time=DAYTIME_DT,
        preferences=cheap_prefs,
        k=1,
    )
    assert len(top_only) == 1
    assert top_only[0] == [("x", "y", "danfo_priced")]


def test_post_scoring_empty_journey_guard_returns_failure_not_empty_success(
    client, db_session, tmp_path, monkeypatch
):
    """
    [Baseline DB + GraphML]
    If candidate_paths is non-empty but post-scoring filtering yields 0 journeys,
    both /routing/generate and /routing/reroute return success=False and empty_reason='no_connecting_route'.
    """
    from app.services.routing import scoring as scoring_mod

    _, provider = _seed_and_activate_lagos_graph(db_session, tmp_path, monkeypatch)
    try:
        monkeypatch.setattr(scoring_mod.RouteScoringEngine, "score_and_rank_paths", lambda self, paths, prefs: [])

        r_gen = client.post(
            "/api/v1/routing/generate",
            json={
                "origin_lat": 6.4531,
                "origin_lng": 3.3889,
                "origin_bus_stop_id": "lag-cms",
                "destination_id": "lag-tbs",
                "departure_time": DAYTIME_WAT,
            },
        )
        assert r_gen.status_code == 200
        b_gen = r_gen.json()
        assert b_gen["success"] is False
        assert b_gen["data"]["journeys"] == []
        assert b_gen["data"]["empty_reason"] == "no_connecting_route"

        r_reroute = client.post(
            "/api/v1/routing/reroute",
            json={
                "current_lat": 6.5095,
                "current_lng": 3.3711,
                "destination_id": "lag-vi",
                "previous_journey_id": "prev-guard",
                "departure_time": DAYTIME_WAT,
            },
        )
        assert r_reroute.status_code == 200
        b_reroute = r_reroute.json()
        assert b_reroute["success"] is False
        assert b_reroute["data"]["journeys"] == []
        assert b_reroute["data"]["empty_reason"] == "no_connecting_route"
    finally:
        provider.clear()


def test_parent_chain_cycle_detection_blocks_two_hop_boomerang_above_5000_nodes():
    """
    [Synthetic fixture — tests scaling beyond 5,000 nodes]
    Verifies reliable parent-chain cycle detection prevents A -> B -> A boomerang loops
    even when the graph has > 5,000 nodes (no size-based shortcut).
    """
    G = nx.MultiDiGraph()
    for i in range(5100):
        G.add_node(f"n_{i}", name=f"Stop {i}", lat=6.50 + i * 0.00001, lng=3.30, type="stop")

    # Custom destination is 1,500m from n_0 (require_transit=True), connected via n_0 only.
    # n_0 <-> n_1 has a transit edge, creating a tempting n_0 -> n_1 -> n_0 -> custom_dest boomerang!
    G.add_node("dest_custom", name="Far Custom Dest", lat=6.5135, lng=3.30, type="Custom")
    G.add_edge("n_0", "n_1", key="t_out", route_id="r1", mode="keke", distance_meters=800.0, duration_minutes=4.0, fare_estimate=100.0)
    G.add_edge("n_1", "n_0", key="t_back", route_id="r1", mode="keke", distance_meters=800.0, duration_minutes=4.0, fare_estimate=100.0)
    G.add_edge("n_0", "dest_custom", key="egr", mode="walk", walk_kind="egress", distance_meters=1500.0, duration_minutes=19.0, fare_estimate=0.0)

    gen = RouteGenerationEngine(G)
    path = gen._time_dependent_dijkstra(
        start_node="n_0",
        end_node="dest_custom",
        departure_time=DAYTIME_DT,
        preferences=RoutingPreferences(),
        policy=WalkingPolicy.from_settings(),
        require_transit=True,
    )
    assert path is None

