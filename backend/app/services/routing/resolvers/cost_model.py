from typing import Dict, Any, Optional
from .travel_time import TravelTimeEstimate
from app.schemas.journey import RoutingPreferences
from app.services.routing.path_metrics import WalkingPolicy


class FinalEdgeCost:
    def __init__(self, cost_value: float, travel_estimate: TravelTimeEstimate, confidence_score: float):
        self.cost_value = cost_value
        self.travel_estimate = travel_estimate
        self.confidence_score = confidence_score


class CostModel:
    """
    Determines *how desirable* a traversal is, influenced by user preferences,
    progressive walking penalties, transfer friction, and corridor reliability.
    """

    # Base penalty values
    TRANSFER_PENALTY_MINUTES = 5.0
    WALKING_MULTIPLIER = 1.5  # Comfortable walking feels like 1.5x seated travel time
    RELIABILITY_PENALTY_MULTIPLIER = 1.2  # Penalize low-confidence corridors

    @classmethod
    def calculate(
        cls,
        edge_data: Dict[str, Any],
        travel_estimate: TravelTimeEstimate,
        is_transfer: bool,
        preferences: RoutingPreferences,
        walking_policy: Optional[WalkingPolicy] = None,
        walk_kind: str = "transfer",
    ) -> FinalEdgeCost:
        if not travel_estimate.is_possible:
            return FinalEdgeCost(float("inf"), travel_estimate, 0.0)

        mode = str(edge_data.get("mode") or "bus").strip().lower()

        # 1. Base Time Cost & Progressive Walking Cost
        if mode == "walk":
            policy = walking_policy or WalkingPolicy.from_settings(preferences)
            dist_meters = float(edge_data.get("distance_meters", 0.0))
            cost = policy.walk_edge_cost(
                duration_minutes=travel_estimate.total_minutes,
                distance_meters=dist_meters,
                walk_kind=walk_kind,
                minimize_walking=bool(preferences.minimize_walking),
            )
            if cost == float("inf"):
                return FinalEdgeCost(float("inf"), travel_estimate, 0.0)
            return FinalEdgeCost(cost, travel_estimate, 1.0)

        cost = travel_estimate.total_minutes

        # 2. Transfer Penalty
        if is_transfer:
            cost += cls.TRANSFER_PENALTY_MINUTES

        # 3. Reliability Penalty & Confidence Scoring
        confidence = cls._calculate_confidence(edge_data, mode)
        if confidence < 0.7:
            cost *= cls.RELIABILITY_PENALTY_MULTIPLIER

        return FinalEdgeCost(cost, travel_estimate, confidence)

    @staticmethod
    def _calculate_confidence(edge_data: Dict[str, Any], mode: str) -> float:
        if mode == "walk":
            return 1.0

        explicit = edge_data.get("confidence_score")
        if explicit is not None and explicit != "":
            try:
                return max(0.0, min(1.0, float(explicit)))
            except (TypeError, ValueError):
                pass

        freq = edge_data.get("frequency_minutes")
        if not freq:
            return 0.5

        if freq <= 10:
            return 0.95
        elif freq <= 30:
            return 0.8
        else:
            return 0.6
