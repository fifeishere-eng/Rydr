import heapq
import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple
import networkx as nx
from app.services.routing.first_last_mile import (
    DEFAULT_ACCESS_RADIUS_METERS,
    FirstLastMileResolver,
)
from app.services.routing.spatial_index import NetworkXSpatialIndex, haversine_meters
from app.services.routing.resolvers.travel_time import TravelTimeResolver
from app.services.routing.resolvers.cost_model import CostModel
from app.services.routing.estimators import ETAEstimator
from app.schemas.journey import RoutingPreferences

logger = logging.getLogger(__name__)


class RouteGenerationEngine:
    def __init__(self, graph: nx.DiGraph):
        # Use a per-request copy so temporary first/last-mile nodes remain readable by
        # RouteScoringEngine & JourneyBuilder and never mutate the shared singleton graph.
        self.base_graph = graph
        self.working_graph: nx.DiGraph = graph.copy() if graph is not None else nx.DiGraph()
        self.last_empty_reason: Optional[str] = None
        self.last_service_window_hint: Optional[str] = None
        self.last_next_service_departure_time: Optional[str] = None
        self.last_coverage_detail: Optional[Dict[str, Any]] = None

    def _compute_service_window_details(
        self, start_node: str, end_node: str, requested_time: datetime
    ) -> Tuple[Optional[str], Optional[str]]:
        starts: List[str] = []
        ends: List[str] = []
        try:
            ref_path = nx.shortest_path(self.working_graph, start_node, end_node)
            for u, v in zip(ref_path[:-1], ref_path[1:]):
                edge_data = self.working_graph[u][v]
                if (edge_data.get("mode") or "walk").lower() == "walk":
                    continue
                op_start = edge_data.get("operating_hours_start")
                op_end = edge_data.get("operating_hours_end")
                if op_start:
                    starts.append(str(op_start))
                if op_end:
                    ends.append(str(op_end))
        except Exception:
            pass

        open_str = max(starts) if starts else "05:30"
        close_str = min(ends) if ends else "22:00"
        window_hint = f"{open_str}–{close_str} WAT"

        next_iso: Optional[str] = None
        try:
            open_h, open_m = [int(x) for x in open_str.split(":")[:2]]
            lagos_tz = timezone(timedelta(hours=1))
            ref_dt = (
                requested_time.astimezone(lagos_tz)
                if requested_time.tzinfo is not None
                else requested_time.replace(tzinfo=lagos_tz)
            )
            same_day_open = ref_dt.replace(hour=open_h, minute=open_m, second=0, microsecond=0)
            if ref_dt < same_day_open:
                next_dt = same_day_open
            else:
                next_dt = same_day_open + timedelta(days=1)
            next_iso = next_dt.isoformat()
        except Exception:
            next_iso = None

        return window_hint, next_iso

    def _jaccard_similarity(self, path1: List[str], path2: List[str]) -> float:
        set1 = set(zip(path1[:-1], path1[1:]))
        set2 = set(zip(path2[:-1], path2[1:]))
        if not set1 or not set2:
            return 0.0
        return len(set1.intersection(set2)) / len(set1.union(set2))

    def _time_dependent_dijkstra(
        self,
        start_node: str,
        end_node: str,
        departure_time: datetime,
        preferences: RoutingPreferences,
        edge_penalties: Optional[Dict[tuple, float]] = None,
        require_transit_before_custom_end: bool = False,
    ) -> Optional[List[str]]:
        if edge_penalties is None:
            edge_penalties = {}

        # State: (cost, current_node, current_time, path, prev_route, has_taken_transit)
        pq = [(0.0, start_node, departure_time, [start_node], None, False)]
        best_cost: Dict[Tuple[str, bool], float] = {(start_node, False): 0.0}

        while pq:
            cost, current_node, current_time, path, prev_route, has_transit = heapq.heappop(pq)

            if current_node == end_node:
                return path

            if cost > best_cost.get((current_node, has_transit), float("inf")):
                continue

            for neighbor, edge_data in self.working_graph[current_node].items():
                mode = (edge_data.get("mode") or "walk").lower()
                is_direct_walk = bool(edge_data.get("direct_walk"))

                # Prevent nonsensical bounce-back walks (custom_origin -> stop_S -> custom_dest)
                # when no public transit leg was boarded. Direct walk edge (<= 1000m) is allowed.
                if (
                    require_transit_before_custom_end
                    and neighbor == end_node
                    and mode == "walk"
                    and not is_direct_walk
                    and not has_transit
                ):
                    continue

                route_id = edge_data.get("route_id") or None
                is_transfer = (prev_route is not None) and (route_id is not None) and (prev_route != route_id)

                travel_estimate = TravelTimeResolver.estimate(edge_data, current_time)
                final_cost = CostModel.calculate(edge_data, travel_estimate, is_transfer, preferences)

                if final_cost.cost_value == float("inf"):
                    continue

                fare_weight = 0.0
                if preferences.prefer_cheapest:
                    raw_fare = edge_data.get("fare_estimate", 0.0)
                    if isinstance(raw_fare, (int, float)) and raw_fare > 0:
                        fare_weight = float(raw_fare) * 0.04

                penalty = edge_penalties.get((current_node, neighbor), 0.0)
                new_cost = cost + final_cost.cost_value + fare_weight + penalty
                new_time = current_time + timedelta(minutes=travel_estimate.total_minutes)
                next_has_transit = has_transit or (mode != "walk")

                state_key = (neighbor, next_has_transit)
                if new_cost < best_cost.get(state_key, float("inf")):
                    best_cost[state_key] = new_cost
                    heapq.heappush(
                        pq,
                        (
                            new_cost,
                            neighbor,
                            new_time,
                            path + [neighbor],
                            route_id or prev_route,
                            next_has_transit,
                        ),
                    )

        return None

    def generate_candidates(
        self,
        origin_lat: float,
        origin_lng: float,
        origin_stop_id: Optional[str],
        dest_stop_id: Optional[str],
        dest_lat: Optional[float] = None,
        dest_lng: Optional[float] = None,
        departure_time: Optional[datetime] = None,
        preferences: Optional[RoutingPreferences] = None,
        k: int = 5,
        similarity_threshold: float = 0.8,
        origin_name: Optional[str] = None,
        destination_name: Optional[str] = None,
    ) -> List[List[str]]:
        self.last_empty_reason = None
        self.last_service_window_hint = None
        self.last_next_service_departure_time = None
        self.last_coverage_detail = None

        if not self.base_graph or self.base_graph.number_of_nodes() == 0:
            self.last_empty_reason = "graph_unavailable"
            return []

        if departure_time is None:
            departure_time = datetime.now()
        if preferences is None:
            preferences = RoutingPreferences()

        # Fresh working graph copy per generation call
        self.working_graph = self.base_graph.copy()
        spatial_index = NetworkXSpatialIndex(self.working_graph)
        flm_resolver = FirstLastMileResolver(self.working_graph, spatial_index)

        start_node = flm_resolver.resolve_and_inject(
            origin_lat,
            origin_lng,
            stop_id=origin_stop_id,
            is_origin=True,
            display_name=origin_name,
        )

        end_node: Optional[str] = None
        if dest_stop_id and dest_stop_id in self.working_graph:
            end_node = flm_resolver.resolve_and_inject(
                dest_lat if dest_lat is not None else float(self.working_graph.nodes[dest_stop_id].get("lat", 0.0)),
                dest_lng if dest_lng is not None else float(self.working_graph.nodes[dest_stop_id].get("lng", 0.0)),
                stop_id=dest_stop_id,
                is_origin=False,
                display_name=destination_name,
            )
        elif dest_lat is not None and dest_lng is not None:
            end_node = flm_resolver.resolve_and_inject(
                dest_lat,
                dest_lng,
                stop_id=None,
                is_origin=False,
                display_name=destination_name,
            )

        if not start_node or not end_node or start_node not in self.working_graph or end_node not in self.working_graph:
            logger.warning("Could not resolve start (%s) or end (%s) nodes.", start_node, end_node)
            self.last_empty_reason = "no_connecting_route"
            return []

        origin_res = flm_resolver.last_origin_resolution
        dest_res = flm_resolver.last_dest_resolution

        # If both endpoints are ordinary coordinates within short walking distance (<= 900m),
        # provide a direct honest walk option rather than routing through a distant bus stop.
        direct_walk_added = False
        if (
            origin_res
            and dest_res
            and origin_res.is_custom
            and dest_res.is_custom
            and dest_lat is not None
            and dest_lng is not None
        ):
            direct_dist = haversine_meters(origin_lat, origin_lng, dest_lat, dest_lng)
            if direct_dist <= 900.0:
                walk_min = ETAEstimator.estimate_minutes("walk", direct_dist)
                self.working_graph.add_edge(
                    start_node,
                    end_node,
                    mode="walk",
                    distance_meters=round(direct_dist, 1),
                    duration_minutes=walk_min,
                    weight=walk_min,
                    fare_estimate=0.0,
                    fare_type="verified",
                    geometry_source="corridor_direct",
                    verification_status="estimated",
                    direct_walk=True,
                )
                direct_walk_added = True

        # Detect endpoints outside Rydr's supported Lagos transit access coverage honestly
        origin_missing = bool(origin_res and origin_res.is_custom and len(origin_res.connected_stops) == 0)
        dest_missing = bool(dest_res and dest_res.is_custom and len(dest_res.connected_stops) == 0)

        if (origin_missing or dest_missing) and not direct_walk_added:
            missing_side = "both" if (origin_missing and dest_missing) else ("origin" if origin_missing else "destination")
            self.last_empty_reason = "no_nearby_transit_stop"
            self.last_coverage_detail = {
                "missing_side": missing_side,
                "max_access_meters": int(DEFAULT_ACCESS_RADIUS_METERS),
                "origin_name": origin_res.display_name if origin_res else None,
                "destination_name": dest_res.display_name if dest_res else None,
                "origin_nearest_stop": origin_res.nearest_stop_name if origin_res else None,
                "origin_nearest_distance_meters": origin_res.nearest_stop_distance_meters if origin_res else None,
                "destination_nearest_stop": dest_res.nearest_stop_name if dest_res else None,
                "destination_nearest_distance_meters": dest_res.nearest_stop_distance_meters if dest_res else None,
            }
            return []

        require_transit = bool(origin_res and dest_res and origin_res.is_custom and dest_res.is_custom)

        try:
            candidates: List[List[str]] = []
            edge_penalties: Dict[tuple, float] = {}

            for _ in range(k * 3):
                path = self._time_dependent_dijkstra(
                    start_node,
                    end_node,
                    departure_time,
                    preferences,
                    edge_penalties,
                    require_transit_before_custom_end=require_transit,
                )
                if not path:
                    break

                is_diverse = all(
                    self._jaccard_similarity(path, accepted) <= similarity_threshold
                    for accepted in candidates
                )
                if is_diverse:
                    candidates.append(path)
                    if len(candidates) >= k:
                        break

                for u, v in zip(path[:-1], path[1:]):
                    edge_penalties[(u, v)] = edge_penalties.get((u, v), 0.0) + 20.0

            if not candidates:
                # Verify whether a real transit path exists at another time of day
                has_unrestricted_path = False
                if nx.has_path(self.working_graph, start_node, end_node):
                    try:
                        # Check if any simple path satisfies transit requirement (not just walk bounce-back)
                        if not require_transit:
                            has_unrestricted_path = True
                        else:
                            for u_stop in self.working_graph.successors(start_node):
                                for v_stop in self.working_graph.predecessors(end_node):
                                    if u_stop != v_stop and nx.has_path(self.base_graph, u_stop, v_stop):
                                        has_unrestricted_path = True
                                        break
                                if has_unrestricted_path:
                                    break
                    except Exception:
                        has_unrestricted_path = False

                if has_unrestricted_path:
                    self.last_empty_reason = "no_scheduled_service"
                    hint, next_iso = self._compute_service_window_details(
                        start_node, end_node, departure_time
                    )
                    self.last_service_window_hint = hint
                    self.last_next_service_departure_time = next_iso
                else:
                    self.last_empty_reason = "no_connecting_route"

            return candidates
        except Exception as e:
            logger.error("Error during TDR route generation: %s", str(e))
            return []
