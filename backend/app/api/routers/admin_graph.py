import json
import networkx as nx
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import require_admin_api_key
from app.services.pipeline.adapters import (
    CustomJSONAdapter,
    CustomCSVAdapter,
    GTFSAdapter,
    CuratedRecordsAdapter,
    OSMLagosTransitAdapter,
    CommunityFeedAdapter,
)
from app.services.pipeline.importer import TransitImporter
from app.services.pipeline.lagos_corridors import LAGOS_CURATED_BASELINE
from app.services.pipeline.road_geometry import RoadGeometryEnricher
from app.services.graph.builder import TransitGraphBuilder
from app.services.graph.quality import GraphQualityAssessor
from app.services.routing.graph_provider import get_graph_provider, load_graphml_multidigraph
from app.models.graph import GraphSnapshot

router = APIRouter(tags=["Admin Graph"], dependencies=[Depends(require_admin_api_key)])


class ImportRequest(BaseModel):
    file_content: str
    source_name: str = "custom_json"
    format: str = "json"  # json, csv, gtfs, curated, osm, community


class BuildGraphRequest(BaseModel):
    source_name: str = "rydr_curated_lagos_v1"


@router.get("/snapshots")
def list_graph_snapshots(db: Session = Depends(get_db)):
    snapshots = db.query(GraphSnapshot).order_by(GraphSnapshot.created_at.desc()).all()
    return {
        "success": True,
        "data": [
            {
                "id": s.id,
                "createdAt": s.created_at.isoformat() if s.created_at else None,
                "status": s.status,
                "checksum": s.checksum,
                "topologyVersion": s.topology_version,
                "temporalVersion": s.temporal_version,
                "sourceTransitDataset": s.source_transit_dataset,
                "graphStatistics": s.graph_statistics or {},
                "serializedArtifactPath": s.serialized_artifact_path,
            }
            for s in snapshots
        ],
    }


@router.post("/import")
def import_transit_data(req: ImportRequest, db: Session = Depends(get_db)):
    fmt = req.format.lower().strip()
    if fmt == "csv":
        adapter = CustomCSVAdapter()
    elif fmt == "gtfs":
        adapter = GTFSAdapter()
    elif fmt == "curated":
        adapter = CuratedRecordsAdapter()
    elif fmt == "osm":
        adapter = OSMLagosTransitAdapter()
    elif fmt == "community":
        adapter = CommunityFeedAdapter()
    else:
        adapter = CustomJSONAdapter()

    importer = TransitImporter(db, adapter)
    report = importer.import_data_with_report(req.file_content, req.source_name)
    if not report.get("success"):
        raise HTTPException(status_code=400, detail=report.get("error", "Import failed."))
    return {"success": True, "message": "Data imported to Transit Knowledge Layer.", "report": report}


@router.post("/seed-lagos")
def seed_curated_lagos_baseline(auto_build_and_activate: bool = True, db: Session = Depends(get_db)):
    """
    Imports Rydr's curated 24-hub Lagos State baseline dataset with explicit provenance
    (`estimated` / `model_estimate`), and optionally builds and activates a routing snapshot.
    """
    importer = TransitImporter(db, CuratedRecordsAdapter())
    report = importer.import_data_with_report(json.dumps(LAGOS_CURATED_BASELINE), "rydr_curated_lagos_v1")
    if not report.get("success"):
        raise HTTPException(status_code=500, detail=report.get("error", "Failed to seed Lagos baseline."))

    snapshot_id = None
    if auto_build_and_activate:
        builder = TransitGraphBuilder(db)
        snapshot = builder.build_and_snapshot("rydr_curated_lagos_v1")
        snapshot_id = snapshot.id

        G = load_graphml_multidigraph(snapshot.serialized_artifact_path)
        quality = GraphQualityAssessor.assess_graph(G)
        if quality["status"] == "INVALID":
            raise HTTPException(status_code=400, detail=f"Built graph invalid: {quality.get('reason')}")

        db.query(GraphSnapshot).filter(GraphSnapshot.status == "Active").update({"status": "Archived"})
        snapshot.status = "Active"
        db.commit()

        get_graph_provider().load_snapshot(snapshot)

    return {
        "success": True,
        "message": "Curated Lagos baseline ingested successfully.",
        "import_report": report,
        "activated_snapshot_id": snapshot_id,
    }


@router.post("/enrich-geometries")
def enrich_edge_road_geometries(
    auto_build_and_activate: bool = True,
    overwrite_approx: bool = False,
    max_requests: int = 100,
    db: Session = Depends(get_db),
):
    """
    One-time / admin-only road-geometry enrichment using HeiGIT OpenRouteService.
    Caches OSM road-aligned polylines (`osm_road_approx`) into `edges` so runtime
    routing never makes external API calls, and optionally rebuilds & activates a snapshot.
    """
    enricher = RoadGeometryEnricher(db)
    report = enricher.enrich_active_edges(
        overwrite_approx=overwrite_approx,
        max_requests=max(1, min(int(max_requests), 200)),
    )
    if not report.get("success"):
        raise HTTPException(status_code=503, detail=report.get("error", "Road geometry enrichment failed."))

    snapshot_id = None
    if auto_build_and_activate and report.get("edges_enriched", 0) > 0:
        builder = TransitGraphBuilder(db)
        snapshot = builder.build_and_snapshot("rydr_curated_lagos_v1_enriched")
        snapshot_id = snapshot.id

        G = load_graphml_multidigraph(snapshot.serialized_artifact_path)
        quality = GraphQualityAssessor.assess_graph(G)
        if quality["status"] == "INVALID":
            raise HTTPException(status_code=400, detail=f"Built graph invalid: {quality.get('reason')}")

        db.query(GraphSnapshot).filter(GraphSnapshot.status == "Active").update({"status": "Archived"})
        snapshot.status = "Active"
        db.commit()
        get_graph_provider().load_snapshot(snapshot)

    return {
        "success": True,
        "message": "Road geometry enrichment finished.",
        "enrichment_report": report,
        "activated_snapshot_id": snapshot_id,
    }


@router.post("/build")
def build_routing_graph(source_name: Optional[str] = None, body: Optional[BuildGraphRequest] = None, db: Session = Depends(get_db)):
    dataset = source_name or (body.source_name if body else "rydr_transit_db")
    builder = TransitGraphBuilder(db)
    snapshot = builder.build_and_snapshot(dataset)
    return {
        "success": True,
        "message": "Graph compiled into draft snapshot.",
        "snapshot_id": snapshot.id,
        "snapshot": {
            "id": snapshot.id,
            "createdAt": snapshot.created_at.isoformat() if snapshot.created_at else None,
            "status": snapshot.status,
            "topologyVersion": snapshot.topology_version,
            "temporalVersion": snapshot.temporal_version,
            "graphStatistics": snapshot.graph_statistics,
        },
    }


@router.post("/activate/{snapshot_id}")
def activate_graph_snapshot(snapshot_id: str, db: Session = Depends(get_db)):
    snapshot = db.query(GraphSnapshot).filter(GraphSnapshot.id == snapshot_id).first()
    if not snapshot:
        raise HTTPException(status_code=404, detail="Snapshot not found")

    try:
        G = load_graphml_multidigraph(snapshot.serialized_artifact_path)
        quality = GraphQualityAssessor.assess_graph(G)

        if quality["status"] == "INVALID":
            raise HTTPException(status_code=400, detail=f"Graph validation failed: {quality.get('reason')}")

        db.query(GraphSnapshot).filter(GraphSnapshot.status == "Active").update({"status": "Archived"})
        snapshot.status = "Active"
        db.commit()

        provider = get_graph_provider()
        provider.load_snapshot(snapshot)

        return {
            "success": True,
            "message": f"Snapshot {snapshot_id} activated and hot-reloaded successfully.",
            "quality": quality,
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/health")
def get_graph_health(db: Session = Depends(get_db)):
    provider = get_graph_provider()
    if not provider.has_graph():
        provider.load_active_graph(db)

    active_version = provider.get_active_version()
    try:
        graph = provider.get_graph()
        stats = {
            "node_count": graph.number_of_nodes(),
            "edge_count": graph.number_of_edges(),
            "active_version": active_version,
            "density": round(nx.density(graph), 6) if graph.number_of_nodes() > 1 else 0.0,
            "connected_components": nx.number_weakly_connected_components(graph) if graph.number_of_nodes() > 0 else 0,
        }
        return {"status": "healthy", "stats": stats}
    except ValueError:
        return {"status": "unhealthy", "reason": "No active graph loaded", "stats": {"node_count": 0, "edge_count": 0}}


@router.get("/quality")
def get_data_quality_report(db: Session = Depends(get_db)):
    return {"success": True, "data": GraphQualityAssessor.assess_database_quality(db)}
