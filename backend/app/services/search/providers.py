import abc
from typing import List, Optional
from sqlalchemy.orm import Session
from sqlalchemy import or_
from app.models.transit import BusStop, BusStopAlias
from app.models.location import SavedLocation
from app.schemas.search import SearchResult
from app.services.location_service import extract_coords


class SearchProvider(abc.ABC):
    @abc.abstractmethod
    def search(self, tokens: List[str], user_id: Optional[str] = None) -> List[SearchResult]:
        pass


class LocalSearchProvider(SearchProvider):
    def __init__(self, db: Session):
        self.db = db

    def search(self, tokens: List[str], user_id: Optional[str] = None) -> List[SearchResult]:
        results: List[SearchResult] = []
        if not tokens:
            return results

        query_str = f"%{' '.join(tokens)}%"

        # 1. Search SavedLocations (if user_id provided)
        if user_id:
            saved = (
                self.db.query(SavedLocation)
                .filter(
                    SavedLocation.user_id == user_id,
                    or_(
                        SavedLocation.name.ilike(query_str),
                        SavedLocation.address.ilike(query_str),
                    ),
                )
                .all()
            )
            for s in saved:
                results.append(
                    SearchResult(
                        id=s.id,
                        name=s.name,
                        type="Saved",
                        latitude=float(s.latitude),
                        longitude=float(s.longitude),
                    )
                )

        # 2. Search BusStops (by name or administrative_area)
        stops = (
            self.db.query(BusStop)
            .filter(
                BusStop.status == "active",
                or_(
                    BusStop.name.ilike(query_str),
                    BusStop.administrative_area.ilike(query_str),
                ),
            )
            .limit(40)
            .all()
        )
        seen_ids = {r.id for r in results}
        for stop in stops:
            lat, lng = extract_coords(stop)
            if lat is None or lng is None:
                continue
            seen_ids.add(stop.id)
            results.append(
                SearchResult(
                    id=stop.id,
                    name=stop.name,
                    type="Bus Stop",
                    latitude=lat,
                    longitude=lng,
                )
            )

        # 3. Search BusStopAliases
        aliases = (
            self.db.query(BusStopAlias)
            .join(BusStopAlias.bus_stop)
            .filter(
                BusStopAlias.alias.ilike(query_str),
                BusStop.status == "active",
            )
            .limit(25)
            .all()
        )
        for alias in aliases:
            if alias.bus_stop_id in seen_ids:
                continue
            lat, lng = extract_coords(alias.bus_stop)
            if lat is None or lng is None:
                continue
            seen_ids.add(alias.bus_stop_id)
            results.append(
                SearchResult(
                    id=alias.bus_stop_id,
                    name=f"{alias.bus_stop.name} ({alias.alias})",
                    type="Bus Stop",
                    latitude=lat,
                    longitude=lng,
                )
            )

        return results


class NullPlacesProvider(SearchProvider):
    """Fallback placeholder when external geocoding/places credentials (e.g. Google Places) are not configured."""

    def search(self, tokens: List[str], user_id: Optional[str] = None) -> List[SearchResult]:
        return []
