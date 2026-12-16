"""
Read-only evaluation wrapper around Rydr's existing Photon/Nominatim geocoding baseline.
Does NOT alter Rydr's production geocoding behavior or provider chain.
"""
from __future__ import annotations

import time
from typing import List, Optional

from app.services.search.eval.models import EndpointCallResult, EvalCandidate
from app.services.search.eval.safeguards import ProviderBudgetGuard
from app.services.search.geocoding import GeocodingProvider, get_geocoding_provider


class RydrBaselineEvaluationAdapter:
    provider_id = "rydr_baseline"
    endpoint_id = "photon_nominatim_composite"

    def __init__(
        self,
        *,
        provider: Optional[GeocodingProvider] = None,
        budget: Optional[ProviderBudgetGuard] = None,
    ):
        self._provider = provider
        self.budget = budget or ProviderBudgetGuard(
            "rydr_baseline", max_requests=100, min_interval_seconds=0.5
        )

    def resolve(self, query: str) -> EndpointCallResult:
        if not self.budget.try_acquire(1):
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=self.endpoint_id,
                status="budget_exceeded",
                latency_ms=0,
                error_message="Baseline request budget cap reached.",
            )

        geo = self._provider or get_geocoding_provider()
        t0 = time.perf_counter()
        outcome = geo.resolve_address(query, limit=5)
        latency_ms = int(round((time.perf_counter() - t0) * 1000))

        if outcome.status == "rate_limited":
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=self.endpoint_id,
                status="rate_limited",
                latency_ms=latency_ms,
                request_count=1,
                error_message=outcome.message,
            )
        if outcome.status not in ("ok",):
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=self.endpoint_id,
                status="error",
                latency_ms=latency_ms,
                request_count=1,
                error_message=outcome.message or f"Baseline returned status={outcome.status}",
            )

        candidates: List[EvalCandidate] = []
        for r in outcome.results:
            comp = r.address_components
            prec = r.precision or "area_centroid"
            # Strictly enforce: manual_pin, user_saved, transit stops, and Pelias (which only
            # infers gates via name regex) are NEVER provider-verified entrances.
            verified_ent = bool(
                prec == "entrance"
                and r.provider not in ("map_pin", "user_saved", "openrouteservice_pelias")
                and not r.is_transit_stop
            )
            candidates.append(
                EvalCandidate(
                    name=r.name,
                    formatted_address=f"{r.name}, {r.subtitle}" if r.subtitle else r.name,
                    latitude=r.latitude,
                    longitude=r.longitude,
                    provider=self.provider_id,
                    endpoint=self.endpoint_id,
                    precision=prec,
                    is_exact=bool(r.is_exact),
                    provider_verified_entrance=verified_ent,
                    housenumber=comp.housenumber if comp else None,
                    street=comp.street if comp else None,
                    locality=(comp.district or comp.neighbourhood or comp.city) if comp else None,
                    region=comp.state if comp else None,
                    country=comp.country if comp else None,
                    raw_location_type=f"{outcome.provider}:{r.category}",
                    partial_match=not bool(r.is_exact),
                    provider_place_id=r.provider_id or r.id,
                    entrance_count=1 if verified_ent else 0,
                )
            )

        return EndpointCallResult(
            provider=self.provider_id,
            endpoint=self.endpoint_id,
            status="ok",
            http_status=200,
            latency_ms=latency_ms,
            request_count=1,
            candidates=candidates,
            compliance_note="OpenStreetMap ODbL data; compatible with MapLibre + OpenFreeMap.",
        )
