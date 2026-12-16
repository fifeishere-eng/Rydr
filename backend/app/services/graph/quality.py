import datetime
import networkx as nx
from collections import Counter
from typing import Dict, Any, Union
from sqlalchemy.orm import Session
from app.models.transit import BusStop, Route, Edge, FareRecord, DataSource, IngestionJob
from app.services.location_service import extract_coords
from app.services.routing.graph_provider import ensure_multidigraph


class GraphQualityAssessor:
    @staticmethod
    def assess_graph(graph: Union[nx.DiGraph, nx.MultiDiGraph]) -> Dict[str, Any]:
        """Calculates topological quality metrics for a compiled NetworkX routing graph."""
        multigraph = ensure_multidigraph(graph)
        if multigraph.number_of_nodes() == 0:
            return {"status": "INVALID", "reason": "Empty graph", "components": 0, "isolated_node_count": 0, "density": 0.0}

        components = nx.number_weakly_connected_components(multigraph)
        isolated_nodes = list(nx.isolates(multigraph))

        has_negative = False
        for _, _, _, data in multigraph.edges(keys=True, data=True):
            if float(data.get("weight", 0.0)) < 0:
                has_negative = True
                break

        status = "VALID"
        reason = None
        if has_negative:
            status = "INVALID"
            reason = "Graph contains negative edge weights"
        elif components > 10:
            status = "WARNING"
            reason = f"Graph is fragmented ({components} weakly connected components)"

        return {
            "status": status,
            "reason": reason,
            "node_count": multigraph.number_of_nodes(),
            "edge_count": multigraph.number_of_edges(),
            "components": components,
            "isolated_node_count": len(isolated_nodes),
            "density": round(nx.density(multigraph), 6) if multigraph.number_of_nodes() > 1 else 0.0,
        }

    @staticmethod
    def assess_database_quality(db: Session) -> Dict[str, Any]:
        """
        Comprehensive data-quality audit across canonical transit tables for Admin CMS monitoring:
        missing coordinates, duplicate stops, isolated stops, routes without edges,
        unverified records, outdated fares, failed imports, source health, and Lagos LGA coverage.
        """
        stops = db.query(BusStop).filter(BusStop.status == "active").all()
        routes = db.query(Route).filter(Route.status == "active").all()
        edges = db.query(Edge).filter(Edge.status == "active").all()
        fares = db.query(FareRecord).all()
        sources = db.query(DataSource).all()
        jobs = db.query(IngestionJob).order_by(IngestionJob.started_at.desc()).limit(20).all()

        missing_coords = []
        name_counts = Counter()
        lga_coverage = Counter()
        unverified_stops = 0

        for s in stops:
            lat, lng = extract_coords(s)
            if lat is None or lng is None or (lat == 0.0 and lng == 0.0):
                missing_coords.append({"id": s.id, "name": s.name})
            name_counts[s.name.strip().lower()] += 1
            lga_coverage[s.administrative_area or "Unspecified"] += 1
            if s.verification_status != "verified":
                unverified_stops += 1

        duplicate_stop_names = [
            {"name": name, "count": count}
            for name, count in name_counts.items()
            if count > 1
        ]

        connected_stop_ids = set()
        routes_with_edges = set()
        for e in edges:
            connected_stop_ids.add(e.origin_stop_id)
            connected_stop_ids.add(e.dest_stop_id)
            if e.route_id:
                routes_with_edges.add(e.route_id)

        isolated_stops = [{"id": s.id, "name": s.name} for s in stops if s.id not in connected_stop_ids]
        routes_missing_edges = [{"id": r.id, "name": r.name} for r in routes if r.id not in routes_with_edges]

        cutoff = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=90)
        outdated_fares = 0
        unverified_fares = 0
        for f in fares:
            if f.fare_type != "verified":
                unverified_fares += 1
            ts = f.last_verified_at or f.effective_from
            if ts is not None:
                if ts.tzinfo is None:
                    ts = ts.replace(tzinfo=datetime.timezone.utc)
                if ts < cutoff:
                    outdated_fares += 1

        failed_imports = sum(1 for j in jobs if j.status == "failed")
        conflict_count = sum(int(j.conflicts_detected or 0) for j in jobs)

        return {
            "totals": {
                "stops": len(stops),
                "routes": len(routes),
                "edges": len(edges),
                "fares": len(fares),
                "data_sources": len(sources),
            },
            "issues": {
                "missing_coordinates_count": len(missing_coords),
                "missing_coordinates": missing_coords[:20],
                "duplicate_stops_count": len(duplicate_stop_names),
                "duplicate_stops": duplicate_stop_names[:20],
                "isolated_stops_count": len(isolated_stops),
                "isolated_stops": isolated_stops[:20],
                "routes_missing_edges_count": len(routes_missing_edges),
                "routes_missing_edges": routes_missing_edges[:20],
                "unverified_stops_count": unverified_stops,
                "unverified_fares_count": unverified_fares,
                "outdated_fares_count": outdated_fares,
                "recent_failed_imports": failed_imports,
                "recent_import_conflicts": conflict_count,
            },
            "coverage_by_area": [
                {"area": area, "stop_count": cnt}
                for area, cnt in lga_coverage.most_common()
            ],
            "sources": [
                {
                    "id": ds.id,
                    "code": ds.code,
                    "name": ds.name,
                    "source_type": ds.source_type,
                    "status": ds.status,
                    "license": ds.license,
                    "coverage_area": ds.coverage_area,
                    "last_synced_at": ds.last_synced_at.isoformat() if ds.last_synced_at else None,
                }
                for ds in sources
            ],
        }
