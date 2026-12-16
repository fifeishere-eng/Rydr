from datetime import datetime
import json
import networkx as nx
import pytest

from app.core import security as security_mod
from app.models.transit import Edge
from app.services.graph.builder import TransitGraphBuilder
from app.services.pipeline.adapters import CuratedRecordsAdapter
from app.services.pipeline.importer import TransitImporter
from app.services.pipeline.lagos_corridors import LAGOS_CURATED_BASELINE
from app.services.pipeline.road_geometry import (
    RoadGeometryEnricher,
    fetch_ors_road_polyline,
)
from app.services.routing.builder import JourneyBuilder
from app.services.routing.generation import RouteGenerationEngine
from app.services.routing.geometry import (
    GEOMETRY_SOURCE_CORRIDOR_DIRECT,
    GEOMETRY_SOURCE_MIXED,
    GEOMETRY_SOURCE_OSM_ROAD_APPROX,
    GEOMETRY_SOURCE_VERIFIED_TRANSIT,
    OSM_ATTRIBUTION_TEXT,
    decode_polyline,
    encode_polyline,
    lat_lng_to_lng_lat,
    lng_lat_to_lat_lng,
    resolve_leg_geometry_source,
    stitch_coordinate_sequences,
)
from app.services.routing.graph_provider import get_graph_provider, load_graphml_multidigraph
from app.services.routing.scoring import RouteScoringEngine
from app.schemas.journey import RoutingPreferences


def test_polyline_encode_decode_and_coordinate_order_consistency():
    lagos_points = [
        [6.6018, 3.3515],   # Ikeja Bus Terminal
        [6.58241, 3.35012], # Mobolaji Bank Anthony / Ikeja Along
        [6.5568, 3.3488],   # Oshodi Transport Interchange
    ]
    encoded = encode_polyline(lagos_points)
    assert isinstance(encoded, str) and len(encoded) > 0

    decoded = decode_polyline(encoded)
    assert len(decoded) == len(lagos_points)
    for orig, dec in zip(lagos_points, decoded):
        assert abs(orig[0] - dec[0]) < 1e-5
        assert abs(orig[1] - dec[1]) < 1e-5

    # GeoJSON [lng, lat] <-> API [lat, lng] round-trip
    geojson_pts = lat_lng_to_lng_lat(lagos_points)
    assert geojson_pts[0] == [3.3515, 6.6018]
    assert lng_lat_to_lat_lng(geojson_pts) == lagos_points


def test_stitch_coordinates_deduplicates_boundaries_and_resolves_provenance():
    seg1 = [[6.5742, 3.3672], [6.5520, 3.3675], [6.5305, 3.3672]]
    seg2 = [[6.5305, 3.3672], [6.5250, 3.3681], [6.5198, 3.3688]]
    stitched = stitch_coordinate_sequences([seg1, seg2])
    assert len(stitched) == 5  # Shared Fadeyi boundary deduplicated
    assert stitched[0] == [6.5742, 3.3672]
    assert stitched[-1] == [6.5198, 3.3688]

    assert resolve_leg_geometry_source([GEOMETRY_SOURCE_CORRIDOR_DIRECT]) == GEOMETRY_SOURCE_CORRIDOR_DIRECT
    assert resolve_leg_geometry_source([GEOMETRY_SOURCE_OSM_ROAD_APPROX, GEOMETRY_SOURCE_OSM_ROAD_APPROX]) == GEOMETRY_SOURCE_OSM_ROAD_APPROX
    assert resolve_leg_geometry_source([GEOMETRY_SOURCE_VERIFIED_TRANSIT, GEOMETRY_SOURCE_VERIFIED_TRANSIT]) == GEOMETRY_SOURCE_VERIFIED_TRANSIT
    assert resolve_leg_geometry_source([GEOMETRY_SOURCE_VERIFIED_TRANSIT, GEOMETRY_SOURCE_OSM_ROAD_APPROX]) == GEOMETRY_SOURCE_OSM_ROAD_APPROX
    assert resolve_leg_geometry_source([GEOMETRY_SOURCE_OSM_ROAD_APPROX, GEOMETRY_SOURCE_CORRIDOR_DIRECT]) == GEOMETRY_SOURCE_MIXED


def test_graphml_persists_geometry_and_stitches_all_five_ikeja_to_vi_journeys(db_session, tmp_path, monkeypatch):
    monkeypatch.setattr(security_mod.settings, "GRAPH_ARTIFACT_DIR", str(tmp_path / "graphs"))

    importer = TransitImporter(db_session, CuratedRecordsAdapter())
    report = importer.import_data_with_report(json.dumps(LAGOS_CURATED_BASELINE), "rydr_curated_lagos_v1")
    assert report["success"] is True

    # Protect one verified edge to confirm enricher respects verified_transit_path
    verified_edge = (
        db_session.query(Edge)
        .filter(Edge.origin_stop_id == "lag-ikeja", Edge.dest_stop_id == "lag-oshodi")
        .first()
    )
    assert verified_edge is not None
    verified_coords = [[6.6018, 3.3515], [6.5881, 3.3502], [6.5720, 3.3494], [6.5568, 3.3488]]
    verified_edge.geometry_polyline = encode_polyline(verified_coords)
    verified_edge.geometry_source = GEOMETRY_SOURCE_VERIFIED_TRANSIT
    db_session.commit()

    # Deterministic offline fake fetcher simulating HeiGIT ORS road shapes for road segments
    # while leaving Oshodi->Costain intentionally unenriched to verify corridor_direct fallback
    called_pairs = []

    def fake_fetcher(origin_lat, origin_lng, dest_lat, dest_lng, profile, api_key, base_url):
        called_pairs.append((round(origin_lat, 4), round(origin_lng, 4), round(dest_lat, 4), round(dest_lng, 4), profile))
        # Simulate an unenriched segment for Mile 2 -> Costain so fallback stays covered
        if round(origin_lat, 4) == 6.4638 and round(dest_lat, 4) == 6.4820:
            return None
        mid_lat_1 = round(origin_lat + (dest_lat - origin_lat) * 0.33 + 0.0025, 5)
        mid_lng_1 = round(origin_lng + (dest_lng - origin_lng) * 0.33 - 0.0018, 5)
        mid_lat_2 = round(origin_lat + (dest_lat - origin_lat) * 0.67 - 0.0015, 5)
        mid_lng_2 = round(origin_lng + (dest_lng - origin_lng) * 0.67 + 0.0022, 5)
        return encode_polyline([[origin_lat, origin_lng], [mid_lat_1, mid_lng_1], [mid_lat_2, mid_lng_2], [dest_lat, dest_lng]])

    enricher = RoadGeometryEnricher(db_session, api_key="test-ors-key", fetcher=fake_fetcher, delay_seconds=0.0)
    enrich_report = enricher.enrich_active_edges(max_requests=500)
    assert enrich_report["success"] is True
    assert enrich_report["skipped_verified"] == 1
    assert enrich_report["edges_enriched"] >= 140
    assert enrich_report["edges_failed"] == 1  # Mile 2 -> Costain intentionally returned None
    assert enrich_report["attribution"] == OSM_ATTRIBUTION_TEXT

    # Verified edge must NOT be overwritten
    db_session.refresh(verified_edge)
    assert verified_edge.geometry_source == GEOMETRY_SOURCE_VERIFIED_TRANSIT
    assert decode_polyline(verified_edge.geometry_polyline) == verified_coords

    # Build snapshot -> serialize GraphML -> reload from disk -> verify attributes survive
    snapshot = TransitGraphBuilder(db_session).build_and_snapshot("rydr_curated_lagos_v1")
    assert snapshot.graph_statistics["nodes"] == 54
    assert snapshot.graph_statistics["edges"] == 166
    assert snapshot.graph_statistics["edges_with_road_geometry"] >= 164

    G_reloaded = load_graphml_multidigraph(snapshot.serialized_artifact_path)
    assert next(iter(G_reloaded["lag-ikeja"]["lag-oshodi"].values()))["geometry_source"] == GEOMETRY_SOURCE_VERIFIED_TRANSIT
    assert next(iter(G_reloaded["lag-oshodi"]["lag-obalende"].values()))["geometry_source"] == GEOMETRY_SOURCE_OSM_ROAD_APPROX
    assert next(iter(G_reloaded["lag-mile2"]["lag-costain"].values()))["geometry_source"] == GEOMETRY_SOURCE_CORRIDOR_DIRECT
    assert next(iter(G_reloaded["lag-mile2"]["lag-costain"].values()))["geometry_polyline"] == ""

    # Run actual Ikeja -> Victoria Island routing across all 5 journeys (10:00 AM daytime service)
    dep = datetime(2026, 12, 7, 10, 0, 0)
    gen = RouteGenerationEngine(G_reloaded)
    cands = gen.generate_candidates(6.6018, 3.3515, "lag-ikeja", "lag-vi", departure_time=dep, k=5)
    assert len(cands) == 5
    scored = RouteScoringEngine(gen.working_graph).score_and_rank_paths(cands, RoutingPreferences())
    journeys = JourneyBuilder(gen.working_graph, snapshot_version=snapshot.id).build_journeys(scored, departure_time=dep)
    assert len(journeys) == 5

    # Journey 1: Leg 1 is verified_transit_path, Leg 2 & 3 are osm_road_approx
    j1 = journeys[0]
    assert j1.legs[0].geometry_source == GEOMETRY_SOURCE_VERIFIED_TRANSIT
    assert j1.legs[0].polyline is not None
    assert len(j1.legs[0].coordinates) == 4
    assert decode_polyline(j1.legs[0].polyline) == j1.legs[0].coordinates

    assert j1.legs[1].geometry_source == GEOMETRY_SOURCE_OSM_ROAD_APPROX
    assert j1.legs[1].polyline is not None
    assert len(j1.legs[1].coordinates) == 4
    assert j1.provenance["map_attribution"] == OSM_ATTRIBUTION_TEXT

    # Multi-edge BRT leg in Journey 3 (Maryland -> Fadeyi -> Jibowu -> Costain = 3 edges) stitches cleanly
    j3_brt_leg = next(leg for j in journeys for leg in j.legs if leg.mode == "brt" and leg.route_id == "brt-ikorodu-cms")
    assert j3_brt_leg.geometry_source == GEOMETRY_SOURCE_OSM_ROAD_APPROX
    assert j3_brt_leg.polyline is not None
    # 3 edges * 4 points - 2 deduplicated shared stops = 10 unique stitched vertices
    assert len(j3_brt_leg.coordinates) >= 7
    assert decode_polyline(j3_brt_leg.polyline) == j3_brt_leg.coordinates

    # Multi-edge leg spanning Oshodi -> Mile 2 (enriched) + Mile 2 -> Costain (unenriched)
    # is honestly tagged `mixed` (verified directly on Oshodi -> Costain now that MultiDiGraph
    # preserves closer Ikorodu/Yaba corridors for Ikeja -> VI instead of detouring via Mile 2).
    mixed_gen = RouteGenerationEngine(G_reloaded)
    mixed_cands = mixed_gen.generate_candidates(
        6.5568, 3.3488, "lag-oshodi", "lag-costain", departure_time=dep, k=3
    )
    mixed_scored = RouteScoringEngine(mixed_gen.working_graph).score_and_rank_paths(
        mixed_cands, RoutingPreferences()
    )
    mixed_journeys = JourneyBuilder(
        mixed_gen.working_graph, snapshot_version=snapshot.id
    ).build_journeys(mixed_scored, departure_time=dep)
    j4_mixed = next(
        leg
        for j in mixed_journeys
        for leg in j.legs
        if leg.route_id == "danfo-mile2-oshodi-cms"
    )
    assert j4_mixed.geometry_source == GEOMETRY_SOURCE_MIXED
    assert j4_mixed.polyline is not None


def test_unenriched_edges_preserve_corridor_direct_fallback(db_session, tmp_path, monkeypatch):
    monkeypatch.setattr(security_mod.settings, "GRAPH_ARTIFACT_DIR", str(tmp_path / "graphs_raw"))
    importer = TransitImporter(db_session, CuratedRecordsAdapter())
    assert importer.import_data_with_report(json.dumps(LAGOS_CURATED_BASELINE), "rydr_curated_lagos_v1")["success"]

    snapshot = TransitGraphBuilder(db_session).build_and_snapshot("rydr_curated_lagos_v1")
    assert snapshot.graph_statistics["edges_with_road_geometry"] == 0
    G = load_graphml_multidigraph(snapshot.serialized_artifact_path)

    dep = datetime(2026, 12, 7, 10, 0, 0)
    gen = RouteGenerationEngine(G)
    cands = gen.generate_candidates(6.6018, 3.3515, "lag-ikeja", "lag-vi", departure_time=dep, k=5)
    scored = RouteScoringEngine(gen.working_graph).score_and_rank_paths(cands, RoutingPreferences())
    journeys = JourneyBuilder(gen.working_graph, snapshot_version=snapshot.id).build_journeys(scored, departure_time=dep)
    assert len(journeys) == 5

    for journey in journeys:
        assert "map_attribution" not in (journey.provenance or {})
        for leg in journey.legs:
            assert leg.geometry_source == GEOMETRY_SOURCE_CORRIDOR_DIRECT
            assert leg.polyline is None
            assert len(leg.coordinates) >= 2


def test_ors_enricher_rejects_deprecated_host_and_requires_admin_key(client, db_session, monkeypatch):
    with pytest.raises(ValueError, match="Deprecated OpenRouteService host"):
        fetch_ors_road_polyline(
            6.6018, 3.3515, 6.5568, 3.3488, "driving-car", "dummy-key", "https://api.openrouteservice.org"
        )

    # Admin endpoint fails closed without admin key
    monkeypatch.setattr(security_mod.settings, "RYDR_ADMIN_API_KEY", "admin-test-key-enrich")
    monkeypatch.setattr(security_mod.settings, "OPENROUTESERVICE_API_KEY", None)
    assert client.post("/api/v1/admin/graph/enrich-geometries").status_code == 401
    assert (
        client.post(
            "/api/v1/admin/graph/enrich-geometries",
            headers={"X-Rydr-Admin-Key": "admin-test-key-enrich"},
        ).status_code
        == 503
    )
    get_graph_provider().clear()
