from dataclasses import dataclass, field
from typing import List, Optional, Tuple
import uuid
import networkx as nx
from app.services.routing.spatial_index import SpatialIndex
from app.services.routing.estimators import ETAEstimator

# Maximum realistic walking / local-access radius for connecting an ordinary Lagos address
# to the active curated transit network without inventing routes to distant cities (e.g. Ota, Epe).
DEFAULT_ACCESS_RADIUS_METERS = 2500.0
DEFAULT_CANDIDATE_STOPS = 6


@dataclass
class EndpointResolution:
    node_id: str
    display_name: str
    is_custom: bool
    connected_stops: List[Tuple[str, float]] = field(default_factory=list)
    nearest_stop_id: Optional[str] = None
    nearest_stop_name: Optional[str] = None
    nearest_stop_distance_meters: Optional[float] = None


class FirstLastMileResolver:
    def __init__(self, graph: nx.DiGraph, spatial_index: SpatialIndex):
        self.graph = graph
        self.spatial_index = spatial_index
        self.last_origin_resolution: Optional[EndpointResolution] = None
        self.last_dest_resolution: Optional[EndpointResolution] = None

    def _has_usable_transit_edges(self, stop_id: str, is_origin: bool) -> Tuple[bool, int]:
        """
        Verifies whether a candidate stop has actual public transport connectivity
        in the required travel direction (outgoing for boarding, incoming for alighting).
        Returns (is_connected, distinct_route_count).
        """
        if is_origin:
            edges = self.graph.out_edges(stop_id, data=True)
        else:
            edges = self.graph.in_edges(stop_id, data=True)

        transit_routes = set()
        has_transit = False
        for _, _, edge_data in edges:
            mode = (edge_data.get("mode") or "walk").lower()
            if mode != "walk":
                has_transit = True
                route_id = edge_data.get("route_id")
                if route_id:
                    transit_routes.add(str(route_id))
        return has_transit, len(transit_routes)

    def resolve_and_inject(
        self,
        lat: float,
        lng: float,
        stop_id: Optional[str] = None,
        is_origin: bool = True,
        display_name: Optional[str] = None,
        max_distance_meters: float = DEFAULT_ACCESS_RADIUS_METERS,
        max_candidates: int = DEFAULT_CANDIDATE_STOPS,
    ) -> str:
        """
        Connects either a known graph bus stop ID or an arbitrary geographic address/coordinate
        to multiple graph-connected candidate boarding/alighting stops via walking access edges.
        Dijkstra then jointly evaluates walking distance, transit connectivity, transfers, and fare.
        """
        if stop_id and stop_id in self.graph:
            stop_name = str(self.graph.nodes[stop_id].get("name") or display_name or stop_id)
            resolution = EndpointResolution(
                node_id=stop_id,
                display_name=stop_name,
                is_custom=False,
                connected_stops=[(stop_id, 0.0)],
                nearest_stop_id=stop_id,
                nearest_stop_name=stop_name,
                nearest_stop_distance_meters=0.0,
            )
            if is_origin:
                self.last_origin_resolution = resolution
            else:
                self.last_dest_resolution = resolution
            return stop_id

        label = (display_name or "").strip() or ("Your Location" if is_origin else "Destination")
        temp_node_id = f"{'origin' if is_origin else 'dest'}_{uuid.uuid4().hex[:8]}"
        self.graph.add_node(
            temp_node_id,
            name=label,
            lat=lat,
            lng=lng,
            type="Custom",
        )

        # Pull more nearby stops than max_candidates so we can filter out dead-end/disconnected stops
        raw_candidates = self.spatial_index.find_nearest_nodes(
            lat, lng, k=max(max_candidates * 2, 12), max_distance_meters=max_distance_meters
        )

        # Prefer stops with actual outgoing (origin) or incoming (destination) transit connectivity
        scored_candidates: List[Tuple[str, float, int]] = []
        for cand_stop_id, dist_meters in raw_candidates:
            has_transit, route_count = self._has_usable_transit_edges(cand_stop_id, is_origin=is_origin)
            if has_transit:
                scored_candidates.append((cand_stop_id, dist_meters, route_count))

        # Sort primarily by walking distance, with a modest preference for better-connected hubs
        # when two stops are almost the same walking distance away (e.g. within ~150m).
        scored_candidates.sort(key=lambda item: item[1] - min(item[2], 4) * 35.0)
        selected = [(sid, dist) for sid, dist, _ in scored_candidates[:max_candidates]]

        for cand_stop_id, dist_meters in selected:
            walk_duration = ETAEstimator.estimate_minutes("walk", dist_meters)
            edge_attrs = {
                "mode": "walk",
                "distance_meters": round(dist_meters, 1),
                "duration_minutes": walk_duration,
                "weight": walk_duration,
                "fare_estimate": 0.0,
                "fare_type": "verified",
                "geometry_source": "corridor_direct",
                "verification_status": "estimated",
            }
            if is_origin:
                self.graph.add_edge(temp_node_id, cand_stop_id, **edge_attrs)
            else:
                self.graph.add_edge(cand_stop_id, temp_node_id, **edge_attrs)

        nearest_any = self.spatial_index.find_nearest_node_any_distance(lat, lng)
        resolution = EndpointResolution(
            node_id=temp_node_id,
            display_name=label,
            is_custom=True,
            connected_stops=selected,
            nearest_stop_id=nearest_any[0] if nearest_any else None,
            nearest_stop_name=nearest_any[1] if nearest_any else None,
            nearest_stop_distance_meters=round(nearest_any[2], 1) if nearest_any else None,
        )
        if is_origin:
            self.last_origin_resolution = resolution
        else:
            self.last_dest_resolution = resolution

        return temp_node_id
