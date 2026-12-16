import os
import uuid
import hashlib
import logging
import networkx as nx
from sqlalchemy.orm import Session
from app.models.transit import BusStop, Edge, Route, TransportOperator
from app.models.graph import GraphSnapshot
from app.core.config import settings
from app.services.location_service import extract_coords, haversine_meters
from app.services.routing.geometry import (
    GEOMETRY_SOURCE_CORRIDOR_DIRECT,
    normalize_geometry_source,
)

logger = logging.getLogger(__name__)


class TransitGraphBuilder:
    def __init__(self, db: Session):
        self.db = db

    def build_and_snapshot(self, source_dataset_name: str) -> GraphSnapshot:
        logger.info("Building new graph snapshot from %s", source_dataset_name)

        G = nx.MultiDiGraph()

        # 1. Load active stops with valid coordinates
        stops = self.db.query(BusStop).filter(BusStop.status == "active").all()
        stop_coords = {}
        for stop in stops:
            lat, lng = extract_coords(stop)
            if lat is None or lng is None:
                continue
            stop_coords[stop.id] = (lat, lng)
            G.add_node(
                stop.id,
                name=stop.name,
                lat=float(lat),
                lng=float(lng),
                type=stop.stop_type or "stop",
                administrative_area=stop.administrative_area or "",
                city=stop.city or "Lagos",
                verification_status=stop.verification_status or "unverified",
                confidence_score=float(stop.confidence_score or 0.5),
            )

        # 2. Load active canonical edges joined with Route and TransportOperator
        edge_rows = (
            self.db.query(Edge, Route, TransportOperator)
            .outerjoin(Route, Edge.route_id == Route.id)
            .outerjoin(TransportOperator, Route.operator_id == TransportOperator.id)
            .filter(Edge.status == "active")
            .all()
        )

        valid_edges = []
        for edge, route, operator in edge_rows:
            if edge.origin_stop_id not in G or edge.dest_stop_id not in G:
                continue

            # Canonical duration: base_duration is stored in seconds
            duration_minutes = max(1.0, round(float(edge.base_duration or 60.0) / 60.0, 2))
            distance_meters = float(edge.distance_meters or 0.0)
            if distance_meters <= 0.0:
                o_lat, o_lng = stop_coords[edge.origin_stop_id]
                d_lat, d_lng = stop_coords[edge.dest_stop_id]
                distance_meters = round(haversine_meters(o_lat, o_lng, d_lat, d_lng), 1)

            mode = (edge.transport_type or (route.transport_type if route else "bus")).lower()
            operating_hours_start = route.operating_hours_start if route and route.operating_hours_start else ""
            operating_hours_end = route.operating_hours_end if route and route.operating_hours_end else ""
            frequency_minutes = int(route.frequency_minutes) if route and route.frequency_minutes else 15
            calendar_id = route.calendar_id if route and route.calendar_id else "daily"

            # GraphML requires non-None scalar attributes
            edge_polyline = (edge.geometry_polyline or "").strip()
            edge_geom_source = normalize_geometry_source(edge.geometry_source, has_polyline=bool(edge_polyline))
            edge_key = f"{edge.route_id or 'transfer'}:{mode}:{edge.id}"
            walk_kind = "transfer" if mode == "walk" else ""
            G.add_edge(
                edge.origin_stop_id,
                edge.dest_stop_id,
                key=edge_key,
                id=str(edge.id),
                route_id=str(edge.route_id or ""),
                route_name=str(route.name if route else f"{mode.upper()} corridor"),
                operator=str(operator.name if operator else ""),
                mode=mode,
                walk_kind=walk_kind,
                distance_meters=float(distance_meters),
                duration_minutes=float(duration_minutes),
                weight=float(duration_minutes),
                fare_estimate=float(edge.base_cost) if edge.base_cost is not None else -1.0,
                fare_type=str(edge.fare_type or "model_estimate"),
                confidence_score=float(edge.confidence_score if edge.confidence_score is not None else 0.8),
                verification_status=str(edge.verification_status or "estimated"),
                operating_hours_start=operating_hours_start,
                operating_hours_end=operating_hours_end,
                frequency_minutes=frequency_minutes,
                calendar_id=calendar_id,
                geometry_polyline=edge_polyline,
                geometry_source=edge_geom_source,
            )
            valid_edges.append((edge, route))

        # 3. Compute deterministic topology & temporal checksums
        topology_data = (
            "-".join(sorted(str(s.id) for s in stops if s.id in G))
            + "|"
            + "-".join(
                sorted(
                    f"{e.id}:{e.geometry_source or GEOMETRY_SOURCE_CORRIDOR_DIRECT}:{len(e.geometry_polyline or '')}"
                    for e, _ in valid_edges
                )
            )
        )
        topology_version = f"topo_{hashlib.md5(topology_data.encode('utf-8')).hexdigest()[:10]}"

        temporal_data = "-".join(
            sorted(
                f"{e.id}:{r.operating_hours_start}:{r.operating_hours_end}:{r.frequency_minutes}:{r.calendar_id}"
                for e, r in valid_edges
                if r is not None
            )
        )
        temporal_version = f"temp_{hashlib.md5(temporal_data.encode('utf-8')).hexdigest()[:10]}"
        checksum = hashlib.md5((topology_version + temporal_version).encode("utf-8")).hexdigest()

        # 4. Graph statistics
        edges_with_road_geometry = sum(
            1
            for _, _, _, d in G.edges(keys=True, data=True)
            if (d.get("geometry_polyline") or "").strip()
            and d.get("geometry_source") != GEOMETRY_SOURCE_CORRIDOR_DIRECT
        )
        stats = {
            "nodes": G.number_of_nodes(),
            "edges": G.number_of_edges(),
            "node_count": G.number_of_nodes(),
            "edge_count": G.number_of_edges(),
            "edges_with_road_geometry": edges_with_road_geometry,
            "routes": len({e.route_id for e, _ in valid_edges if e.route_id}),
            "connected_components": nx.number_weakly_connected_components(G) if G.number_of_nodes() > 0 else 0,
            "density": round(nx.density(G), 6) if G.number_of_nodes() > 1 else 0.0,
        }

        # 5. Serialize GraphML artifact safely into configured persistent/local directory
        artifact_dir = settings.graph_artifact_dir
        os.makedirs(artifact_dir, exist_ok=True)
        snapshot_id = f"snap_{uuid.uuid4().hex[:8]}"
        artifact_path = os.path.join(artifact_dir, f"{snapshot_id}.graphml")
        if G.number_of_nodes() > 0:
            tmp_path = os.path.join(artifact_dir, f".{snapshot_id}.{uuid.uuid4().hex[:6]}.tmp")
            try:
                nx.write_graphml(G, tmp_path, named_key_ids=True)
                os.replace(tmp_path, artifact_path)
            except Exception:
                if os.path.exists(tmp_path):
                    os.remove(tmp_path)
                raise

        # 6. Persist GraphSnapshot record
        snapshot = GraphSnapshot(
            id=snapshot_id,
            status="Draft",
            checksum=checksum,
            topology_version=topology_version,
            temporal_version=temporal_version,
            source_transit_dataset=source_dataset_name,
            graph_statistics=stats,
            serialized_artifact_path=artifact_path,
        )
        self.db.add(snapshot)
        self.db.commit()
        self.db.refresh(snapshot)
        return snapshot
