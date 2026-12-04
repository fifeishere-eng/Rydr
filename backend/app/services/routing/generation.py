import networkx as nx
from typing import List, Dict, Optional
import logging
import heapq
from datetime import datetime, timedelta
from app.services.routing.first_last_mile import FirstLastMileResolver
from app.services.routing.spatial_index import NetworkXSpatialIndex
from app.services.routing.resolvers.travel_time import TravelTimeResolver
from app.services.routing.resolvers.cost_model import CostModel
from app.schemas.journey import RoutingPreferences

logger = logging.getLogger(__name__)


class RouteGenerationEngine:
    def __init__(self, graph: nx.DiGraph):
        # Use a per-request copy so temporary first/last-mile nodes remain readable by
        # RouteScoringEngine & JourneyBuilder and never mutate the shared singleton graph.
        self.base_graph = graph
        self.working_graph: nx.DiGraph = graph.copy() if graph is not None else nx.DiGraph()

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
    ) -> Optional[List[str]]:
        if edge_penalties is None:
            edge_penalties = {}

        pq = [(0.0, start_node, departure_time, [start_node], None)]
        best_cost = {start_node: 0.0}

        while pq:
            cost, current_node, current_time, path, prev_route = heapq.heappop(pq)

            if current_node == end_node:
                return path

            if cost > best_cost.get(current_node, float("inf")):
                continue

            for neighbor, edge_data in self.working_graph[current_node].items():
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

                if new_cost < best_cost.get(neighbor, float("inf")):
                    best_cost[neighbor] = new_cost
                    heapq.heappush(pq, (new_cost, neighbor, new_time, path + [neighbor], route_id or prev_route))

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
    ) -> List[List[str]]:
        if not self.base_graph or self.base_graph.number_of_nodes() == 0:
            return []

        if departure_time is None:
            departure_time = datetime.now()
        if preferences is None:
            preferences = RoutingPreferences()

        # Fresh working graph copy per generation call
        self.working_graph = self.base_graph.copy()
        spatial_index = NetworkXSpatialIndex(self.working_graph)
        flm_resolver = FirstLastMileResolver(self.working_graph, spatial_index)

        start_node = flm_resolver.resolve_and_inject(origin_lat, origin_lng, stop_id=origin_stop_id, is_origin=True)
        end_node = dest_stop_id if (dest_stop_id and dest_stop_id in self.working_graph) else None
        if not end_node and dest_lat is not None and dest_lng is not None:
            end_node = flm_resolver.resolve_and_inject(dest_lat, dest_lng, stop_id=None, is_origin=False)

        if not start_node or not end_node or start_node not in self.working_graph or end_node not in self.working_graph:
            logger.warning("Could not resolve start (%s) or end (%s) nodes.", start_node, end_node)
            return []

        try:
            candidates: List[List[str]] = []
            edge_penalties: Dict[tuple, float] = {}

            for _ in range(k * 3):
                path = self._time_dependent_dijkstra(start_node, end_node, departure_time, preferences, edge_penalties)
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

            return candidates
        except Exception as e:
            logger.error("Error during TDR route generation: %s", str(e))
            return []
