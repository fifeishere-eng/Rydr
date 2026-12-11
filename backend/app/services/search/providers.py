import abc
from difflib import SequenceMatcher
import re
from typing import List, Optional
from sqlalchemy.orm import Session
from sqlalchemy import and_, or_
from app.models.transit import BusStop, BusStopAlias
from app.models.location import SavedLocation
from app.schemas.search import AddressComponents, SearchResult
from app.services.location_service import extract_coords
from app.services.search.geocoding import CATEGORY_LABELS, normalize_spelling_variations


def _stop_category(stop_type: Optional[str]) -> str:
    st = (stop_type or "stop").strip().lower()
    if st == "terminal":
        return "bus_terminal"
    return "bus_stop"


def _stop_subtitle(stop: BusStop, alias_note: Optional[str] = None) -> str:
    parts = [p for p in [stop.administrative_area, stop.city or "Lagos"] if p]
    base = ", ".join(dict.fromkeys(parts)) if parts else "Lagos"
    if alias_note:
        return f"Also known as {alias_note} · {base}"
    return base


class SearchProvider(abc.ABC):
    @abc.abstractmethod
    def search(self, tokens: List[str], user_id: Optional[str] = None) -> List[SearchResult]:
        pass


class LocalSearchProvider(SearchProvider):
    """Searches Rydr's internal saved places, curated bus stops, bus terminals, and stop aliases."""

    def __init__(self, db: Session):
        self.db = db

    def search(self, tokens: List[str], user_id: Optional[str] = None) -> List[SearchResult]:
        results: List[SearchResult] = []
        if not tokens:
            return results

        raw_phrase = " ".join(tokens)
        norm_phrase, spelling_changed = normalize_spelling_variations(raw_phrase)
        effective_tokens = [t for t in re.split(r"[\s,]+", norm_phrase.lower()) if t] or tokens
        full_query_like = f"%{' '.join(effective_tokens)}%"

        # 1. Search SavedLocations (if authenticated user_id provided)
        if user_id:
            saved = (
                self.db.query(SavedLocation)
                .filter(
                    SavedLocation.user_id == user_id,
                    or_(
                        SavedLocation.name.ilike(full_query_like),
                        SavedLocation.address.ilike(full_query_like),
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
                        subtitle=s.address,
                        category="saved",
                        category_label=CATEGORY_LABELS["saved"],
                        precision="building",
                        provider="user_saved",
                        provider_id=s.id,
                        address_components=AddressComponents(
                            city=s.city or "Lagos",
                            state="Lagos",
                            country="Nigeria",
                        ),
                        is_transit_stop=False,
                        bus_stop_id=None,
                    )
                )

        # 2. Search BusStops (match full string OR all tokens across name + administrative_area)
        token_filters = [
            or_(
                BusStop.name.ilike(f"%{tok}%"),
                BusStop.administrative_area.ilike(f"%{tok}%"),
            )
            for tok in effective_tokens[:5]
        ]
        stops = (
            self.db.query(BusStop)
            .filter(
                BusStop.status == "active",
                or_(
                    BusStop.name.ilike(full_query_like),
                    BusStop.administrative_area.ilike(full_query_like),
                    and_(*token_filters),
                ),
            )
            .limit(40)
            .all()
        )
        seen_stop_ids = set()
        for stop in stops:
            lat, lng = extract_coords(stop)
            if lat is None or lng is None:
                continue
            seen_stop_ids.add(stop.id)
            cat = _stop_category(stop.stop_type)
            cat_label = CATEGORY_LABELS[cat]
            results.append(
                SearchResult(
                    id=stop.id,
                    name=stop.name,
                    type="Bus Stop" if cat == "bus_stop" else "Bus Terminal",
                    latitude=lat,
                    longitude=lng,
                    subtitle=_stop_subtitle(stop),
                    category=cat,
                    category_label=cat_label,
                    precision="bus_stop",
                    is_exact=not spelling_changed,
                    confidence="high" if not spelling_changed else "medium",
                    needs_pin_confirmation=spelling_changed,
                    spelling_corrected=spelling_changed,
                    provider="rydr_transit",
                    provider_id=stop.id,
                    address_components=AddressComponents(
                        lga=stop.administrative_area,
                        city=stop.city or "Lagos",
                        state="Lagos",
                        country="Nigeria",
                    ),
                    is_transit_stop=True,
                    bus_stop_id=stop.id,
                )
            )

        # 3. Search BusStopAliases (match full phrase OR all tokens)
        alias_token_filters = [BusStopAlias.alias.ilike(f"%{tok}%") for tok in effective_tokens[:5]]
        aliases = (
            self.db.query(BusStopAlias)
            .join(BusStopAlias.bus_stop)
            .filter(
                BusStop.status == "active",
                or_(
                    BusStopAlias.alias.ilike(full_query_like),
                    and_(*alias_token_filters),
                ),
            )
            .limit(25)
            .all()
        )
        for alias in aliases:
            if alias.bus_stop_id in seen_stop_ids:
                continue
            lat, lng = extract_coords(alias.bus_stop)
            if lat is None or lng is None:
                continue
            seen_stop_ids.add(alias.bus_stop_id)
            cat = _stop_category(alias.bus_stop.stop_type)
            cat_label = CATEGORY_LABELS[cat]
            results.append(
                SearchResult(
                    id=alias.bus_stop_id,
                    name=alias.bus_stop.name,
                    type="Bus Stop" if cat == "bus_stop" else "Bus Terminal",
                    latitude=lat,
                    longitude=lng,
                    subtitle=_stop_subtitle(alias.bus_stop, alias_note=alias.alias),
                    category=cat,
                    category_label=cat_label,
                    precision="bus_stop",
                    is_exact=not spelling_changed,
                    confidence="high" if not spelling_changed else "medium",
                    needs_pin_confirmation=spelling_changed,
                    spelling_corrected=spelling_changed,
                    provider="rydr_transit",
                    provider_id=alias.bus_stop_id,
                    address_components=AddressComponents(
                        lga=alias.bus_stop.administrative_area,
                        city=alias.bus_stop.city or "Lagos",
                        state="Lagos",
                        country="Nigeria",
                    ),
                    is_transit_stop=True,
                    bus_stop_id=alias.bus_stop_id,
                )
            )

        # 4. Fuzzy spelling fallback against curated active stops when exact ILIKE returned no transit stop
        if not seen_stop_ids and len(norm_phrase) >= 4 and not any(t[0].isdigit() for t in effective_tokens):
            active_stops = (
                self.db.query(BusStop)
                .filter(BusStop.status == "active")
                .limit(100)
                .all()
            )
            q_words = [w for w in effective_tokens if len(w) >= 3]
            for stop in active_stops:
                stop_words = [
                    w
                    for w in re.split(
                        r"[^a-z0-9]+",
                        f"{stop.name or ''} {stop.administrative_area or ''}".lower(),
                    )
                    if len(w) >= 3
                ]
                if not q_words or not stop_words:
                    continue
                word_scores = [
                    max(SequenceMatcher(None, qw, sw).ratio() for sw in stop_words)
                    for qw in q_words
                ]
                if all(sc >= 0.80 for sc in word_scores):
                    lat, lng = extract_coords(stop)
                    if lat is None or lng is None:
                        continue
                    seen_stop_ids.add(stop.id)
                    cat = _stop_category(stop.stop_type)
                    cat_label = CATEGORY_LABELS[cat]
                    results.append(
                        SearchResult(
                            id=stop.id,
                            name=stop.name,
                            type="Bus Stop" if cat == "bus_stop" else "Bus Terminal",
                            latitude=lat,
                            longitude=lng,
                            subtitle=_stop_subtitle(stop),
                            category=cat,
                            category_label=cat_label,
                            precision="bus_stop",
                            precision_note="Matched spelling variation — confirm this is your intended stop.",
                            is_exact=False,
                            confidence="medium",
                            needs_pin_confirmation=True,
                            spelling_corrected=True,
                            provider="rydr_transit",
                            provider_id=stop.id,
                            address_components=AddressComponents(
                                lga=stop.administrative_area,
                                city=stop.city or "Lagos",
                                state="Lagos",
                                country="Nigeria",
                            ),
                            is_transit_stop=True,
                            bus_stop_id=stop.id,
                        )
                    )

        return results


class NullPlacesProvider(SearchProvider):
    """Kept for backward compatibility with older imports; external search is handled via GeocodingProvider."""

    def search(self, tokens: List[str], user_id: Optional[str] = None) -> List[SearchResult]:
        return []
