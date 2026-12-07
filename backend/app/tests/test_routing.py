import json
from datetime import datetime
import networkx as nx

from app.core import security as security_mod
from app.services.routing.generation import RouteGenerationEngine
from app.services.routing.scoring import RouteScoringEngine
from app.services.routing.builder import JourneyBuilder
from app.services.routing.estimators import ETAEstimator, FareEstimator
from app.services.routing.graph_provider import get_graph_provider
from app.services.pipeline.adapters import CuratedRecordsAdapter
from app.services.pipeline.importer import TransitImporter
from app.services.pipeline.lagos_corridors import LAGOS_CURATED_BASELINE
from app.services.graph.builder import TransitGraphBuilder
from app.schemas.journey import RoutingPreferences


def _build_lagos_fixture_graph() -> nx.DiGraph:
    """Clean public graph fixture for isolated routing unit tests (replaces obsolete private helper)."""
    G = nx.DiGraph()
    stops = [
        ("lag-oshodi", "Oshodi Transport Interchange", 6.5568, 3.3488),
        ("lag-yaba", "Yaba Bus Terminal", 6.5095, 3.3711),
        ("lag-cms", "CMS Bus Terminal", 6.4531, 3.3889),
        ("lag-obalende", "Obalende Bus Park", 6.4494, 3.4126),
        ("lag-lekki1", "Lekki Phase 1", 6.4474, 3.4723),
    ]
    for sid, name, lat, lng in stops:
        G.add_node(sid, name=name, lat=lat, lng=lng, type="terminal")

    # Fast BRT/Bus corridor
    G.add_edge("lag-oshodi", "lag-obalende", route_id="bus-fast", route_name="Oshodi-Lekki Express", operator="LBSL", mode="brt", distance_meters=14000, duration_minutes=22, weight=22, fare_estimate=500.0, fare_type="model_estimate", frequency_minutes=10, calendar_id="daily", operating_hours_start="05:30", operating_hours_end="22:00", confidence_score=0.9)
    G.add_edge("lag-obalende", "lag-lekki1", route_id="bus-fast", route_name="Oshodi-Lekki Express", operator="LBSL", mode="brt", distance_meters=7500, duration_minutes=15, weight=15, fare_estimate=350.0, fare_type="model_estimate", frequency_minutes=10, calendar_id="daily", operating_hours_start="05:30", operating_hours_end="22:00", confidence_score=0.9)

    # Cheaper Danfo multi-leg alternative
    G.add_edge("lag-oshodi", "lag-yaba", route_id="danfo-1", route_name="Oshodi-Yaba Danfo", operator="NURTW", mode="danfo", distance_meters=6500, duration_minutes=20, weight=20, fare_estimate=200.0, fare_type="model_estimate", frequency_minutes=8, calendar_id="daily", operating_hours_start="05:00", operating_hours_end="23:00", confidence_score=0.78)
    G.add_edge("lag-yaba", "lag-cms", route_id="danfo-2", route_name="Yaba-CMS Danfo", operator="NURTW", mode="danfo", distance_meters=7000, duration_minutes=22, weight=22, fare_estimate=200.0, fare_type="model_estimate", frequency_minutes=8, calendar_id="daily", operating_hours_start="05:00", operating_hours_end="23:00", confidence_score=0.78)
    G.add_edge("lag-cms", "lag-lekki1", route_id="danfo-3", route_name="CMS-Lekki Danfo", operator="NURTW", mode="danfo", distance_meters=9500, duration_minutes=25, weight=25, fare_estimate=250.0, fare_type="model_estimate", frequency_minutes=8, calendar_id="daily", operating_hours_start="05:00", operating_hours_end="23:00", confidence_score=0.78)
    return G


def test_eta_estimator():
    assert ETAEstimator.estimate_minutes("bus", 5000) == 20
    assert ETAEstimator.estimate_minutes("brt", 10000) == 24


def test_fare_estimator():
    assert FareEstimator.estimate_fare("brt", 10000) == 300.0
    assert FareEstimator.estimate_fare("walk", 500) == 0.0


def test_routing_engine_alternatives_and_builder():
    G = _build_lagos_fixture_graph()
    gen = RouteGenerationEngine(G)
    midday = datetime(2026, 12, 4, 12, 0, 0)

    candidates = gen.generate_candidates(
        origin_lat=6.5568,
        origin_lng=3.3488,
        origin_stop_id="lag-oshodi",
        dest_stop_id="lag-lekki1",
        departure_time=midday,
        k=3,
    )
    assert len(candidates) >= 2

    scoring = RouteScoringEngine(G)
    scored_fast = scoring.score_and_rank_paths(candidates, RoutingPreferences(prefer_fastest=True, prefer_cheapest=False))
    scored_cheap = scoring.score_and_rank_paths(candidates, RoutingPreferences(prefer_fastest=False, prefer_cheapest=True))

    assert len(scored_fast) == len(candidates)
    assert scored_fast[0][2]["duration_minutes"] <= scored_fast[-1][2]["duration_minutes"]
    assert scored_cheap[0][2]["total_fare"] <= scored_fast[0][2]["total_fare"]

    builder = JourneyBuilder(G, snapshot_version="snap_test_01")
    journeys = builder.build_journeys(scored_fast, departure_time=midday)
    assert len(journeys) >= 2
    for j in journeys:
        assert j.departure_time
        assert j.arrival_time
        assert j.origin_name
        assert j.destination_name
        assert len(j.legs) >= 1
        assert all(leg.instruction for leg in j.legs)
        assert all(len(leg.coordinates) >= 2 for leg in j.legs)
        # Never produce an unsupported SAFEST badge
        assert all(b.label != "SAFEST" for b in j.badges)

    all_badge_labels = {b.label for j in journeys for b in j.badges}
    assert "FASTEST" in all_badge_labels
    assert "CHEAPEST" in all_badge_labels


def test_routing_and_rerouting_api_with_seeded_lagos_graph(client, db_session, monkeypatch):
    monkeypatch.setattr(security_mod.settings, "RYDR_ADMIN_API_KEY", "test-admin-key-routing")

    # Seed curated Lagos baseline -> build -> activate via real DB + GraphML pipeline
    importer = TransitImporter(db_session, CuratedRecordsAdapter())
    report = importer.import_data_with_report(json.dumps(LAGOS_CURATED_BASELINE), "rydr_curated_lagos_v1")
    assert report["success"] is True

    snapshot = TransitGraphBuilder(db_session).build_and_snapshot("rydr_curated_lagos_v1")
    act = client.post(
        f"/api/v1/admin/graph/activate/{snapshot.id}",
        headers={"X-Rydr-Admin-Key": "test-admin-key-routing"},
    )
    assert act.status_code == 200
    assert get_graph_provider().has_graph() is True

    # Route generation from Ikeja to Victoria Island at 10:00 AM
    gen_resp = client.post(
        "/api/v1/routing/generate",
        json={
            "origin_lat": 6.6018,
            "origin_lng": 3.3515,
            "origin_bus_stop_id": "lag-ikeja",
            "destination_id": "lag-vi",
            "departure_time": "2026-12-04T10:00:00+01:00",
        },
    )
    assert gen_resp.status_code == 200
    body = gen_resp.json()
    assert body["success"] is True
    assert len(body["data"]["journeys"]) >= 1
    first_journey = body["data"]["journeys"][0]
    assert first_journey["graph_snapshot_version"] == snapshot.id

    # Stateless rerouting from Yaba towards Victoria Island
    reroute_resp = client.post(
        "/api/v1/routing/reroute",
        json={
            "current_lat": 6.5095,
            "current_lng": 3.3711,
            "destination_id": "lag-vi",
            "previous_journey_id": first_journey["id"],
            "departure_time": "2026-12-04T10:25:00+01:00",
        },
    )
    assert reroute_resp.status_code == 200
    rbody = reroute_resp.json()
    assert rbody["success"] is True
    assert len(rbody["data"]["journeys"]) >= 1
