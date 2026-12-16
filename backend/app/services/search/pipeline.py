from typing import List, Dict, Optional
import re
from sqlalchemy.orm import Session
from app.schemas.search import (
    AddressComponents,
    NearbyTransitStopOption,
    ResolveAddressResponse,
    ReverseGeocodeResponse,
    SearchResult,
    SearchResponse,
)
from app.services.search.providers import LocalSearchProvider, _stop_category, _stop_subtitle
from app.services.search.geocoding import (
    CATEGORY_LABELS,
    GeocodingProvider,
    _haversine_meters,
    get_geocoding_provider,
)
from app.services.search.ranking import RankingEngine, RankingContext
from app.models.search import SearchHistory
from app.models.transit import BusStop
from app.services.location_service import LocationService, extract_coords
from app.services.service_area import (
    STATUS_INVALID_COORDINATES,
    STATUS_OUTSIDE_SERVICE_AREA,
    STATUS_VALID,
    detect_out_of_lagos_intent,
    get_service_area_validator,
    validate_service_area_point,
)


def _name_overlap(a: str, b: str) -> bool:
    tokens_a = {t for t in re.split(r"[^a-z0-9]+", a.lower()) if len(t) >= 3}
    tokens_b = {t for t in re.split(r"[^a-z0-9]+", b.lower()) if len(t) >= 3}
    if not tokens_a or not tokens_b:
        return a.lower().strip() == b.lower().strip()
    overlap = len(tokens_a.intersection(tokens_b))
    return overlap >= max(1, min(len(tokens_a), len(tokens_b)) // 2)


class SearchPipeline:
    def __init__(self, db: Session, geocoding_provider: Optional[GeocodingProvider] = None):
        self.db = db
        self.local_provider = LocalSearchProvider(db)
        self.geocoding_provider = geocoding_provider or get_geocoding_provider()
        self.ranking_engine = RankingEngine()

    def _normalize(self, query: str) -> str:
        normalized = (query or "").lower().strip()
        normalized = re.sub(r"\s+", " ", normalized)
        return normalized

    def _tokenize(self, query: str) -> List[str]:
        return [t for t in re.split(r"[\s,]+", query) if t]

    def _merge_local_and_external(
        self,
        local_results: List[SearchResult],
        external_results: List[SearchResult],
    ) -> List[SearchResult]:
        merged: List[SearchResult] = []
        seen_ids: set[str] = set()

        for item in local_results:
            if item.id not in seen_ids:
                seen_ids.add(item.id)
                merged.append(item)

        transit_locals = [r for r in local_results if r.is_transit_stop]

        for ext in external_results:
            if ext.id in seen_ids:
                continue

            # Only suppress an external OSM transit stop/terminal if Rydr already returned the
            # same curated stop within 500m (preserving Rydr's graph bus_stop_id).
            # Never suppress an external Address, Street, Landmark, or Neighbourhood just because
            # a Rydr bus stop shares the area name (e.g. "Lekki Phase 1").
            if ext.category in ("bus_stop", "bus_terminal"):
                is_duplicate_stop = any(
                    _haversine_meters(ext.latitude, ext.longitude, loc.latitude, loc.longitude) <= 500.0
                    and _name_overlap(ext.name, loc.name)
                    for loc in transit_locals
                )
                if is_duplicate_stop:
                    continue

            seen_ids.add(ext.id)
            merged.append(ext)

        return merged

    def execute(
        self,
        raw_query: str,
        user_id: Optional[str] = None,
        *,
        lat: Optional[float] = None,
        lng: Optional[float] = None,
    ) -> SearchResponse:
        normalized_query = self._normalize(raw_query)
        validator = get_service_area_validator()
        service_area_id = validator.metadata.service_area_id
        if not normalized_query:
            return SearchResponse(
                suggestions=[],
                provider=self.geocoding_provider.provider_id,
                provider_status="ok",
                attribution=self.geocoding_provider.attribution,
                service_area_status=STATUS_VALID,
                service_area_id=service_area_id,
            )

        outside_intent = detect_out_of_lagos_intent(raw_query)
        if outside_intent.is_outside:
            return SearchResponse(
                suggestions=[],
                saved_locations=[],
                recent_searches=[],
                provider=self.geocoding_provider.provider_id,
                provider_status="ok",
                provider_message=None,
                resolution_note=outside_intent.message,
                attribution=None,
                service_area_status=STATUS_OUTSIDE_SERVICE_AREA,
                service_area_message=outside_intent.message,
                service_area_id=service_area_id,
            )

        tokens = self._tokenize(normalized_query)
        local_candidates = self.local_provider.search(tokens, user_id, raw_query=raw_query)

        # Call external geocoder for queries of 3+ chars so short prefixes remain instant and fair-use polite
        if len(normalized_query) >= 3:
            geo_outcome = self.geocoding_provider.autocomplete(
                raw_query.strip(), lat=lat, lng=lng, limit=10
            )
            external_candidates = geo_outcome.results
            provider_id = geo_outcome.provider
            provider_status = geo_outcome.status
            provider_message = geo_outcome.message
            attribution = geo_outcome.attribution
            resolution_note = getattr(geo_outcome, "resolution_note", None)
            matched_query = getattr(geo_outcome, "matched_query", None)
            hn_requested = getattr(geo_outcome, "housenumber_requested", None)
            hn_matched = getattr(geo_outcome, "housenumber_matched", None)
            spelling_corrected = getattr(geo_outcome, "spelling_corrected", None)
            geo_outside = bool(getattr(geo_outcome, "outside_service_area", False))
            geo_outside_msg = getattr(geo_outcome, "outside_service_area_message", None)
        else:
            external_candidates = []
            provider_id = self.geocoding_provider.provider_id
            provider_status = "local_only"
            provider_message = None
            attribution = None
            resolution_note = None
            matched_query = None
            hn_requested = None
            hn_matched = None
            spelling_corrected = None
            geo_outside = False
            geo_outside_msg = None

        unique_candidates = self._merge_local_and_external(local_candidates, external_candidates)
        # Authoritative Lagos State Admin-1 polygon gate across both local and external candidates
        in_area_candidates: List[SearchResult] = []
        rejected_outside = 0
        for cand in unique_candidates:
            check = validator.validate_point(cand.latitude, cand.longitude)
            if check.is_valid:
                cand.service_area_status = STATUS_VALID
                in_area_candidates.append(cand)
            elif check.status == STATUS_OUTSIDE_SERVICE_AREA:
                rejected_outside += 1

        context = RankingContext(
            raw_query=normalized_query,
            user_id=user_id,
            bias_lat=lat,
            bias_lng=lng,
        )
        ranked_results = self.ranking_engine.rank_candidates(in_area_candidates, context)

        # Ensure attribution is surfaced whenever any external result is present
        has_external = any(r.provider not in ("rydr_transit", "user_saved") for r in ranked_results[:15])
        any_spelling_corrected = (
            spelling_corrected
            if spelling_corrected is not None
            else (True if any(r.spelling_corrected for r in ranked_results[:5]) else None)
        )

        if ranked_results:
            sa_status = STATUS_VALID
            sa_message = None
        elif geo_outside or rejected_outside > 0:
            sa_status = STATUS_OUTSIDE_SERVICE_AREA
            sa_message = (
                geo_outside_msg
                or "Matching locations were found outside Lagos State. Rydr currently supports journeys within Lagos State only."
            )
            if not resolution_note:
                resolution_note = sa_message
        else:
            sa_status = "unresolved"
            sa_message = None

        return SearchResponse(
            suggestions=ranked_results[:15],
            saved_locations=[r for r in ranked_results if r.category == "saved"],
            recent_searches=[],
            provider=provider_id,
            provider_status=provider_status,
            provider_message=provider_message,
            attribution=attribution if has_external else None,
            resolution_note=resolution_note,
            matched_query=matched_query,
            housenumber_requested=hn_requested,
            housenumber_matched=hn_matched,
            spelling_corrected=any_spelling_corrected,
            service_area_status=sa_status,
            service_area_message=sa_message,
            service_area_id=service_area_id,
        )

    def reverse_geocode(self, lat: float, lng: float) -> ReverseGeocodeResponse:
        """
        Resolves a map-pinned coordinate into a human-readable address/street/neighbourhood,
        falling back gracefully to nearest known stop context or coordinates if provider is unavailable.
        Enforces authoritative Lagos State Admin-1 service-area validation before upstream lookup.
        """
        validation = validate_service_area_point(lat, lng)
        if validation.status == STATUS_INVALID_COORDINATES:
            raise ValueError(validation.message)

        if not validation.is_valid:
            return ReverseGeocodeResponse(
                location=SearchResult(
                    id=f"pin:{lat:.5f},{lng:.5f}",
                    name="Outside Lagos State",
                    type="Outside Service Area",
                    latitude=lat,
                    longitude=lng,
                    subtitle=f"{lat:.5f}, {lng:.5f} · Outside Lagos service area",
                    category="manual_pin",
                    category_label="Outside Lagos",
                    precision="manual_pin",
                    precision_note=validation.message,
                    is_exact=False,
                    confidence="low",
                    needs_pin_confirmation=True,
                    provider="service_area_validator",
                    provider_id=f"pin:{lat:.5f},{lng:.5f}",
                    address_components=None,
                    is_transit_stop=False,
                    bus_stop_id=None,
                    service_area_status=STATUS_OUTSIDE_SERVICE_AREA,
                ),
                provider="service_area_validator",
                provider_status=STATUS_OUTSIDE_SERVICE_AREA,
                attribution=None,
                in_service_area=False,
                service_area_status=STATUS_OUTSIDE_SERVICE_AREA,
                service_area_message=validation.message,
                service_area_id=validation.service_area_id,
            )

        geo_outcome = self.geocoding_provider.reverse(lat, lng)
        if geo_outcome.result is not None:
            res = geo_outcome.result
            res.is_exact = res.precision in ("entrance", "building", "bus_stop")
            res.confidence = "high" if res.is_exact else "medium"
            res.needs_pin_confirmation = not res.is_exact
            res.service_area_status = STATUS_VALID
            return ReverseGeocodeResponse(
                location=res,
                provider=geo_outcome.provider,
                provider_status=geo_outcome.status,
                attribution=geo_outcome.attribution,
                in_service_area=True,
                service_area_status=STATUS_VALID,
                service_area_message=None,
                service_area_id=validation.service_area_id,
            )

        # Fallback: only classify a pin as a bus stop when placed directly on top of a known stop (<= 35m).
        # Nearby residential/street pins (36m–5000m) stay non-stop map pins so house locations are never hijacked.
        loc_service = LocationService(self.db)
        nearest_stop, dist_m, _, _ = loc_service._find_nearest_stop(lat, lng)
        if nearest_stop is not None and dist_m is not None and dist_m <= 35.0:
            cat = _stop_category(nearest_stop.stop_type)
            cat_label = CATEGORY_LABELS[cat]
            return ReverseGeocodeResponse(
                location=SearchResult(
                    id=nearest_stop.id,
                    name=nearest_stop.name,
                    type=cat_label,
                    latitude=lat,
                    longitude=lng,
                    subtitle=_stop_subtitle(nearest_stop),
                    category=cat,
                    category_label=cat_label,
                    precision="bus_stop",
                    is_exact=True,
                    confidence="high",
                    needs_pin_confirmation=False,
                    provider="rydr_transit",
                    provider_id=nearest_stop.id,
                    is_transit_stop=True,
                    bus_stop_id=nearest_stop.id,
                    service_area_status=STATUS_VALID,
                ),
                provider="rydr_transit",
                provider_status=geo_outcome.status,
                attribution=None,
                in_service_area=True,
                service_area_status=STATUS_VALID,
                service_area_message=None,
                service_area_id=validation.service_area_id,
            )

        area_hint = (
            f"Near {nearest_stop.name} ({int(round(dist_m))}m away)"
            if nearest_stop is not None and dist_m is not None and dist_m <= 5000.0
            else f"{lat:.5f}, {lng:.5f}"
        )
        return ReverseGeocodeResponse(
            location=SearchResult(
                id=f"pin:{lat:.5f},{lng:.5f}",
                name="Pinned location",
                type="Location",
                latitude=lat,
                longitude=lng,
                subtitle=area_hint,
                category="place",
                category_label="Map pin",
                precision="area_centroid",
                precision_note="Address details unavailable for this point — confirm the pin visually on the map.",
                is_exact=False,
                confidence="low",
                needs_pin_confirmation=True,
                provider="map_pin",
                provider_id=f"pin:{lat:.5f},{lng:.5f}",
                address_components=AddressComponents(city="Lagos", state="Lagos", country="Nigeria"),
                is_transit_stop=False,
                bus_stop_id=None,
                service_area_status=STATUS_VALID,
            ),
            provider=geo_outcome.provider,
            provider_status=geo_outcome.status,
            attribution=None,
            in_service_area=True,
            service_area_status=STATUS_VALID,
            service_area_message=None,
            service_area_id=validation.service_area_id,
        )

    def get_popular_destinations(self) -> List[SearchResult]:
        stops = (
            self.db.query(BusStop)
            .filter(BusStop.status == "active", BusStop.stop_type.in_(["terminal", "hub"]))
            .order_by(BusStop.confidence_score.desc(), BusStop.name.asc())
            .limit(8)
            .all()
        )
        if not stops:
            stops = (
                self.db.query(BusStop)
                .filter(BusStop.status == "active")
                .order_by(BusStop.confidence_score.desc(), BusStop.name.asc())
                .limit(8)
                .all()
            )
        results: List[SearchResult] = []
        for s in stops:
            lat, lng = extract_coords(s)
            if lat is None or lng is None:
                continue
            if not validate_service_area_point(lat, lng).is_valid:
                continue
            cat = _stop_category(s.stop_type)
            cat_label = CATEGORY_LABELS[cat]
            results.append(
                SearchResult(
                    id=s.id,
                    name=s.name,
                    type="Bus Terminal" if cat == "bus_terminal" else "Bus Stop",
                    latitude=lat,
                    longitude=lng,
                    relevance_score=float(s.confidence_score or 0.5),
                    subtitle=_stop_subtitle(s),
                    category=cat,
                    category_label=cat_label,
                    precision="bus_stop",
                    provider="rydr_transit",
                    provider_id=s.id,
                    address_components=AddressComponents(
                        lga=s.administrative_area,
                        city=s.city or "Lagos",
                        state="Lagos",
                        country="Nigeria",
                    ),
                    is_transit_stop=True,
                    bus_stop_id=s.id,
                )
            )
        return results

    def get_search_history(self, user_id: str) -> List[SearchResult]:
        history = (
            self.db.query(SearchHistory)
            .filter(SearchHistory.user_id == user_id)
            .order_by(SearchHistory.created_at.desc())
            .limit(10)
            .all()
        )
        results: List[SearchResult] = []
        for h in history:
            lat, lng = 0.0, 0.0
            is_stop = False
            stop_id = None
            subtitle = "Recent search"
            cat = "place"
            if h.selected_location_id:
                stop = self.db.query(BusStop).filter(BusStop.id == h.selected_location_id).first()
                if stop:
                    s_lat, s_lng = extract_coords(stop)
                    if s_lat is not None and s_lng is not None:
                        lat, lng = s_lat, s_lng
                        is_stop = True
                        stop_id = stop.id
                        cat = _stop_category(stop.stop_type)
                        subtitle = _stop_subtitle(stop)
            results.append(
                SearchResult(
                    id=h.selected_location_id or h.id,
                    name=h.query_text,
                    type="Recent",
                    latitude=lat,
                    longitude=lng,
                    subtitle=subtitle,
                    category=cat,
                    category_label=CATEGORY_LABELS.get(cat, "Place"),
                    precision="bus_stop" if is_stop else "area_centroid",
                    provider="rydr_transit" if is_stop else "history",
                    is_transit_stop=is_stop,
                    bus_stop_id=stop_id,
                )
            )
        return results

    def save_search_history(
        self,
        user_id: str,
        query_text: str,
        location_id: Optional[str],
        source: str,
        duration_ms: Optional[int] = None,
    ):
        history = SearchHistory(
            user_id=user_id,
            query_text=query_text,
            selected_location_id=location_id,
            result_source=source,
            search_duration_ms=duration_ms,
        )
        self.db.add(history)
        self.db.commit()

    def resolve_address(
        self,
        query: str,
        user_id: Optional[str] = None,
        lat: Optional[float] = None,
        lng: Optional[float] = None,
        stop_limit: int = 5,
        stop_radius_meters: float = 5000.0,
    ) -> ResolveAddressResponse:
        """
        Explicitly resolves a user-entered destination or origin (including full
        street addresses with or without house numbers) and separately discovers
        actual connected nearby transit stops around the resolved coordinate.
        """
        cleaned = self._normalize(query)
        validator = get_service_area_validator()
        service_area_id = validator.metadata.service_area_id
        if not cleaned:
            return ResolveAddressResponse(
                resolved=None,
                alternatives=[],
                nearby_stops=[],
                provider="local_only",
                provider_status="ok",
                resolution_note="Enter an address, street, landmark, estate, or bus stop.",
                service_area_status="unresolved",
                service_area_id=service_area_id,
            )

        outside_intent = detect_out_of_lagos_intent(query)
        if outside_intent.is_outside:
            return ResolveAddressResponse(
                resolved=None,
                alternatives=[],
                nearby_stops=[],
                provider=self.geocoding_provider.provider_id,
                provider_status="ok",
                resolution_note=outside_intent.message,
                attribution=None,
                service_area_status=STATUS_OUTSIDE_SERVICE_AREA,
                service_area_message=outside_intent.message,
                service_area_id=service_area_id,
            )

        tokens = self._tokenize(cleaned)
        local_candidates = self.local_provider.search(tokens, user_id, raw_query=query)
        resolver = getattr(self.geocoding_provider, "resolve_address", None)
        if callable(resolver):
            geo_outcome = resolver(query.strip(), lat=lat, lng=lng, limit=8)
        else:
            geo_outcome = self.geocoding_provider.autocomplete(query.strip(), lat=lat, lng=lng, limit=8)

        merged = self._merge_local_and_external(local_candidates, geo_outcome.results)
        # Authoritative Lagos State Admin-1 polygon gate across both local and external candidates
        in_area_candidates: List[SearchResult] = []
        rejected_outside = 0
        for cand in merged:
            check = validator.validate_point(cand.latitude, cand.longitude)
            if check.is_valid:
                cand.service_area_status = STATUS_VALID
                in_area_candidates.append(cand)
            elif check.status == STATUS_OUTSIDE_SERVICE_AREA:
                rejected_outside += 1

        ranking_context = RankingContext(
            raw_query=cleaned,
            user_id=user_id,
            bias_lat=lat,
            bias_lng=lng,
        )
        ranked = self.ranking_engine.rank_candidates(in_area_candidates, ranking_context)
        resolved = ranked[0] if ranked else None
        alternatives = ranked[1:6] if len(ranked) > 1 else []

        nearby_stops: List[NearbyTransitStopOption] = []
        if resolved is not None:
            loc_service = LocationService(self.db)
            raw_stops = loc_service.get_nearby_stops(
                resolved.latitude,
                resolved.longitude,
                limit=stop_limit,
                radius_meters=stop_radius_meters,
            )
            nearby_stops = [
                NearbyTransitStopOption(
                    id=stop.id,
                    name=stop.name,
                    latitude=stop.latitude,
                    longitude=stop.longitude,
                    distance_meters=stop.distance_meters,
                    walk_time_minutes=stop.walk_minutes,
                    is_terminal=stop.stop_type == "terminal",
                    has_transit_routes=stop.connected_to_network,
                    modes=stop.modes,
                )
                for stop in raw_stops
            ]

        geo_outside = bool(getattr(geo_outcome, "outside_service_area", False))
        geo_outside_msg = getattr(geo_outcome, "outside_service_area_message", None)
        resolution_note = geo_outcome.resolution_note

        if resolved is not None:
            sa_status = STATUS_VALID
            sa_message = None
        elif geo_outside or rejected_outside > 0:
            sa_status = STATUS_OUTSIDE_SERVICE_AREA
            sa_message = (
                geo_outside_msg
                or "Matching locations were found outside Lagos State. Rydr currently supports journeys within Lagos State only."
            )
            resolution_note = sa_message
        else:
            sa_status = "unresolved"
            sa_message = None
            if not resolution_note:
                if geo_outcome.status == "rate_limited":
                    resolution_note = "Search provider rate limit reached. Try again shortly or pick on the map."
                elif geo_outcome.status == "unavailable":
                    resolution_note = "External address search is temporarily unavailable. Pick a location on the map or choose a known landmark."
                else:
                    resolution_note = "No matching address or landmark was found in Lagos. Try adding the street and neighbourhood, or pick on the map."

        return ResolveAddressResponse(
            resolved=resolved,
            alternatives=alternatives,
            nearby_stops=nearby_stops,
            provider=geo_outcome.provider,
            provider_status=geo_outcome.status if resolved is not None or geo_outcome.status != "ok" else "ok",
            provider_message=geo_outcome.message,
            resolution_note=resolution_note,
            matched_query=geo_outcome.matched_query,
            housenumber_requested=geo_outcome.housenumber_requested,
            housenumber_matched=geo_outcome.housenumber_matched,
            spelling_corrected=getattr(geo_outcome, "spelling_corrected", None)
            or (resolved.spelling_corrected if resolved is not None else None),
            attribution=geo_outcome.attribution,
            service_area_status=sa_status,
            service_area_message=sa_message,
            service_area_id=service_area_id,
        )
