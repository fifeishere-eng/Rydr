from dataclasses import dataclass
import heapq
import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Set, Tuple, Union
import networkx as nx
from app.services.routing.first_last_mile import FirstLastMileResolver
from app.services.routing.graph_provider import ensure_multidigraph
from app.services.routing.path_metrics import (
    EdgeStep,
    WalkingPolicy,
    classify_walk_kind,
    is_disputed_edge,
    resolve_edge_fare,
)
from app.services.routing.spatial_index import NetworkXSpatialIndex, haversine_meters
from app.services.routing.resolvers.travel_time import TravelTimeResolver
from app.services.routing.resolvers.cost_model import CostModel
from app.services.routing.estimators import ETAEstimator
from app.schemas.journey import RoutingPreferences

logger = logging.getLogger(__name__)


@dataclass(slots=True)
class _SearchNode:
    """Immutable parent-chain search state for O(1) push and exact cycle detection at any graph scale."""

    node_id: str
    step: Optional[EdgeStep]
    parent: Optional["_SearchNode"]


class RouteGenerationEngine:
    def __init__(self, graph: Optional[Union[nx.DiGraph, nx.MultiDiGraph]]):
        # Normalize to MultiDiGraph and copy per request so temporary first/last-mile
        # nodes remain readable by RouteScoringEngine & JourneyBuilder without mutating the singleton.
        self.base_graph: nx.MultiDiGraph = ensure_multidigraph(graph)
        self.working_graph: nx.MultiDiGraph = self.base_graph.copy()
        self.last_empty_reason: Optional[str] = None
        self.last_service_window_hint: Optional[str] = None
        self.last_next_service_departure_time: Optional[str] = None
        self.last_coverage_detail: Optional[Dict[str, Any]] = None

    def _compute_service_window_details(
        self, ref_steps: List[EdgeStep], requested_time: datetime
    ) -> Tuple[Optional[str], Optional[str]]:
        starts: List[str] = []
        ends: List[str] = []
        try:
            for u, v, edge_key in ref_steps:
                edge_data = self.working_graph.get_edge_data(u, v, edge_key) or {}
                if str(edge_data.get("mode") or "bus").strip().lower() == "walk":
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

    def _jaccard_similarity(self, path1: List[EdgeStep], path2: List[EdgeStep]) -> float:
        set1 = set(path1)
        set2 = set(path2)
        if not set1 or not set2:
            return 0.0
        return len(set1.intersection(set2)) / len(set1.union(set2))

    @staticmethod
    def _is_dominated(
        frontier: List[Tuple[float, int]],
        walk_meters: float,
        transfers: int,
    ) -> bool:
        for old_walk, old_transfers in frontier:
            if old_walk <= walk_meters + 1e-6 and old_transfers <= transfers:
                return True
        return False

    @staticmethod
    def _is_in_parent_chain(search_node: Optional[_SearchNode], target_node_id: str) -> bool:
        cursor = search_node
        while cursor is not None:
            if cursor.node_id == target_node_id:
                return True
            cursor = cursor.parent
        return False

    @staticmethod
    def _reconstruct_steps(search_node: _SearchNode) -> List[EdgeStep]:
        steps: List[EdgeStep] = []
        cursor: Optional[_SearchNode] = search_node
        while cursor is not None and cursor.step is not None:
            steps.append(cursor.step)
            cursor = cursor.parent
        steps.reverse()
        return steps

    def _time_dependent_dijkstra(
        self,
        start_node: str,
        end_node: str,
        departure_time: datetime,
        preferences: RoutingPreferences,
        policy: WalkingPolicy,
        edge_penalties: Optional[Dict[EdgeStep, float]] = None,
        pair_penalties: Optional[Dict[Tuple[str, str], float]] = None,
        require_transit: bool = False,
        ignore_schedule: bool = False,
        allow_disputed: bool = False,
    ) -> Optional[List[EdgeStep]]:
        if edge_penalties is None:
            edge_penalties = {}
        if pair_penalties is None:
            pair_penalties = {}

        if start_node == end_node:
            return None

        root = _SearchNode(node_id=start_node, step=None, parent=None)
        counter = 0
        # Heap item:
        # (cost, tie_id, search_node, current_time, prev_transit_key, prev_was_walk, has_transit, acc_walk, transfers)
        pq: List[Tuple[Any, ...]] = [
            (
                0.0,
                counter,
                root,
                departure_time,
                None,
                False,
                False,
                0.0,
                0,
            )
        ]
        # Pareto-minimal settled labels per (node, has_transit, prev_was_walk, prev_transit_key)
        settled: Dict[Tuple[str, bool, bool, Any], List[Tuple[float, int]]] = {}
        # Fast-path set of nodes ever settled in this search; any ancestor in a parent chain
        # is guaranteed to have been settled earlier, so an O(1) miss skips walking the chain.
        settled_nodes: Set[str] = set()

        while pq:
            (
                cost,
                _,
                search_node,
                current_time,
                prev_transit_key,
                prev_was_walk,
                has_transit,
                acc_walk,
                transfers,
            ) = heapq.heappop(pq)

            current_node = search_node.node_id

            if current_node == end_node:
                if search_node.step is not None and (
                    has_transit
                    or (not require_transit and acc_walk <= policy.max_direct_walk_meters + 1e-6)
                ):
                    return self._reconstruct_steps(search_node)
                continue

            state_key = (current_node, has_transit, prev_was_walk, prev_transit_key)
            frontier = settled.get(state_key)
            if frontier is not None and self._is_dominated(frontier, acc_walk, transfers):
                continue
            if frontier is None:
                settled[state_key] = [(acc_walk, transfers)]
            else:
                frontier.append((acc_walk, transfers))
            settled_nodes.add(current_node)

            u_data = self.working_graph.nodes[current_node]

            for neighbor, edge_dict in self.working_graph[current_node].items():
                # Reliable exact simple-path enforcement at any graph size (prevents all loops/boomerangs)
                if neighbor in settled_nodes and self._is_in_parent_chain(search_node, neighbor):
                    continue

                v_data = self.working_graph.nodes[neighbor]

                for edge_key, edge_data in edge_dict.items():
                    if not allow_disputed and is_disputed_edge(edge_data):
                        continue

                    mode = str(edge_data.get("mode") or "bus").strip().lower()

                    if mode == "walk":
                        # Never chain consecutive walk edges (prevents bypassing access/egress/transfer caps)
                        if prev_was_walk:
                            continue

                        # Align walk-only single-edge journeys with evaluate_path_metrics():
                        # any direct start -> end walk with no transit uses the "direct" walk category.
                        is_standalone_direct_walk = (
                            (not has_transit)
                            and (current_node == start_node)
                            and (neighbor == end_node)
                        )
                        walk_kind = (
                            "direct"
                            if is_standalone_direct_walk
                            else classify_walk_kind(u_data, v_data, edge_data)
                        )
                        dist = float(edge_data.get("distance_meters", 0.0))
                        if dist > policy.max_for_kind(walk_kind) + 1e-6:
                            continue

                        next_walk = acc_walk + dist
                        if next_walk > policy.max_total_walk_meters + 1e-6:
                            continue

                        # Walk-only completion check at destination
                        if neighbor == end_node and not has_transit:
                            if require_transit or next_walk > policy.max_direct_walk_meters + 1e-6:
                                continue

                        is_boarding = False
                        is_transfer = False
                        next_transfers = transfers
                        next_transit_key = prev_transit_key
                        next_has_transit = has_transit
                        next_prev_was_walk = True
                    else:
                        walk_kind = ""
                        raw_route_id = edge_data.get("route_id")
                        route_id = (str(raw_route_id).strip() or None) if raw_route_id is not None else None
                        transit_key = (mode, route_id)

                        continuing_same_leg = (
                            has_transit
                            and not prev_was_walk
                            and prev_transit_key == transit_key
                        )
                        is_boarding = not continuing_same_leg
                        is_transfer = has_transit and is_boarding
                        next_transfers = transfers + (1 if is_transfer else 0)
                        if preferences.max_transfers is not None and next_transfers > preferences.max_transfers:
                            continue

                        next_walk = acc_walk
                        next_transit_key = transit_key
                        next_has_transit = True
                        next_prev_was_walk = False

                    travel_estimate = TravelTimeResolver.estimate(
                        edge_data,
                        current_time,
                        is_boarding=is_boarding,
                        ignore_schedule=ignore_schedule,
                    )
                    final_cost = CostModel.calculate(
                        edge_data,
                        travel_estimate,
                        is_transfer=is_transfer,
                        preferences=preferences,
                        walking_policy=policy,
                        walk_kind=walk_kind,
                    )
                    if final_cost.cost_value == float("inf"):
                        continue

                    fare_weight = 0.0
                    if preferences.prefer_cheapest and mode != "walk":
                        edge_fare, _ = resolve_edge_fare(edge_data)
                        if edge_fare > 0.0:
                            fare_weight = edge_fare * 0.04

                    step: EdgeStep = (current_node, neighbor, edge_key)
                    penalty = edge_penalties.get(step, 0.0) + pair_penalties.get((current_node, neighbor), 0.0)
                    new_cost = cost + final_cost.cost_value + fare_weight + penalty
                    new_time = current_time + timedelta(minutes=travel_estimate.total_minutes)

                    next_state_key = (neighbor, next_has_transit, next_prev_was_walk, next_transit_key)
                    next_frontier = settled.get(next_state_key)
                    if next_frontier is not None and self._is_dominated(next_frontier, next_walk, next_transfers):
                        continue

                    counter += 1
                    child = _SearchNode(node_id=neighbor, step=step, parent=search_node)
                    heapq.heappush(
                        pq,
                        (
                            new_cost,
                            counter,
                            child,
                            new_time,
                            next_transit_key,
                            next_prev_was_walk,
                            next_has_transit,
                            next_walk,
                            next_transfers,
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
    ) -> List[List[EdgeStep]]:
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

        policy = WalkingPolicy.from_settings(preferences)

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
            max_distance_meters=policy.max_access_walk_meters,
        )

        end_node: Optional[str] = None
        if dest_stop_id and dest_stop_id in self.working_graph:
            end_node = flm_resolver.resolve_and_inject(
                dest_lat if dest_lat is not None else float(self.working_graph.nodes[dest_stop_id].get("lat", 0.0)),
                dest_lng if dest_lng is not None else float(self.working_graph.nodes[dest_stop_id].get("lng", 0.0)),
                stop_id=dest_stop_id,
                is_origin=False,
                display_name=destination_name,
                max_distance_meters=policy.max_egress_walk_meters,
            )
        elif dest_lat is not None and dest_lng is not None:
            end_node = flm_resolver.resolve_and_inject(
                dest_lat,
                dest_lng,
                stop_id=None,
                is_origin=False,
                display_name=destination_name,
                max_distance_meters=policy.max_egress_walk_meters,
            )

        if not start_node or not end_node or start_node not in self.working_graph or end_node not in self.working_graph:
            logger.warning("Could not resolve start (%s) or end (%s) nodes.", start_node, end_node)
            self.last_empty_reason = "no_connecting_route"
            return []

        if start_node == end_node:
            self.last_empty_reason = "no_connecting_route"
            return []

        origin_res = flm_resolver.last_origin_resolution
        dest_res = flm_resolver.last_dest_resolution

        # Measure true origin-to-destination separation across ALL endpoint combinations
        start_node_data = self.working_graph.nodes[start_node]
        end_node_data = self.working_graph.nodes[end_node]
        o_lat = float(start_node_data.get("lat", origin_lat))
        o_lng = float(start_node_data.get("lng", origin_lng))
        d_lat = float(end_node_data.get("lat", dest_lat if dest_lat is not None else o_lat))
        d_lng = float(end_node_data.get("lng", dest_lng if dest_lng is not None else o_lng))
        origin_to_dest_meters = haversine_meters(o_lat, o_lng, d_lat, d_lng)

        # Require public transport for EVERY endpoint combination longer than max_direct_walk_meters
        require_transit = origin_to_dest_meters > policy.max_direct_walk_meters

        # If both endpoints are custom coordinates within the configurable direct-walk limit,
        # provide an honest direct-walk candidate alongside any transit options.
        direct_walk_added = False
        if (
            origin_res
            and dest_res
            and origin_res.is_custom
            and dest_res.is_custom
            and origin_to_dest_meters <= policy.max_direct_walk_meters
        ):
            walk_min = ETAEstimator.estimate_minutes("walk", origin_to_dest_meters)
            direct_key = f"direct:{start_node}->{end_node}"
            self.working_graph.add_edge(
                start_node,
                end_node,
                key=direct_key,
                id=direct_key,
                mode="walk",
                walk_kind="direct",
                distance_meters=round(origin_to_dest_meters, 1),
                duration_minutes=walk_min,
                weight=walk_min,
                fare_estimate=0.0,
                fare_type="verified",
                geometry_source="corridor_direct",
                verification_status="estimated",
                direct_walk=True,
            )
            direct_walk_added = True

        # Detect endpoints outside Rydr's supported Lagos transit access coverage honestly.
        # If nearby stops exist only via disputed edges, verify an actual connecting path exists
        # before emitting `transit_data_unverified` (never misclassify a disconnected dead-end stop).
        origin_missing = bool(origin_res and origin_res.is_custom and len(origin_res.connected_stops) == 0)
        dest_missing = bool(dest_res and dest_res.is_custom and len(dest_res.connected_stops) == 0)

        if (origin_missing or dest_missing) and not direct_walk_added:
            missing_side = "both" if (origin_missing and dest_missing) else ("origin" if origin_missing else "destination")
            self.last_coverage_detail = {
                "missing_side": missing_side,
                "max_access_meters": int(policy.max_access_walk_meters),
                "max_egress_meters": int(policy.max_egress_walk_meters),
                "origin_name": origin_res.display_name if origin_res else None,
                "destination_name": dest_res.display_name if dest_res else None,
                "origin_nearest_stop": origin_res.nearest_stop_name if origin_res else None,
                "origin_nearest_distance_meters": origin_res.nearest_stop_distance_meters if origin_res else None,
                "destination_nearest_stop": dest_res.nearest_stop_name if dest_res else None,
                "destination_nearest_distance_meters": dest_res.nearest_stop_distance_meters if dest_res else None,
            }

            origin_can_probe_disputed = (not origin_missing) or bool(origin_res and origin_res.disputed_only_stops)
            dest_can_probe_disputed = (not dest_missing) or bool(dest_res and dest_res.disputed_only_stops)

            if origin_can_probe_disputed and dest_can_probe_disputed:
                try:
                    flm_resolver.inject_disputed_stop_connectors(origin_res, is_origin=True)
                    flm_resolver.inject_disputed_stop_connectors(dest_res, is_origin=False)
                    disputed_probe = self._time_dependent_dijkstra(
                        start_node,
                        end_node,
                        departure_time,
                        preferences,
                        policy,
                        require_transit=require_transit,
                        ignore_schedule=True,
                        allow_disputed=True,
                    )
                    if disputed_probe:
                        self.last_empty_reason = "transit_data_unverified"
                        return []
                except Exception as e:
                    logger.error("Error during disputed-stop reachability probe: %s", str(e))
                    self.last_empty_reason = "graph_unavailable"
                    return []

            self.last_empty_reason = "no_nearby_transit_stop"
            return []

        try:
            candidates: List[List[EdgeStep]] = []
            edge_penalties: Dict[EdgeStep, float] = {}
            pair_penalties: Dict[Tuple[str, str], float] = {}

            for _ in range(k * 4):
                path = self._time_dependent_dijkstra(
                    start_node,
                    end_node,
                    departure_time,
                    preferences,
                    policy,
                    edge_penalties=edge_penalties,
                    pair_penalties=pair_penalties,
                    require_transit=require_transit,
                    ignore_schedule=False,
                    allow_disputed=False,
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

                for step in path:
                    u, v, _ = step
                    edge_penalties[step] = edge_penalties.get(step, 0.0) + 30.0
                    pair_penalties[(u, v)] = pair_penalties.get((u, v), 0.0) + 15.0

            if not candidates:
                # Strict 3-way empty-route discriminator:
                # 1. Re-run the exact same constraint-checked Dijkstra with schedule bypassed
                #    so a missing route can NEVER be misclassified as a closed route.
                schedule_probe = self._time_dependent_dijkstra(
                    start_node,
                    end_node,
                    departure_time,
                    preferences,
                    policy,
                    require_transit=require_transit,
                    ignore_schedule=True,
                    allow_disputed=False,
                )
                if schedule_probe:
                    self.last_empty_reason = "no_scheduled_service"
                    hint, next_iso = self._compute_service_window_details(
                        schedule_probe, departure_time
                    )
                    self.last_service_window_hint = hint
                    self.last_next_service_departure_time = next_iso
                else:
                    # 2. Check whether a connecting path exists only via disputed stops/edges
                    flm_resolver.inject_disputed_stop_connectors(origin_res, is_origin=True)
                    flm_resolver.inject_disputed_stop_connectors(dest_res, is_origin=False)
                    disputed_probe = self._time_dependent_dijkstra(
                        start_node,
                        end_node,
                        departure_time,
                        preferences,
                        policy,
                        require_transit=require_transit,
                        ignore_schedule=True,
                        allow_disputed=True,
                    )
                    if disputed_probe:
                        self.last_empty_reason = "transit_data_unverified"
                    else:
                        # 3. Genuine missing mapped transport connection
                        self.last_empty_reason = "no_connecting_route"

            return candidates
        except Exception as e:
            logger.error("Error during TDR route generation: %s", str(e))
            self.last_empty_reason = "graph_unavailable"
            return []
