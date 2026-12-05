import math
import re
from typing import Optional, Tuple
from sqlalchemy.orm import Session
from sqlalchemy import cast, func
from sqlalchemy.types import UserDefinedType
from app.models.transit import BusStop
from app.schemas.location import OriginObject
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
    return 2.0 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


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
        # Honest coordinate description when no external geocoding API key is configured.
        return f"Location near {lat:.4f}, {lng:.4f}"

    def _calculate_confidence(self, accuracy: float) -> float:
        return max(0.0, min(100.0, 100.0 - (accuracy / 2.0)))

    def _find_nearest_stop(self, lat: float, lng: float) -> Tuple[Optional[BusStop], Optional[float], Optional[float], Optional[float]]:
        if self.db is None:
            return None, None, None, None

        dialect_name = self.db.bind.dialect.name if self.db.bind is not None else "sqlite"

        if dialect_name == "postgresql":
            target_geom = func.ST_SetSRID(func.ST_MakePoint(lng, lat), 4326)
            nearest = (
                self.db.query(
                    BusStop,
                    func.ST_Distance(
                        cast(func.ST_SetSRID(BusStop.geom, 4326), _PostgresGeography()),
                        cast(target_geom, _PostgresGeography()),
                    ).label("distance"),
                )
                .filter(BusStop.status == "active")
                .order_by(BusStop.geom.op("<->")(target_geom))
                .first()
            )
            if not nearest:
                return None, None, None, None
            stop = nearest.BusStop
            stop_lat, stop_lng = extract_coords(stop)
            if stop_lat is None or stop_lng is None:
                stop_lat = self.db.scalar(func.ST_Y(stop.geom))
                stop_lng = self.db.scalar(func.ST_X(stop.geom))
            return stop, float(nearest.distance), stop_lat, stop_lng

        # SQLite / portable Haversine nearest-stop lookup
        stops = self.db.query(BusStop).filter(BusStop.status == "active").all()
        best_stop = None
        best_dist = float("inf")
        best_lat = None
        best_lng = None

        for stop in stops:
            s_lat, s_lng = extract_coords(stop)
            if s_lat is None or s_lng is None:
                continue
            d = haversine_meters(lat, lng, s_lat, s_lng)
            if d < best_dist:
                best_dist = d
                best_stop = stop
                best_lat = s_lat
                best_lng = s_lng

        if best_stop is None:
            return None, None, None, None
        return best_stop, best_dist, best_lat, best_lng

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
