"""
Isolated Mapbox location evaluation adapter (evaluation-only).

Supports four Mapbox search endpoints:
1. Search Box API Suggest (`GET https://api.mapbox.com/search/searchbox/v1/suggest`)
2. Search Box API Retrieve (`GET https://api.mapbox.com/search/searchbox/v1/retrieve/{mapbox_id}`)
   - Paired via shared UUIDv4 `session_token` (`searchbox_suggest_and_retrieve`)
3. Search Box API Forward Search (`GET https://api.mapbox.com/search/searchbox/v1/forward`)
4. Temporary Geocoding API v6 (`GET https://api.mapbox.com/search/geocode/v6/forward` with `permanent=false`)

Compliance & Safeguards:
- Backend-only credential reading (`MAPBOX_EVAL_ACCESS_TOKEN` / `MAPBOX_ACCESS_TOKEN`).
- Never logs or leaks the access token.
- Explicitly enforces `permanent=false` on Geocoding v6 and avoids permanently storing raw Mapbox records.
"""
from __future__ import annotations

import re
import time
from typing import Any, Dict, List, Optional, Tuple

import httpx

from app.services.search.eval.models import EndpointCallResult, EvalCandidate
from app.services.search.eval.safeguards import (
    ProviderBudgetGuard,
    new_session_token,
    read_backend_mapbox_token,
)

LAGOS_PROXIMITY = "3.3792,6.5244"  # Mapbox uses lng,lat
LAGOS_BBOX = "2.65,6.20,4.35,6.75"  # minLng,minLat,maxLng,maxLat

MAPBOX_SUGGEST_URL = "https://api.mapbox.com/search/searchbox/v1/suggest"
MAPBOX_RETRIEVE_BASE_URL = "https://api.mapbox.com/search/searchbox/v1/retrieve"
MAPBOX_SEARCHBOX_FORWARD_URL = "https://api.mapbox.com/search/searchbox/v1/forward"
MAPBOX_GEOCODE_V6_FORWARD_URL = "https://api.mapbox.com/search/geocode/v6/forward"

_GATE_NAME_RE = re.compile(
    r"\b(?:main\s+gate|first\s+gate|second\s+gate|1st\s+gate|2nd\s+gate|estate\s+gate|gate\s+\d+|entrance)\b",
    re.IGNORECASE,
)


def _extract_mapbox_context(
    context: Dict[str, Any],
) -> Tuple[Optional[str], Optional[str], Optional[str], Optional[str], Optional[str]]:
    """
    Returns (housenumber, street, locality, region, country) from Mapbox Search Box / v6 `context`.
    """
    if not isinstance(context, dict):
        return None, None, None, None, None
    addr = context.get("address") or {}
    street_obj = context.get("street") or {}
    nbhd_obj = context.get("neighborhood") or {}
    loc_obj = context.get("locality") or {}
    place_obj = context.get("place") or {}
    reg_obj = context.get("region") or {}
    ctry_obj = context.get("country") or {}

    housenumber = str(addr.get("address_number") or "").strip() or None
    street = str(addr.get("street_name") or street_obj.get("name") or "").strip() or None
    locality = (
        str(nbhd_obj.get("name") or loc_obj.get("name") or place_obj.get("name") or "").strip()
        or None
    )
    region = str(reg_obj.get("name") or "").strip() or None
    country = str(ctry_obj.get("name") or ctry_obj.get("country_code") or "").strip() or None
    return housenumber, street, locality, region, country


def _classify_mapbox_precision(
    *,
    feature_type: str,
    accuracy: Optional[str],
    name: str,
    housenumber: Optional[str],
    street: Optional[str],
    routable_points: List[Dict[str, Any]],
    poi_categories: List[str],
) -> Tuple[str, bool, bool]:
    """
    Returns (precision, is_exact, provider_verified_entrance).
    Strictly avoids marking approximate/interpolated/street/neighborhood results as exact.
    """
    ftype = (feature_type or "").lower()
    acc = (accuracy or "").lower()
    cats = {c.lower() for c in (poi_categories or [])}

    has_entrance_rp = any(
        isinstance(rp, dict)
        and str(rp.get("name") or "").lower() in ("entrance", "gate")
        and rp.get("latitude") is not None
        and rp.get("longitude") is not None
        for rp in (routable_points or [])
    )
    if has_entrance_rp:
        return "entrance", acc in ("rooftop", "parcel", "point", ""), True

    if name and _GATE_NAME_RE.search(name) and ftype != "street":
        # Name-only gate/entrance label without a Mapbox routable entrance/gate point
        # is NOT provider-verified entrance evidence and must not be marked exact.
        return "entrance", False, False

    if cats & {"bus_station", "bus_stop", "transit_station", "public_transportation_station"}:
        return "bus_stop", acc in ("rooftop", "parcel", "point", ""), False

    if ftype == "address":
        if acc in ("rooftop", "parcel") and housenumber and street:
            return "building", True, False
        if acc in ("point", "") and housenumber and street:
            # Point accuracy with house number is building-level, confirm if unverified rooftop
            return "building", acc == "rooftop", False
        if acc == "interpolated":
            return "street", False, False
        return "street" if street else "area_centroid", False, False

    if ftype == "street":
        return "street", False, False

    if ftype in ("neighborhood", "locality"):
        return "neighbourhood", False, False

    if ftype in ("place", "district", "region", "postcode", "country"):
        return "area_centroid", False, False

    if ftype == "poi":
        if cats & {"university", "college", "airport", "park", "stadium"}:
            return "neighbourhood", False, False
        return "building", acc in ("rooftop", "parcel", "point", ""), False

    return "street" if street else "area_centroid", False, False


def _parse_mapbox_feature(feat: Dict[str, Any], endpoint: str) -> Optional[EvalCandidate]:
    props = feat.get("properties") or {}
    geom = feat.get("geometry") or {}
    g_coords = geom.get("coordinates") or []
    p_coords = props.get("coordinates") or {}

    lat: Optional[float] = None
    lng: Optional[float] = None
    if isinstance(p_coords, dict) and p_coords.get("latitude") is not None and p_coords.get("longitude") is not None:
        lat = float(p_coords["latitude"])
        lng = float(p_coords["longitude"])
    elif len(g_coords) >= 2:
        lng = float(g_coords[0])
        lat = float(g_coords[1])

    feature_type = str(props.get("feature_type") or "")
    accuracy = str(p_coords.get("accuracy") or "") if isinstance(p_coords, dict) else None
    routable_points = list(p_coords.get("routable_points") or []) if isinstance(p_coords, dict) else []
    name = str(props.get("name") or props.get("name_preferred") or "").strip()
    formatted = str(props.get("full_address") or props.get("place_formatted") or name).strip()
    poi_categories = list(props.get("poi_category_ids") or props.get("poi_category") or [])
    hn, street, locality, region, country = _extract_mapbox_context(props.get("context") or {})

    precision, is_exact, verified_ent = _classify_mapbox_precision(
        feature_type=feature_type,
        accuracy=accuracy,
        name=name,
        housenumber=hn,
        street=street,
        routable_points=routable_points,
        poi_categories=poi_categories,
    )
    return EvalCandidate(
        name=name or formatted,
        formatted_address=formatted or name,
        latitude=lat,
        longitude=lng,
        provider="mapbox",
        endpoint=endpoint,
        precision=precision,
        is_exact=is_exact,
        provider_verified_entrance=verified_ent,
        housenumber=hn,
        street=street,
        locality=locality,
        region=region,
        country=country,
        raw_location_type=f"{feature_type}:{accuracy}" if accuracy else feature_type or None,
        provider_place_id=props.get("mapbox_id") or feat.get("id"),
        entrance_count=sum(
            1
            for rp in routable_points
            if isinstance(rp, dict)
            and str(rp.get("name") or "").lower() in ("entrance", "gate")
            and rp.get("latitude") is not None
            and rp.get("longitude") is not None
        ),
        navigation_point_count=len(routable_points),
    )


class MapboxEvaluationAdapter:
    provider_id = "mapbox"

    def __init__(
        self,
        *,
        access_token: Optional[str] = None,
        budget: Optional[ProviderBudgetGuard] = None,
        timeout_seconds: float = 8.0,
        client: Optional[httpx.Client] = None,
    ):
        self._access_token = (
            access_token if access_token is not None else read_backend_mapbox_token()
        ) or None
        self.budget = budget or ProviderBudgetGuard("mapbox", max_requests=200, min_interval_seconds=0.2)
        self.timeout_seconds = float(timeout_seconds)
        self._injected_client = client
        self._unavailable_endpoints: Dict[str, str] = {}

    @property
    def is_configured(self) -> bool:
        return bool(self._access_token)

    def _not_configured(self, endpoint: str) -> EndpointCallResult:
        return EndpointCallResult(
            provider=self.provider_id,
            endpoint=endpoint,
            status="not_configured",
            latency_ms=0,
            endpoint_available=False,
            error_message=(
                "MAPBOX_ACCESS_TOKEN / MAPBOX_EVAL_ACCESS_TOKEN is not configured in backend environment."
            ),
            compliance_note="Credentials must remain server-side only (never in Expo frontend).",
        )

    def _http_get(self, url: str, params: Dict[str, str]) -> httpx.Response:
        if self._injected_client is not None:
            return self._injected_client.get(url, params=params)
        with httpx.Client(timeout=httpx.Timeout(self.timeout_seconds, connect=4.0)) as client:
            return client.get(url, params=params)

    # 1. Search Box API Suggest
    def searchbox_suggest(
        self, query: str, *, session_token: Optional[str] = None
    ) -> EndpointCallResult:
        endpoint = "searchbox_suggest"
        if not self._access_token:
            return self._not_configured(endpoint)
        if endpoint in self._unavailable_endpoints:
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=endpoint,
                status="endpoint_unavailable",
                latency_ms=0,
                endpoint_available=False,
                error_message=self._unavailable_endpoints[endpoint],
            )
        if not self.budget.try_acquire(1):
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=endpoint,
                status="budget_exceeded",
                latency_ms=0,
                error_message="Provider request budget cap reached.",
            )

        token = session_token or new_session_token()
        params = {
            "q": query,
            "access_token": self._access_token,
            "session_token": token,
            "country": "NG",
            "proximity": LAGOS_PROXIMITY,
            "bbox": LAGOS_BBOX,
            "language": "en",
            "limit": "5",
        }
        t0 = time.perf_counter()
        try:
            resp = self._http_get(MAPBOX_SUGGEST_URL, params=params)
            latency_ms = int(round((time.perf_counter() - t0) * 1000))
            if resp.status_code in (401, 403, 404):
                msg = f"Mapbox Search Box /suggest unavailable on current token (HTTP {resp.status_code})."
                self._unavailable_endpoints[endpoint] = msg
                return EndpointCallResult(
                    provider=self.provider_id,
                    endpoint=endpoint,
                    status="endpoint_unavailable",
                    http_status=resp.status_code,
                    latency_ms=latency_ms,
                    request_count=1,
                    endpoint_available=False,
                    error_message=msg,
                )
            if resp.status_code == 429:
                return EndpointCallResult(
                    provider=self.provider_id,
                    endpoint=endpoint,
                    status="rate_limited",
                    http_status=429,
                    latency_ms=latency_ms,
                    request_count=1,
                    error_message="Mapbox Search Box /suggest rate limit reached (HTTP 429).",
                )
            resp.raise_for_status()
            data = resp.json() if resp.content else {}
        except Exception as exc:
            latency_ms = int(round((time.perf_counter() - t0) * 1000))
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=endpoint,
                status="error",
                latency_ms=latency_ms,
                request_count=1,
                error_message=f"Mapbox Search Box /suggest error ({exc.__class__.__name__}).",
            )

        candidates: List[EvalCandidate] = []
        for s in (data.get("suggestions") or []):
            name = str(s.get("name") or s.get("name_preferred") or "").strip()
            formatted = str(s.get("full_address") or s.get("place_formatted") or name).strip()
            ftype = str(s.get("feature_type") or "")
            hn, street, locality, region, country = _extract_mapbox_context(s.get("context") or {})
            precision, _, _ = _classify_mapbox_precision(
                feature_type=ftype,
                accuracy=None,
                name=name,
                housenumber=hn,
                street=street,
                routable_points=[],
                poi_categories=list(s.get("poi_category_ids") or []),
            )
            candidates.append(
                EvalCandidate(
                    name=name or formatted,
                    formatted_address=formatted or name,
                    latitude=None,
                    longitude=None,
                    provider=self.provider_id,
                    endpoint=endpoint,
                    precision=precision,
                    is_exact=False,  # Suggest returns no coordinates until Retrieve
                    provider_verified_entrance=False,
                    housenumber=hn,
                    street=street,
                    locality=locality,
                    region=region,
                    country=country,
                    raw_location_type=ftype or None,
                    provider_place_id=s.get("mapbox_id"),
                    is_autocomplete_suggestion_only=True,
                )
            )
        return EndpointCallResult(
            provider=self.provider_id,
            endpoint=endpoint,
            status="ok",
            http_status=resp.status_code,
            latency_ms=latency_ms,
            request_count=1,
            session_count=0,
            candidates=candidates,
        )

    # 2. Search Box API Retrieve
    def searchbox_retrieve(
        self, mapbox_id: str, *, session_token: Optional[str] = None
    ) -> EndpointCallResult:
        endpoint = "searchbox_retrieve"
        if not self._access_token:
            return self._not_configured(endpoint)
        if endpoint in self._unavailable_endpoints:
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=endpoint,
                status="endpoint_unavailable",
                latency_ms=0,
                endpoint_available=False,
                error_message=self._unavailable_endpoints[endpoint],
            )
        if not self.budget.try_acquire(1):
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=endpoint,
                status="budget_exceeded",
                latency_ms=0,
                error_message="Provider request budget cap reached.",
            )

        token = session_token or new_session_token()
        params = {
            "access_token": self._access_token,
            "session_token": token,
            "language": "en",
        }
        t0 = time.perf_counter()
        try:
            resp = self._http_get(f"{MAPBOX_RETRIEVE_BASE_URL}/{mapbox_id}", params=params)
            latency_ms = int(round((time.perf_counter() - t0) * 1000))
            if resp.status_code in (401, 403, 404):
                msg = f"Mapbox Search Box /retrieve unavailable (HTTP {resp.status_code})."
                if resp.status_code in (401, 403):
                    self._unavailable_endpoints[endpoint] = msg
                return EndpointCallResult(
                    provider=self.provider_id,
                    endpoint=endpoint,
                    status="endpoint_unavailable",
                    http_status=resp.status_code,
                    latency_ms=latency_ms,
                    request_count=1,
                    endpoint_available=resp.status_code == 404,
                    error_message=msg,
                )
            if resp.status_code == 429:
                return EndpointCallResult(
                    provider=self.provider_id,
                    endpoint=endpoint,
                    status="rate_limited",
                    http_status=429,
                    latency_ms=latency_ms,
                    request_count=1,
                    error_message="Mapbox Search Box /retrieve rate limit reached (HTTP 429).",
                )
            resp.raise_for_status()
            data = resp.json() if resp.content else {}
        except Exception as exc:
            latency_ms = int(round((time.perf_counter() - t0) * 1000))
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=endpoint,
                status="error",
                latency_ms=latency_ms,
                request_count=1,
                error_message=f"Mapbox Search Box /retrieve error ({exc.__class__.__name__}).",
            )

        candidates = [
            c
            for feat in (data.get("features") or [])
            if (c := _parse_mapbox_feature(feat, endpoint)) is not None
        ]
        return EndpointCallResult(
            provider=self.provider_id,
            endpoint=endpoint,
            status="ok",
            http_status=resp.status_code,
            latency_ms=latency_ms,
            request_count=1,
            session_count=1,
            candidates=candidates,
        )

    # Combined session-token flow: Suggest -> Retrieve
    def searchbox_suggest_and_retrieve(self, query: str) -> EndpointCallResult:
        endpoint = "searchbox_suggest_and_retrieve"
        if not self._access_token:
            return self._not_configured(endpoint)
        if not self.budget.has_capacity(2):
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=endpoint,
                status="budget_exceeded",
                latency_ms=0,
                error_message="Provider request budget cap reached (requires 2 requests for Suggest + Retrieve).",
            )

        session_token = new_session_token()
        sug = self.searchbox_suggest(query, session_token=session_token)
        if sug.status != "ok":
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=endpoint,
                status=sug.status,
                http_status=sug.http_status,
                latency_ms=sug.latency_ms,
                request_count=sug.request_count,
                session_count=0,
                endpoint_available=sug.endpoint_available,
                error_message=sug.error_message,
            )
        if not sug.candidates or not sug.candidates[0].provider_place_id:
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=endpoint,
                status="ok",
                http_status=sug.http_status,
                latency_ms=sug.latency_ms,
                request_count=sug.request_count,
                session_count=1,
                candidates=[],
            )

        ret = self.searchbox_retrieve(sug.candidates[0].provider_place_id, session_token=session_token)
        combined = list(ret.candidates)
        for cand in combined:
            cand.endpoint = endpoint
        for extra in sug.candidates[1:]:
            extra.endpoint = endpoint
            combined.append(extra)
        return EndpointCallResult(
            provider=self.provider_id,
            endpoint=endpoint,
            status=ret.status,
            http_status=ret.http_status,
            latency_ms=sug.latency_ms + ret.latency_ms,
            request_count=sug.request_count + ret.request_count,
            session_count=1,
            candidates=combined,
            endpoint_available=ret.endpoint_available,
            error_message=ret.error_message,
            compliance_note="Session-bundled via UUIDv4 session_token; non-persistent Search Box results.",
        )

    # 3. Search Box API Forward Search
    def searchbox_forward(self, query: str) -> EndpointCallResult:
        endpoint = "searchbox_forward"
        if not self._access_token:
            return self._not_configured(endpoint)
        if endpoint in self._unavailable_endpoints:
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=endpoint,
                status="endpoint_unavailable",
                latency_ms=0,
                endpoint_available=False,
                error_message=self._unavailable_endpoints[endpoint],
            )
        if not self.budget.try_acquire(1):
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=endpoint,
                status="budget_exceeded",
                latency_ms=0,
                error_message="Provider request budget cap reached.",
            )

        params = {
            "q": query,
            "access_token": self._access_token,
            "country": "NG",
            "proximity": LAGOS_PROXIMITY,
            "bbox": LAGOS_BBOX,
            "language": "en",
            "limit": "5",
        }
        t0 = time.perf_counter()
        try:
            resp = self._http_get(MAPBOX_SEARCHBOX_FORWARD_URL, params=params)
            latency_ms = int(round((time.perf_counter() - t0) * 1000))
            if resp.status_code in (401, 403, 404):
                msg = f"Mapbox Search Box /forward unavailable (HTTP {resp.status_code})."
                self._unavailable_endpoints[endpoint] = msg
                return EndpointCallResult(
                    provider=self.provider_id,
                    endpoint=endpoint,
                    status="endpoint_unavailable",
                    http_status=resp.status_code,
                    latency_ms=latency_ms,
                    request_count=1,
                    endpoint_available=False,
                    error_message=msg,
                )
            if resp.status_code == 429:
                return EndpointCallResult(
                    provider=self.provider_id,
                    endpoint=endpoint,
                    status="rate_limited",
                    http_status=429,
                    latency_ms=latency_ms,
                    request_count=1,
                    error_message="Mapbox Search Box /forward rate limit reached (HTTP 429).",
                )
            resp.raise_for_status()
            data = resp.json() if resp.content else {}
        except Exception as exc:
            latency_ms = int(round((time.perf_counter() - t0) * 1000))
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=endpoint,
                status="error",
                latency_ms=latency_ms,
                request_count=1,
                error_message=f"Mapbox Search Box /forward error ({exc.__class__.__name__}).",
            )

        candidates = [
            c
            for feat in (data.get("features") or [])
            if (c := _parse_mapbox_feature(feat, endpoint)) is not None
        ]
        return EndpointCallResult(
            provider=self.provider_id,
            endpoint=endpoint,
            status="ok",
            http_status=resp.status_code,
            latency_ms=latency_ms,
            request_count=1,
            candidates=candidates,
            compliance_note="Mapbox Search Box /forward results are ephemeral (non-storable).",
        )

    # 4. Temporary Geocoding API v6 (`permanent=false` strictly enforced)
    def temporary_geocoding_v6(self, query: str) -> EndpointCallResult:
        endpoint = "temporary_geocoding_v6"
        if not self._access_token:
            return self._not_configured(endpoint)
        if endpoint in self._unavailable_endpoints:
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=endpoint,
                status="endpoint_unavailable",
                latency_ms=0,
                endpoint_available=False,
                error_message=self._unavailable_endpoints[endpoint],
            )
        if not self.budget.try_acquire(1):
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=endpoint,
                status="budget_exceeded",
                latency_ms=0,
                error_message="Provider request budget cap reached.",
            )

        params = {
            "q": query,
            "access_token": self._access_token,
            "permanent": "false",  # Strictly Temporary Geocoding API
            "autocomplete": "false",
            "country": "NG",
            "proximity": LAGOS_PROXIMITY,
            "bbox": LAGOS_BBOX,
            "language": "en",
            "limit": "5",
        }
        t0 = time.perf_counter()
        try:
            resp = self._http_get(MAPBOX_GEOCODE_V6_FORWARD_URL, params=params)
            latency_ms = int(round((time.perf_counter() - t0) * 1000))
            if resp.status_code in (401, 403, 404):
                msg = f"Mapbox Temporary Geocoding v6 unavailable (HTTP {resp.status_code})."
                self._unavailable_endpoints[endpoint] = msg
                return EndpointCallResult(
                    provider=self.provider_id,
                    endpoint=endpoint,
                    status="endpoint_unavailable",
                    http_status=resp.status_code,
                    latency_ms=latency_ms,
                    request_count=1,
                    endpoint_available=False,
                    error_message=msg,
                )
            if resp.status_code == 429:
                return EndpointCallResult(
                    provider=self.provider_id,
                    endpoint=endpoint,
                    status="rate_limited",
                    http_status=429,
                    latency_ms=latency_ms,
                    request_count=1,
                    error_message="Mapbox Temporary Geocoding v6 rate limit reached (HTTP 429).",
                )
            resp.raise_for_status()
            data = resp.json() if resp.content else {}
        except Exception as exc:
            latency_ms = int(round((time.perf_counter() - t0) * 1000))
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=endpoint,
                status="error",
                latency_ms=latency_ms,
                request_count=1,
                error_message=f"Mapbox Temporary Geocoding v6 error ({exc.__class__.__name__}).",
            )

        candidates = [
            c
            for feat in (data.get("features") or [])
            if (c := _parse_mapbox_feature(feat, endpoint)) is not None
        ]
        return EndpointCallResult(
            provider=self.provider_id,
            endpoint=endpoint,
            status="ok",
            http_status=resp.status_code,
            latency_ms=latency_ms,
            request_count=1,
            candidates=candidates,
            compliance_note="Mapbox Temporary Geocoding v6 (permanent=false): ephemeral only, non-storable.",
        )
