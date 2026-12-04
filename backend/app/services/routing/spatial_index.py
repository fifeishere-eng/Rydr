from abc import ABC, abstractmethod
from typing import List, Tuple, Dict, Any
import networkx as nx
import math

class SpatialIndex(ABC):
    @abstractmethod
    def find_nearest_nodes(self, lat: float, lng: float, k: int = 3, max_distance_meters: float = 2000.0) -> List[Tuple[str, float]]:
        """
        Finds the k nearest nodes to the given coordinate within the max distance.
        Returns a list of tuples: (node_id, distance_meters)
        """
        pass

class NetworkXSpatialIndex(SpatialIndex):
    """
    In-memory spatial index using brute-force haversine for the MVP graph.
    In production with 10k+ nodes, this would be replaced with a KDTree or PostGIS queries.
    """
    def __init__(self, graph: nx.DiGraph):
        self.graph = graph
        
    def find_nearest_nodes(self, lat: float, lng: float, k: int = 3, max_distance_meters: float = 2000.0) -> List[Tuple[str, float]]:
        def haversine(lat1, lon1, lat2, lon2):
            R = 6371000
            phi1, phi2 = math.radians(lat1), math.radians(lat2)
            dphi = math.radians(lat2 - lat1)
            dlambda = math.radians(lon2 - lon1)
            a = math.sin(dphi/2)**2 + math.cos(phi1)*math.cos(phi2)*math.sin(dlambda/2)**2
            return 2 * R * math.atan2(math.sqrt(a), math.sqrt(1 - a))
            
        distances = []
        for node_id, data in self.graph.nodes(data=True):
            if 'lat' in data and 'lng' in data:
                dist = haversine(lat, lng, data['lat'], data['lng'])
                if dist <= max_distance_meters:
                    distances.append((node_id, dist))
                    
        distances.sort(key=lambda x: x[1])
        return distances[:k]
