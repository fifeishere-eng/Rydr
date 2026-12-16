import networkx as nx
from typing import List, Dict, Any, Tuple, Union
from app.schemas.journey import RoutingPreferences
from app.services.routing.graph_provider import ensure_multidigraph
from app.services.routing.path_metrics import (
    CandidatePath,
    EvaluatedPath,
    WalkingPolicy,
    evaluate_path_metrics,
)


class RouteScoringEngine:
    def __init__(self, graph: Union[nx.DiGraph, nx.MultiDiGraph]):
        self.graph: nx.MultiDiGraph = ensure_multidigraph(graph)

    def score_and_rank_paths(
        self, candidate_paths: List[CandidatePath], prefs: RoutingPreferences
    ) -> List[Tuple[CandidatePath, float, Dict[str, Any]]]:
        """
        Scores candidate paths using unified path metrics, progressive per-category
        walking penalties, reliability/simplicity weighting, and walk-only suppression
        so a long free walk never beats a sensible public transport journey.
        Returns sorted tuples: (path, score, metadata). Lower score is better.
        """
        policy = WalkingPolicy.from_settings(prefs)

        evaluated_items: List[Tuple[CandidatePath, EvaluatedPath]] = []
        for path in candidate_paths:
            ev = evaluate_path_metrics(self.graph, path)
            if not ev.legs:
                continue
            if prefs.max_transfers is not None and ev.transfers > prefs.max_transfers:
                continue
            # Independently enforce all five walking constraints even when called without generation:
            # direct, access, per-transfer-leg, egress, and cumulative total walk.
            if ev.total_walking_meters > policy.max_total_walk_meters + 1e-6:
                continue
            if ev.is_walk_only and ev.total_walking_meters > policy.max_direct_walk_meters + 1e-6:
                continue
            if ev.access_walk_meters > policy.max_access_walk_meters + 1e-6:
                continue
            if ev.max_single_transfer_walk_meters > policy.max_transfer_walk_meters + 1e-6:
                continue
            if ev.egress_walk_meters > policy.max_egress_walk_meters + 1e-6:
                continue
            evaluated_items.append((path, ev))

        if not evaluated_items:
            return []

        has_transit_option = any(not ev.is_walk_only for _, ev in evaluated_items)

        w_time = 1.0
        w_transfer = 6.0
        w_cost = 0.04
        w_leg = 1.5
        w_conf = 8.0

        if prefs.prefer_fastest:
            w_time = 2.0
        if prefs.prefer_cheapest:
            w_cost = 0.20
            w_time = 0.60
            w_transfer = 4.0
            w_leg = 1.0

        scored_paths: List[Tuple[CandidatePath, float, Dict[str, Any]]] = []
        for path, ev in evaluated_items:
            walk_penalty = sum(
                policy.progressive_walk_score(
                    leg.distance_meters,
                    "direct" if ev.is_walk_only else (leg.walk_kind or "transfer"),
                    minimize_walking=bool(prefs.minimize_walking),
                )
                for leg in ev.legs
                if leg.mode == "walk"
            )

            # Never let a walk longer than the comfortable direct-walk threshold beat a
            # sensible public transport option (even when prefer_cheapest=True).
            walk_only_suppression = 0.0
            if (
                ev.is_walk_only
                and has_transit_option
                and ev.total_walking_meters > policy.direct_walk_prefer_transit_meters
            ):
                excess_m = ev.total_walking_meters - policy.direct_walk_prefer_transit_meters
                walk_only_suppression = 25.0 + (excess_m / 100.0) * 5.0

            confidence_penalty = max(0.0, 1.0 - ev.confidence_score) * w_conf
            simplicity_penalty = max(0, ev.leg_count - 1) * w_leg

            score = (
                ev.total_duration_minutes * w_time
                + ev.transfers * w_transfer
                + walk_penalty
                + walk_only_suppression
                + ev.total_fare * w_cost
                + confidence_penalty
                + simplicity_penalty
            )

            metadata: Dict[str, Any] = {
                "duration_minutes": ev.total_duration_minutes,
                "walk_distance_meters": ev.total_walking_meters,
                "access_walk_meters": ev.access_walk_meters,
                "transfer_walk_meters": ev.transfer_walk_meters,
                "max_single_transfer_walk_meters": ev.max_single_transfer_walk_meters,
                "egress_walk_meters": ev.egress_walk_meters,
                "direct_walk_meters": ev.direct_walk_meters,
                "total_fare": ev.total_fare,
                "transfers": ev.transfers,
                "confidence_score": ev.confidence_score,
                "fare_type": ev.fare_type,
                "verification_status": ev.verification_status,
                "is_walk_only": ev.is_walk_only,
                "leg_count": ev.leg_count,
            }
            scored_paths.append((path, round(score, 4), metadata))

        scored_paths.sort(key=lambda x: (x[1], x[2]["duration_minutes"], x[2]["total_fare"]))
        return scored_paths

    def _extract_path_metadata(self, path: CandidatePath) -> Dict[str, Any]:
        ev = evaluate_path_metrics(self.graph, path)
        return {
            "duration_minutes": ev.total_duration_minutes,
            "walk_distance_meters": ev.total_walking_meters,
            "access_walk_meters": ev.access_walk_meters,
            "transfer_walk_meters": ev.transfer_walk_meters,
            "max_single_transfer_walk_meters": ev.max_single_transfer_walk_meters,
            "egress_walk_meters": ev.egress_walk_meters,
            "direct_walk_meters": ev.direct_walk_meters,
            "total_fare": ev.total_fare,
            "transfers": ev.transfers,
            "confidence_score": ev.confidence_score,
            "fare_type": ev.fare_type,
            "verification_status": ev.verification_status,
            "is_walk_only": ev.is_walk_only,
            "leg_count": ev.leg_count,
        }
