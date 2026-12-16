from dataclasses import dataclass, field
from typing import List, Optional, Tuple, Union
import uuid
import networkx as nx
from app.core.config import settings
from app.services.routing.spatial_index import SpatialIndex
from app.services.routing.estimators import ETAEstimator
from app.services.routing.path_metrics import is_disputed_edge

# Default configurable walking access radius for connecting an ordinary Lagos address
# to the active transit network without inventing routes to distant areas.
DEFAULT_ACCESS_RADIUS_METERS = float(settings.ROUTING_MAX_ACCESS_WALK_METERS)
DEFAULT_CANDIDATE_STOPS = 6


@dataclass
class EndpointResolution:
    node_id: str
    display_name: str
    is_custom: bool
    connected_stops: List[Tuple[str, float]] = field(default_factory=list)
    disputed_only_stops: List[Tuple[str, float]] = field(default_factory=list)
    nearest_stop_id: Optional[str] = None
    nearest_stop_name: Optional[str] = None
    nearest_stop_distance_meters: Optional[float] = None
    had_disputed_only_stops: bool = False


class FirstLastMileResolver:
    def __init__(self, graph: Union[nx.DiGraph, nx.MultiDiGraph], spatial_index: SpatialIndex):
        self.graph = graph
        self.spatial_index = spatial_index
        self.last_origin_resolution: Optional[EndpointResolution] = None
        self.last_dest_resolution: Optional[EndpointResolution] = None

    def _has_usable_transit_edges(self, stop_id: str, is_origin: bool) -> Tuple[bool, int, bool]:
        """
        Verifies whether a candidate stop has actual non-disputed public transport connectivity
        in the required travel direction (outgoing for boarding, incoming for alighting).
        Returns (is_connected, distinct_route_count, has_disputed_transit).
        """
        is_multi = isinstance(self.graph, nx.MultiDiGraph)
        if is_origin:
            edges = (
                self.graph.out_edges(stop_id, keys=True, data=True)
                if is_multi
                else self.graph.out_edges(stop_id, data=True)
            )
        else:
            edges = (
                self.graph.in_edges(stop_id, keys=True, data=True)
                if is_multi
                else self.graph.in_edges(stop_id, data=True)
            )

        transit_routes = set()
        has_transit = False
        has_disputed_transit = False
        for edge_tuple in edges:
            edge_data = edge_tuple[-1]
            mode = str(edge_data.get("mode") or "bus").strip().lower()
            if mode == "walk":
                continue
            if is_disputed_edge(edge_data):
                has_disputed_transit = True
                continue
            has_transit = True
            route_id = edge_data.get("route_id")
            if route_id:
                transit_routes.add(str(route_id))
        return has_transit, len(transit_routes), has_disputed_transit

    def resolve_and_inject(
        self,
        lat: float,
        lng: float,
        stop_id: Optional[str] = None,
        is_origin: bool = True,
        display_name: Optional[str] = None,
        max_distance_meters: Optional[float] = None,
        max_candidates: int = DEFAULT_CANDIDATE_STOPS,
    ) -> str:
        """
        Connects either a known graph bus stop ID or an arbitrary geographic address/coordinate
        to multiple graph-connected candidate boarding/alighting stops via walking access/egress edges.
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

        effective_radius = (
            float(max_distance_meters)
            if max_distance_meters is not None
            else float(
                settings.ROUTING_MAX_ACCESS_WALK_METERS
                if is_origin
                else settings.ROUTING_MAX_EGRESS_WALK_METERS
            )
        )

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
            lat, lng, k=max(max_candidates * 2, 12), max_distance_meters=effective_radius
        )

        # Prefer stops with actual non-disputed outgoing (origin) or incoming (destination) transit connectivity
        scored_candidates: List[Tuple[str, float, int]] = []
        disputed_candidates: List[Tuple[str, float]] = []
        for cand_stop_id, dist_meters in raw_candidates:
            has_transit, route_count, has_disputed = self._has_usable_transit_edges(
                cand_stop_id, is_origin=is_origin
            )
            if has_transit:
                scored_candidates.append((cand_stop_id, dist_meters, route_count))
            elif has_disputed:
                disputed_candidates.append((cand_stop_id, dist_meters))

        # Sort primarily by walking distance, with a modest preference for better-connected hubs
        # when two stops are almost the same walking distance away (e.g. within ~150m).
        scored_candidates.sort(key=lambda item: item[1] - min(item[2], 4) * 35.0)
        selected = [(sid, dist) for sid, dist, _ in scored_candidates[:max_candidates]]
        disputed_candidates.sort(key=lambda item: item[1])
        disputed_selected = disputed_candidates[:max_candidates]

        walk_kind = "access" if is_origin else "egress"
        is_multi = isinstance(self.graph, nx.MultiDiGraph)

        for cand_stop_id, dist_meters in selected:
            self._add_walk_connector(
                temp_node_id=temp_node_id,
                stop_id=cand_stop_id,
                dist_meters=dist_meters,
                is_origin=is_origin,
                walk_kind=walk_kind,
                is_multi=is_multi,
            )

        nearest_any = self.spatial_index.find_nearest_node_any_distance(lat, lng)
        resolution = EndpointResolution(
            node_id=temp_node_id,
            display_name=label,
            is_custom=True,
            connected_stops=selected,
            disputed_only_stops=disputed_selected,
            nearest_stop_id=nearest_any[0] if nearest_any else None,
            nearest_stop_name=nearest_any[1] if nearest_any else None,
            nearest_stop_distance_meters=round(nearest_any[2], 1) if nearest_any else None,
            had_disputed_only_stops=(len(selected) == 0 and len(disputed_selected) > 0),
        )
        if is_origin:
            self.last_origin_resolution = resolution
        else:
            self.last_dest_resolution = resolution

        return temp_node_id

    def _add_walk_connector(
        self,
        temp_node_id: str,
        stop_id: str,
        dist_meters: float,
        is_origin: bool,
        walk_kind: str,
        is_multi: bool,
    ) -> None:
        walk_duration = ETAEstimator.estimate_minutes("walk", dist_meters)
        u_node = temp_node_id if is_origin else stop_id
        v_node = stop_id if is_origin else temp_node_id
        edge_key = f"{walk_kind}:{u_node}->{v_node}"
        edge_attrs = {
            "id": edge_key,
            "mode": "walk",
            "walk_kind": walk_kind,
            "distance_meters": round(dist_meters, 1),
            "duration_minutes": walk_duration,
            "weight": walk_duration,
            "fare_estimate": 0.0,
            "fare_type": "verified",
            "geometry_source": "corridor_direct",
            "verification_status": "estimated",
        }
        if is_multi:
            self.graph.add_edge(u_node, v_node, key=edge_key, **edge_attrs)
        else:
            self.graph.add_edge(u_node, v_node, **edge_attrs)

    def inject_disputed_stop_connectors(
        self, resolution: Optional[EndpointResolution], is_origin: bool
    ) -> int:
        """
        Temporarily attaches access/egress edges to nearby disputed-only stops on the
        working graph strictly for reachability probing when no normal route exists.
        """
        if not resolution or not resolution.is_custom or not resolution.disputed_only_stops:
            return 0
        walk_kind = "access" if is_origin else "egress"
        is_multi = isinstance(self.graph, nx.MultiDiGraph)
        added = 0
        for stop_id, dist_meters in resolution.disputed_only_stops:
            self._add_walk_connector(
                temp_node_id=resolution.node_id,
                stop_id=stop_id,
                dist_meters=dist_meters,
                is_origin=is_origin,
                walk_kind=walk_kind,
                is_multi=is_multi,
            )
            added += 1
        return added
