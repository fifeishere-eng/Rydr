from abc import ABC, abstractmethod
from typing import List, Optional, Tuple, Union
import math
import networkx as nx


def haversine_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371000.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2) ** 2
    return 2.0 * r * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


class SpatialIndex(ABC):
    @abstractmethod
    def find_nearest_nodes(
        self,
        lat: float,
        lng: float,
        k: int = 3,
        max_distance_meters: float = 2000.0,
    ) -> List[Tuple[str, float]]:
        """
        Finds up to k nearest transit stop nodes to the given coordinate within max_distance_meters.
        Returns a list of tuples: (node_id, distance_meters) sorted ascending by distance.
        """
        pass

    def find_nearest_node_any_distance(
        self, lat: float, lng: float
    ) -> Optional[Tuple[str, str, float]]:
        """
        Optional diagnostic helper returning (node_id, node_name, distance_meters) for the
        closest real transit stop in the graph regardless of distance threshold.
        """
        return None


class NetworkXSpatialIndex(SpatialIndex):
    """
    In-memory spatial index using Haversine distance over transit stop nodes in the active graph.
    Skips temporary injected custom origin/destination nodes (`type == "Custom"`).
    """

    def __init__(self, graph: Union[nx.DiGraph, nx.MultiDiGraph]):
        self.graph = graph

    def find_nearest_nodes(
        self,
        lat: float,
        lng: float,
        k: int = 3,
        max_distance_meters: float = 2000.0,
    ) -> List[Tuple[str, float]]:
        distances: List[Tuple[str, float]] = []
        for node_id, data in self.graph.nodes(data=True):
            if data.get("type") == "Custom":
                continue
            if "lat" in data and "lng" in data:
                dist = haversine_meters(lat, lng, float(data["lat"]), float(data["lng"]))
                if dist <= max_distance_meters:
                    distances.append((node_id, dist))

        distances.sort(key=lambda x: x[1])
        return distances[:k]

    def find_nearest_node_any_distance(
        self, lat: float, lng: float
    ) -> Optional[Tuple[str, str, float]]:
        best: Optional[Tuple[str, str, float]] = None
        for node_id, data in self.graph.nodes(data=True):
            if data.get("type") == "Custom":
                continue
            if "lat" in data and "lng" in data:
                dist = haversine_meters(lat, lng, float(data["lat"]), float(data["lng"]))
                if best is None or dist < best[2]:
                    best = (node_id, str(data.get("name") or node_id), dist)
        return best
