import networkx as nx
from typing import Tuple, List, Optional
from app.services.routing.spatial_index import SpatialIndex
from app.services.routing.estimators import ETAEstimator
import uuid

class FirstLastMileResolver:
    def __init__(self, graph: nx.DiGraph, spatial_index: SpatialIndex):
        self.graph = graph
        self.spatial_index = spatial_index

    def resolve_and_inject(self, lat: float, lng: float, stop_id: Optional[str] = None, is_origin: bool = True) -> str:
        """
        Dynamically connects a custom coordinate to the graph via temporary walking edges.
        Returns the node_id to be used in routing.
        """
        if stop_id and stop_id in self.graph:
            return stop_id
            
        # Create a temporary node for the user's location
        temp_node_id = f"{'origin' if is_origin else 'dest'}_{uuid.uuid4().hex[:8]}"
        self.graph.add_node(
            temp_node_id, 
            name="Your Location" if is_origin else "Destination", 
            lat=lat, 
            lng=lng, 
            type="Custom"
        )
        
        # Find nearest stops
        nearest_stops = self.spatial_index.find_nearest_nodes(lat, lng, k=3, max_distance_meters=1500.0)
        
        if not nearest_stops:
            # If no stops nearby, we might just leave it disconnected and routing will fail gracefully
            return temp_node_id
            
        for stop_id, dist_meters in nearest_stops:
            walk_duration = ETAEstimator.estimate_minutes('walk', dist_meters)
            
            if is_origin:
                self.graph.add_edge(
                    temp_node_id, 
                    stop_id, 
                    mode="walk", 
                    distance_meters=dist_meters, 
                    duration_minutes=walk_duration,
                    weight=walk_duration,
                    fare_estimate=0.0
                )
            else:
                self.graph.add_edge(
                    stop_id, 
                    temp_node_id, 
                    mode="walk", 
                    distance_meters=dist_meters, 
                    duration_minutes=walk_duration,
                    weight=walk_duration,
                    fare_estimate=0.0
                )
                
        return temp_node_id
