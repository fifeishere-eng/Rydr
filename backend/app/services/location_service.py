import math
import re
from typing import Dict, List, Optional, Set, Tuple
from sqlalchemy.orm import Session
from sqlalchemy import cast, func, or_
from sqlalchemy.types import UserDefinedType
from app.models.transit import BusStop, Edge
from app.schemas.location import NearbyStopObject, OriginObject
from app.services.routing.estimators import ETAEstimator
from app.core.config import settings


class _PostgresGeography(UserDefinedType):
    cache_ok = True

    def get_col_spec(self, **kw):
        return "geography"


def haversine_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371000.0
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2) ** 2
    return 2.0 * r * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def extract_coords(stop: BusStop) -> Tuple[Optional[float], Optional[float]]:
    if stop.latitude is not None and stop.longitude is not None:
        return float(stop.latitude), float(stop.longitude)
    if isinstance(stop.geom, str):
        m = re.search(r"POINT\s*\(\s*([-0-9.]+)\s+([-0-9.]+)\s*\)", stop.geom)
        if m:
            return float(m.group(2)), float(m.group(1))
    return None, None


class LocationService:
    def __init__(self, db: Optional[Session]):
        self.db = db

    def _reverse_geocode(self, lat: float, lng: float) -> str:
        # Honest coordinate description when resolving GPS locally without blocking on external geocoders.
        return f"Location near {lat:.4f}, {lng:.4f}"

    def _calculate_confidence(self, accuracy: float) -> float:
        return max(0.0, min(100.0, 100.0 - (accuracy / 2.0)))

    def _find_nearest_stops(
        self, lat: float, lng: float, limit: int = 5, max_distance_meters: Optional[float] = None
    ) -> List[Tuple[BusStop, float, float, float]]:
        if self.db is None:
            return []

        dialect_name = self.db.bind.dialect.name if self.db.bind is not None else "sqlite"

        if dialect_name == "postgresql":
            target_geom = func.ST_SetSRID(func.ST_MakePoint(lng, lat), 4326)
            dist_expr = func.ST_Distance(
                cast(func.ST_SetSRID(BusStop.geom, 4326), _PostgresGeography()),
                cast(target_geom, _PostgresGeography()),
            ).label("distance")
            rows = (
                self.db.query(BusStop, dist_expr)
                .filter(BusStop.status == "active")
                .order_by(BusStop.geom.op("<->")(target_geom))
                .limit(max(limit * 3, 15))
                .all()
            )
            results: List[Tuple[BusStop, float, float, float]] = []
            for row in rows:
                stop = row.BusStop
                dist = float(row.distance)
                if max_distance_meters is not None and dist > max_distance_meters:
                    continue
                stop_lat, stop_lng = extract_coords(stop)
                if stop_lat is None or stop_lng is None:
                    stop_lat = float(self.db.scalar(func.ST_Y(stop.geom)))
                    stop_lng = float(self.db.scalar(func.ST_X(stop.geom)))
                results.append((stop, dist, stop_lat, stop_lng))
                if len(results) >= limit:
                    break
            return results

        # SQLite / portable Haversine nearest-stops lookup
        stops = self.db.query(BusStop).filter(BusStop.status == "active").all()
        candidates: List[Tuple[BusStop, float, float, float]] = []
        for stop in stops:
            s_lat, s_lng = extract_coords(stop)
            if s_lat is None or s_lng is None:
                continue
            d = haversine_meters(lat, lng, s_lat, s_lng)
            if max_distance_meters is not None and d > max_distance_meters:
                continue
            candidates.append((stop, d, s_lat, s_lng))

        candidates.sort(key=lambda item: item[1])
        return candidates[:limit]

    def _find_nearest_stop(
        self, lat: float, lng: float
    ) -> Tuple[Optional[BusStop], Optional[float], Optional[float], Optional[float]]:
        matches = self._find_nearest_stops(lat, lng, limit=1, max_distance_meters=None)
        if not matches:
            return None, None, None, None
        return matches[0]

    def get_nearby_stops(
        self,
        lat: float,
        lng: float,
        limit: int = 5,
        radius_meters: float = 5000.0,
    ) -> List[NearbyStopObject]:
        """
        Returns actual nearby Rydr transit stops from the database with approximate distance,
        estimated walk time, supported transport modes, and verified route connectivity.
        Never fabricates live vehicle arrival times.
        """
        matches = self._find_nearest_stops(lat, lng, limit=limit, max_distance_meters=radius_meters)
        if not matches or self.db is None:
            return []

        stop_ids = [stop.id for stop, _, _, _ in matches]
        edges = (
            self.db.query(Edge)
            .filter(
                Edge.status == "active",
                or_(Edge.origin_stop_id.in_(stop_ids), Edge.dest_stop_id.in_(stop_ids)),
            )
            .all()
        )

        modes_by_stop: Dict[str, Set[str]] = {sid: set() for sid in stop_ids}
        routes_by_stop: Dict[str, Set[str]] = {sid: set() for sid in stop_ids}
        for edge in edges:
            mode = (edge.transport_type or "").strip().lower()
            if mode == "walk":
                continue
            for sid in (edge.origin_stop_id, edge.dest_stop_id):
                if sid in modes_by_stop:
                    if mode:
                        modes_by_stop[sid].add(mode)
                    if edge.route_id:
                        routes_by_stop[sid].add(str(edge.route_id))

        mode_order = ["brt", "bus", "danfo", "keke", "ferry"]
        output: List[NearbyStopObject] = []
        for stop, dist_m, s_lat, s_lng in matches:
            st = (stop.stop_type or "stop").strip().lower()
            is_terminal = st == "terminal"
            stop_modes = sorted(
                modes_by_stop.get(stop.id, set()),
                key=lambda m: mode_order.index(m) if m in mode_order else 99,
            )
            route_count = len(routes_by_stop.get(stop.id, set()))
            output.append(
                NearbyStopObject(
                    id=stop.id,
                    name=stop.name,
                    stop_type=st,
                    category="bus_terminal" if is_terminal else "bus_stop",
                    category_label="Bus terminal" if is_terminal else "Bus stop",
                    administrative_area=stop.administrative_area,
                    city=stop.city or "Lagos",
                    latitude=s_lat,
                    longitude=s_lng,
                    distance_meters=int(round(dist_m)),
                    walk_minutes=ETAEstimator.estimate_minutes("walk", dist_m),
                    modes=stop_modes,
                    route_count=route_count,
                    connected_to_network=route_count > 0 or len(stop_modes) > 0,
                )
            )
        return output

    def resolve_origin(self, lat: float, lng: float, accuracy: float) -> OriginObject:
        confidence = self._calculate_confidence(accuracy)
        stop, distance, stop_lat, stop_lng = self._find_nearest_stop(lat, lng)
        max_snap = settings.MAX_SNAP_DISTANCE_METERS

        if stop is not None and distance is not None and distance <= max_snap:
            return OriginObject(
                id=stop.id,
                name=stop.name,
                latitude=stop_lat if stop_lat is not None else lat,
                longitude=stop_lng if stop_lng is not None else lng,
                type="Bus Stop",
                accuracy_meters=accuracy,
                snapped=True,
                distance_to_bus_stop=round(distance, 2),
                bus_stop_id=stop.id,
                confidence_score=confidence,
                resolved_address=stop.administrative_area or stop.city,
            )

        address = self._reverse_geocode(lat, lng)
        return OriginObject(
            id=None,
            name=address,
            latitude=lat,
            longitude=lng,
            type="Custom",
            accuracy_meters=accuracy,
            snapped=False,
            distance_to_bus_stop=round(distance, 2) if distance is not None else None,
            bus_stop_id=stop.id if stop is not None else None,
            confidence_score=confidence,
            resolved_address=address,
        )
