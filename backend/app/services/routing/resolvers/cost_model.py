from typing import Dict, Any
from .travel_time import TravelTimeEstimate
from app.schemas.journey import RoutingPreferences

class FinalEdgeCost:
    def __init__(self, cost_value: float, travel_estimate: TravelTimeEstimate, confidence_score: float):
        self.cost_value = cost_value
        self.travel_estimate = travel_estimate
        self.confidence_score = confidence_score

class CostModel:
    """
    Determines *how desirable* a traversal is, influenced by user preferences and penalties.
    """
    
    # Base penalty values
    TRANSFER_PENALTY_MINUTES = 5.0
    WALKING_MULTIPLIER = 1.5 # Walking 10 mins feels like 15 mins of sitting on a bus
    RELIABILITY_PENALTY_MULTIPLIER = 1.2 # If service is low frequency, penalize the cost
    
    @classmethod
    def calculate(
        cls, 
        edge_data: Dict[str, Any], 
        travel_estimate: TravelTimeEstimate, 
        is_transfer: bool,
        preferences: RoutingPreferences
    ) -> FinalEdgeCost:
        
        if not travel_estimate.is_possible:
            return FinalEdgeCost(float('inf'), travel_estimate, 0.0)
            
        mode = edge_data.get('mode', 'walk')
        
        # 1. Base Time Cost (Physical traversal + wait time)
        cost = travel_estimate.total_minutes
        
        # 2. Preference Adjustments
        if mode == 'walk':
            cost *= cls.WALKING_MULTIPLIER
            if preferences.minimize_walking:
                cost *= 2.0 # Heavily penalize walking if user wants to minimize it
                
        # 3. Transfer Penalty
        if is_transfer and mode != 'walk':
            cost += cls.TRANSFER_PENALTY_MINUTES
            
        # 4. Reliability Penalty & Confidence Scoring
        confidence = cls._calculate_confidence(edge_data, mode)
        
        if confidence < 0.7:
            # Low confidence (e.g. low frequency Danfo) increases the perceived cost of the route
            cost *= cls.RELIABILITY_PENALTY_MULTIPLIER
            
        return FinalEdgeCost(cost, travel_estimate, confidence)
        
    @staticmethod
    def _calculate_confidence(edge_data: Dict[str, Any], mode: str) -> float:
        if mode == 'walk':
            return 1.0 # Walking is extremely reliable
            
        freq = edge_data.get('frequency_minutes')
        
        if not freq:
            return 0.5 # Unknown frequency, highly unreliable
            
        if freq <= 10:
            return 0.95 # High frequency BRT, very reliable
        elif freq <= 30:
            return 0.8
        else:
            return 0.6 # Low frequency, higher risk of delay
