import networkx as nx
from typing import List, Dict, Any, Tuple
from app.schemas.journey import RoutingPreferences
from app.services.routing.estimators import ETAEstimator, FareEstimator


class RouteScoringEngine:
    def __init__(self, graph: nx.DiGraph):
        self.graph = graph

    def score_and_rank_paths(
        self, candidate_paths: List[List[str]], prefs: RoutingPreferences
    ) -> List[Tuple[List[str], float, Dict[str, Any]]]:
        """
        Scores candidate paths based on user preferences.
        Returns sorted tuples: (path, score, metadata). Lower score is better.
        """
        scored_paths = []

        w_time = 1.0
        w_transfer = 6.0
        w_walk = 2.0
        w_cost = 0.04

        if prefs.prefer_fastest:
            w_time = 2.0
        if prefs.prefer_cheapest:
            w_cost = 0.2
            w_time = 0.6
        if prefs.minimize_walking:
            w_walk = 5.0

        for path in candidate_paths:
            metadata = self._extract_path_metadata(path)
            if prefs.max_transfers is not None and metadata["transfers"] > prefs.max_transfers:
                continue

            score = (
                metadata["duration_minutes"] * w_time
                + metadata["transfers"] * w_transfer
                + (metadata["walk_distance_meters"] / 100.0) * w_walk
                + metadata["total_fare"] * w_cost
            )
            scored_paths.append((path, score, metadata))

        scored_paths.sort(key=lambda x: x[1])
        return scored_paths

    def _extract_path_metadata(self, path: List[str]) -> Dict[str, Any]:
        duration = 0.0
        walk_dist = 0.0
        fare = 0.0
        transfers = 0
        confidences: List[float] = []
        fare_types = set()

        prev_route_id = None

        for i in range(len(path) - 1):
            u, v = path[i], path[i + 1]
            edge_data = self.graph.get_edge_data(u, v)
            if not edge_data:
                continue

            mode = (edge_data.get("mode") or "bus").lower()
            dist = float(edge_data.get("distance_meters", 0.0))
            dur = float(edge_data.get("duration_minutes", ETAEstimator.estimate_minutes(mode, dist)))
            route_id = edge_data.get("route_id") or None

            duration += dur
            if mode == "walk":
                walk_dist += dist

            raw_fare = edge_data.get("fare_estimate")
            if raw_fare is None or (isinstance(raw_fare, (int, float)) and raw_fare < 0):
                edge_fare = FareEstimator.estimate_fare(mode, dist)
                if mode != "walk":
                    fare_types.add("model_estimate")
            else:
                edge_fare = float(raw_fare)
                if mode != "walk":
                    fare_types.add(edge_data.get("fare_type") or "model_estimate")
            fare += edge_fare

            conf = float(edge_data.get("confidence_score", 0.8))
            confidences.append(conf)

            if mode != "walk" and prev_route_id and route_id and route_id != prev_route_id:
                transfers += 1
                duration += 5.0

            if mode != "walk" and route_id:
                prev_route_id = route_id

        avg_conf = round(sum(confidences) / len(confidences), 2) if confidences else 0.75
        if not fare_types:
            agg_fare_type = "verified"
        elif len(fare_types) == 1:
            agg_fare_type = next(iter(fare_types))
        else:
            agg_fare_type = "mixed"

        return {
            "duration_minutes": max(1, int(round(duration))),
            "walk_distance_meters": int(round(walk_dist)),
            "total_fare": round(fare, 2),
            "transfers": transfers,
            "confidence_score": avg_conf,
            "fare_type": agg_fare_type,
        }
