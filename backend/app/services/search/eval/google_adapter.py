"""
Isolated Google Maps Platform evaluation adapter (evaluation-only).

Supports four Google location endpoints:
1. Places API (New) Autocomplete (`POST https://places.googleapis.com/v1/places:autocomplete`)
2. Places API (New) Place Details (`GET https://places.googleapis.com/v1/places/{place_id}`)
   - Paired with Autocomplete via UUIDv4 `sessionToken` (`places_autocomplete_and_details`)
   - Requests minimal Essentials FieldMask only to prevent Pro/Enterprise billing escalation
3. Geocoding API (`GET https://maps.googleapis.com/maps/api/geocode/json`)
4. Geocoding API v4 Search for Destinations (`POST https://geocode.googleapis.com/v4/geocode/destinations`)
   - Explicitly records `endpoint_unavailable` if not enabled on the Google Cloud project/key.

Compliance & Safeguards:
- Backend-only credential reading (`GOOGLE_EVAL_API_KEY` / `GOOGLE_MAPS_API_KEY`).
- Never logs or leaks the API key.
- Never sends Google results to Rydr's MapLibre renderer or persists raw Google responses.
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
    read_backend_google_api_key,
)

LAGOS_CENTER_LAT = 6.5244
LAGOS_CENTER_LNG = 3.3792
LAGOS_BIAS_RADIUS_METERS = 45000.0

PLACES_AUTOCOMPLETE_URL = "https://places.googleapis.com/v1/places:autocomplete"
PLACES_DETAILS_BASE_URL = "https://places.googleapis.com/v1/places"
GEOCODING_V3_URL = "https://maps.googleapis.com/maps/api/geocode/json"
GEOCODING_V4_DESTINATIONS_URL = "https://geocode.googleapis.com/v4/geocode/destinations"

# Strictly Essentials-only FieldMask (id, formattedAddress, location, addressComponents, types).
# Deliberately excludes `displayName` and `primaryType`, which escalate billing to Place Details Pro ($17/1k).
PLACES_DETAILS_ESSENTIALS_FIELDMASK = (
    "id,formattedAddress,location,addressComponents,types"
)
PLACES_AUTOCOMPLETE_FIELDMASK = (
    "suggestions.placePrediction.placeId,"
    "suggestions.placePrediction.text,"
    "suggestions.placePrediction.structuredFormat,"
    "suggestions.placePrediction.types"
)
GEOCODING_V4_FIELDMASK = (
    "destinations.primary,"
    "destinations.entrances,"
    "destinations.navigationPoints"
)

_GATE_NAME_RE = re.compile(
    r"\b(?:main\s+gate|first\s+gate|second\s+gate|1st\s+gate|2nd\s+gate|estate\s+gate|gate\s+\d+|entrance)\b",
    re.IGNORECASE,
)


def _extract_google_components(
    components: List[Dict[str, Any]], *, new_places_format: bool = False
) -> Tuple[Optional[str], Optional[str], Optional[str], Optional[str], Optional[str]]:
    """
    Returns (housenumber, street, locality, region, country) from either
    Places API (New) `addressComponents` (`longText`) or Geocoding v3 `address_components` (`long_name`).
    """
    housenumber = street = locality = region = country = None
    text_key = "longText" if new_places_format else "long_name"
    for comp in components or []:
        types = set(comp.get("types") or [])
        text = str(comp.get(text_key) or "").strip() or None
        if not text:
            continue
        if "street_number" in types and not housenumber:
            housenumber = text
        elif "route" in types and not street:
            street = text
        elif (
            "neighborhood" in types
            or "sublocality_level_1" in types
            or "sublocality" in types
            or "locality" in types
        ) and not locality:
            locality = text
        elif "administrative_area_level_1" in types and not region:
            region = text
        elif "country" in types and not country:
            country = text
    return housenumber, street, locality, region, country


def _classify_google_precision(
    *,
    types: List[str],
    name: str,
    housenumber: Optional[str],
    street: Optional[str],
    location_type: Optional[str] = None,
    partial_match: bool = False,
    entrance_count: int = 0,
    navigation_point_count: int = 0,
) -> Tuple[str, bool, bool]:
    """
    Returns (precision, is_exact, provider_verified_entrance).
    Strictly honors non-inflation rule: approximate/interpolated/street/neighbourhood/partial_match
    results are NEVER marked exact (`is_exact=True`).
    """
    tset = {t.lower() for t in (types or [])}

    # Explicit provider-verified entrance (e.g. Geocoding API v4 `destinations.entrances`).
    # Bare `navigationPoints` or POI names matching a gate regex do NOT qualify.
    if entrance_count > 0:
        return "entrance", not partial_match, True

    if name and _GATE_NAME_RE.search(name) and "route" not in tset:
        # Gate/entrance keyword in a POI name without structured `destinations.entrances`
        # is NOT provider-verified entrance evidence and must not be marked exact.
        return "entrance", False, False

    if tset & {"bus_station", "transit_station", "bus_stop"}:
        return "bus_stop", not partial_match and location_type in (None, "ROOFTOP"), False

    if "street_address" in tset or "premise" in tset or "subpremise" in tset:
        if location_type == "ROOFTOP" and not partial_match:
            return "building", bool(housenumber and street), False
        if location_type in ("RANGE_INTERPOLATED", "GEOMETRIC_CENTER", "APPROXIMATE"):
            return "street" if location_type != "APPROXIMATE" else "area_centroid", False, False
        # Places Details (no location_type field): building precision if street_number present
        if housenumber and street and not partial_match:
            return "building", True, False
        return "building", False, False

    if "route" in tset or "intersection" in tset:
        return "street", False, False

    if tset & {
        "neighborhood",
        "sublocality",
        "sublocality_level_1",
        "sublocality_level_2",
        "locality",
        "political",
        "administrative_area_level_2",
        "administrative_area_level_1",
    }:
        if tset & {"administrative_area_level_1", "administrative_area_level_2", "country"}:
            return "area_centroid", False, False
        return "neighbourhood", False, False

    if tset & {"university", "airport", "park", "stadium"}:
        return "neighbourhood", False, False

    if tset & {"point_of_interest", "establishment", "hospital", "shopping_mall", "store"}:
        is_exact_poi = (location_type in (None, "ROOFTOP")) and not partial_match
        return "building", is_exact_poi, False

    if street and not housenumber:
        return "street", False, False
    return "area_centroid", False, False


class GoogleEvaluationAdapter:
    provider_id = "google"

    def __init__(
        self,
        *,
        api_key: Optional[str] = None,
        budget: Optional[ProviderBudgetGuard] = None,
        timeout_seconds: float = 8.0,
        client: Optional[httpx.Client] = None,
    ):
        self._api_key = (api_key if api_key is not None else read_backend_google_api_key()) or None
        self.budget = budget or ProviderBudgetGuard("google", max_requests=200, min_interval_seconds=0.2)
        self.timeout_seconds = float(timeout_seconds)
        self._injected_client = client
        self._unavailable_endpoints: Dict[str, str] = {}

    @property
    def is_configured(self) -> bool:
        return bool(self._api_key)

    def _not_configured(self, endpoint: str) -> EndpointCallResult:
        return EndpointCallResult(
            provider=self.provider_id,
            endpoint=endpoint,
            status="not_configured",
            latency_ms=0,
            endpoint_available=False,
            error_message=(
                "GOOGLE_MAPS_API_KEY / GOOGLE_EVAL_API_KEY is not configured in backend environment."
            ),
            compliance_note="Credentials must remain server-side only (never in Expo frontend).",
        )

    def _http_request(
        self,
        method: str,
        url: str,
        *,
        headers: Optional[Dict[str, str]] = None,
        params: Optional[Dict[str, str]] = None,
        json_body: Optional[Dict[str, Any]] = None,
    ) -> httpx.Response:
        if self._injected_client is not None:
            return self._injected_client.request(
                method, url, headers=headers, params=params, json=json_body
            )
        with httpx.Client(timeout=httpx.Timeout(self.timeout_seconds, connect=4.0)) as client:
            return client.request(method, url, headers=headers, params=params, json=json_body)

    # 1. Places API (New) Autocomplete
    def places_autocomplete(
        self, query: str, *, session_token: Optional[str] = None
    ) -> EndpointCallResult:
        endpoint = "places_autocomplete_new"
        if not self._api_key:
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
        payload = {
            "input": query,
            "sessionToken": token,
            "includedRegionCodes": ["ng"],
            "languageCode": "en",
            "locationBias": {
                "circle": {
                    "center": {"latitude": LAGOS_CENTER_LAT, "longitude": LAGOS_CENTER_LNG},
                    "radius": LAGOS_BIAS_RADIUS_METERS,
                }
            },
        }
        headers = {
            "Content-Type": "application/json",
            "X-Goog-Api-Key": self._api_key,
            "X-Goog-FieldMask": PLACES_AUTOCOMPLETE_FIELDMASK,
        }
        t0 = time.perf_counter()
        try:
            resp = self._http_request("POST", PLACES_AUTOCOMPLETE_URL, headers=headers, json_body=payload)
            latency_ms = int(round((time.perf_counter() - t0) * 1000))
            if resp.status_code in (403, 404):
                msg = f"Places API (New) Autocomplete unavailable on current key/project (HTTP {resp.status_code})."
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
                    error_message="Google Places API (New) quota / rate limit reached (HTTP 429).",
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
                error_message=f"Google Places Autocomplete error ({exc.__class__.__name__}).",
            )

        candidates: List[EvalCandidate] = []
        for item in (data.get("suggestions") or []):
            pred = item.get("placePrediction") or {}
            place_id = pred.get("placeId")
            full_text = str((pred.get("text") or {}).get("text") or "").strip()
            structured = pred.get("structuredFormat") or {}
            main_text = str((structured.get("mainText") or {}).get("text") or full_text).strip()
            types = list(pred.get("types") or [])
            if not main_text and not full_text:
                continue
            precision, _, _ = _classify_google_precision(
                types=types, name=main_text, housenumber=None, street=None
            )
            candidates.append(
                EvalCandidate(
                    name=main_text or full_text,
                    formatted_address=full_text or main_text,
                    latitude=None,
                    longitude=None,
                    provider=self.provider_id,
                    endpoint=endpoint,
                    precision=precision,
                    is_exact=False,  # Autocomplete suggestion alone has no verified coordinates
                    provider_verified_entrance=False,
                    provider_place_id=place_id,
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

    # 2. Places API (New) Place Details
    def places_details(
        self,
        place_id: str,
        *,
        session_token: Optional[str] = None,
        fallback_name: Optional[str] = None,
    ) -> EndpointCallResult:
        endpoint = "places_details_new"
        if not self._api_key:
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

        clean_id = place_id.replace("places/", "").strip()
        params = {"languageCode": "en"}
        if session_token:
            params["sessionToken"] = session_token
        headers = {
            "X-Goog-Api-Key": self._api_key,
            "X-Goog-FieldMask": PLACES_DETAILS_ESSENTIALS_FIELDMASK,
        }
        t0 = time.perf_counter()
        try:
            resp = self._http_request(
                "GET", f"{PLACES_DETAILS_BASE_URL}/{clean_id}", headers=headers, params=params
            )
            latency_ms = int(round((time.perf_counter() - t0) * 1000))
            if resp.status_code in (403, 404):
                msg = f"Places API (New) Place Details unavailable (HTTP {resp.status_code})."
                if resp.status_code == 403:
                    self._unavailable_endpoints[endpoint] = msg
                return EndpointCallResult(
                    provider=self.provider_id,
                    endpoint=endpoint,
                    status="endpoint_unavailable",
                    http_status=resp.status_code,
                    latency_ms=latency_ms,
                    request_count=1,
                    endpoint_available=resp.status_code != 403,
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
                    error_message="Google Place Details (New) rate limit reached (HTTP 429).",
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
                error_message=f"Google Place Details error ({exc.__class__.__name__}).",
            )

        loc = data.get("location") or {}
        lat = float(loc["latitude"]) if "latitude" in loc else None
        lng = float(loc["longitude"]) if "longitude" in loc else None
        formatted = str(data.get("formattedAddress") or "").strip()
        types = list(data.get("types") or [])
        if data.get("primaryType") and data["primaryType"] not in types:
            types.insert(0, data["primaryType"])
        hn, street, locality, region, country = _extract_google_components(
            data.get("addressComponents") or [], new_places_format=True
        )
        display_text = str((data.get("displayName") or {}).get("text") or "").strip()
        fallback_clean = str(fallback_name or "").strip()
        tset = {t.lower() for t in types}
        # Essentials FieldMask excludes `displayName` to avoid Pro SKU billing ($17/1k).
        # Prefer Details `displayName` if present, otherwise preserve Autocomplete `mainText`
        # (`fallback_name`) rather than inventing a landmark/business name from an address line.
        if display_text:
            name = display_text
        elif fallback_clean:
            name = fallback_clean
        elif hn and street:
            name = f"{hn} {street}".strip()
        elif street and ("route" in tset or "intersection" in tset):
            name = street
        else:
            name = formatted
        precision, is_exact, verified_ent = _classify_google_precision(
            types=types, name=name, housenumber=hn, street=street
        )
        candidate = EvalCandidate(
            name=name,
            formatted_address=formatted or name,
            latitude=lat,
            longitude=lng,
            provider=self.provider_id,
            endpoint=endpoint,
            precision=precision,
            is_exact=is_exact,
            provider_verified_entrance=verified_ent,
            housenumber=hn,
            street=street,
            locality=locality,
            region=region,
            country=country,
            raw_location_type=data.get("primaryType") or (types[0] if types else None),
            provider_place_id=data.get("id") or clean_id,
        )
        return EndpointCallResult(
            provider=self.provider_id,
            endpoint=endpoint,
            status="ok",
            http_status=resp.status_code,
            latency_ms=latency_ms,
            request_count=1,
            session_count=1 if session_token else 0,
            candidates=[candidate] if lat is not None and lng is not None else [],
        )

    # Combined session-token flow: Autocomplete (New) -> Place Details (New)
    def places_autocomplete_and_details(self, query: str) -> EndpointCallResult:
        endpoint = "places_autocomplete_and_details"
        if not self._api_key:
            return self._not_configured(endpoint)
        if not self.budget.has_capacity(2):
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=endpoint,
                status="budget_exceeded",
                latency_ms=0,
                error_message="Provider request budget cap reached (requires 2 requests for Autocomplete + Place Details).",
            )

        session_token = new_session_token()
        ac = self.places_autocomplete(query, session_token=session_token)
        if ac.status != "ok":
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=endpoint,
                status=ac.status,
                http_status=ac.http_status,
                latency_ms=ac.latency_ms,
                request_count=ac.request_count,
                session_count=0,
                endpoint_available=ac.endpoint_available,
                error_message=ac.error_message,
            )

        if not ac.candidates or not ac.candidates[0].provider_place_id:
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=endpoint,
                status="ok",
                http_status=ac.http_status,
                latency_ms=ac.latency_ms,
                request_count=ac.request_count,
                session_count=0,  # Abandoned/empty session (billed per autocomplete request)
                candidates=[],
            )

        top_ac = ac.candidates[0]
        details = self.places_details(
            top_ac.provider_place_id,
            session_token=session_token,
            fallback_name=top_ac.name,
        )
        combined_candidates = list(details.candidates)
        for cand in combined_candidates:
            cand.endpoint = endpoint
        # Retain remaining autocomplete predictions as secondary candidates for relevance auditing
        for extra in ac.candidates[1:]:
            extra.endpoint = endpoint
            combined_candidates.append(extra)

        return EndpointCallResult(
            provider=self.provider_id,
            endpoint=endpoint,
            status=details.status,
            http_status=details.http_status,
            latency_ms=ac.latency_ms + details.latency_ms,
            request_count=ac.request_count + details.request_count,
            session_count=1 if details.status == "ok" else 0,
            candidates=combined_candidates,
            endpoint_available=details.endpoint_available,
            error_message=details.error_message,
            compliance_note="Session-terminated via UUIDv4 sessionToken + Essentials FieldMask; non-persistent.",
        )

    # 3. Geocoding API (standard v3 JSON)
    def geocoding_v3(self, query: str) -> EndpointCallResult:
        endpoint = "geocoding_v3"
        if not self._api_key:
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
            "address": query,
            "components": "country:NG",
            "bounds": "6.20,2.70|6.75,4.35",
            "language": "en",
            "key": self._api_key,
        }
        t0 = time.perf_counter()
        try:
            resp = self._http_request("GET", GEOCODING_V3_URL, params=params)
            latency_ms = int(round((time.perf_counter() - t0) * 1000))
            if resp.status_code in (403, 404):
                msg = (
                    f"Google Geocoding API v3 unavailable on current key/project "
                    f"(HTTP {resp.status_code}; Maps Demo Keys support v4 only)."
                )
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
                    error_message="Google Geocoding API v3 rate limit reached (HTTP 429).",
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
                error_message=f"Google Geocoding v3 error ({exc.__class__.__name__}).",
            )

        g_status = str(data.get("status") or "").upper()
        if g_status == "REQUEST_DENIED":
            msg = f"Google Geocoding API denied access: {data.get('error_message') or 'REQUEST_DENIED'}"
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
        if g_status == "OVER_QUERY_LIMIT":
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=endpoint,
                status="rate_limited",
                http_status=resp.status_code,
                latency_ms=latency_ms,
                request_count=1,
                error_message="Google Geocoding API quota exceeded (OVER_QUERY_LIMIT).",
            )
        if g_status not in ("OK", "ZERO_RESULTS"):
            return EndpointCallResult(
                provider=self.provider_id,
                endpoint=endpoint,
                status="error",
                http_status=resp.status_code,
                latency_ms=latency_ms,
                request_count=1,
                error_message=f"Google Geocoding v3 returned status={g_status}.",
            )

        candidates: List[EvalCandidate] = []
        for item in (data.get("results") or []):
            geom = item.get("geometry") or {}
            loc = geom.get("location") or {}
            lat = float(loc["lat"]) if "lat" in loc else None
            lng = float(loc["lng"]) if "lng" in loc else None
            loc_type = str(geom.get("location_type") or "") or None
            partial_match = bool(item.get("partial_match", False))
            formatted = str(item.get("formatted_address") or "").strip()
            types = list(item.get("types") or [])
            hn, street, locality, region, country = _extract_google_components(
                item.get("address_components") or [], new_places_format=False
            )
            primary_name = f"{hn} {street}".strip() if (hn and street) else (street or formatted.split(",")[0].strip())
            precision, is_exact, verified_ent = _classify_google_precision(
                types=types,
                name=primary_name,
                housenumber=hn,
                street=street,
                location_type=loc_type,
                partial_match=partial_match,
            )
            candidates.append(
                EvalCandidate(
                    name=primary_name,
                    formatted_address=formatted,
                    latitude=lat,
                    longitude=lng,
                    provider=self.provider_id,
                    endpoint=endpoint,
                    precision=precision,
                    is_exact=is_exact,
                    provider_verified_entrance=verified_ent,
                    housenumber=hn,
                    street=street,
                    locality=locality,
                    region=region,
                    country=country,
                    raw_location_type=loc_type,
                    partial_match=partial_match,
                    provider_place_id=item.get("place_id"),
                )
            )

        return EndpointCallResult(
            provider=self.provider_id,
            endpoint=endpoint,
            status="ok",
            http_status=resp.status_code,
            latency_ms=latency_ms,
            request_count=1,
            candidates=candidates,
        )

    # 4. Geocoding API v4 Search for Destinations
    def geocoding_v4_destinations(self, query: str) -> EndpointCallResult:
        endpoint = "geocoding_v4_destinations"
        if not self._api_key:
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

        payload = {
            "addressQuery": {"addressQuery": query},
            "languageCode": "en",
            "regionCode": "NG",
        }
        headers = {
            "Content-Type": "application/json",
            "X-Goog-Api-Key": self._api_key,
            "X-Goog-FieldMask": GEOCODING_V4_FIELDMASK,
        }
        t0 = time.perf_counter()
        try:
            resp = self._http_request(
                "POST", GEOCODING_V4_DESTINATIONS_URL, headers=headers, json_body=payload
            )
            latency_ms = int(round((time.perf_counter() - t0) * 1000))
            if resp.status_code in (403, 404):
                msg = (
                    f"Google Geocoding API v4 SearchDestinations not available on this key/project "
                    f"(HTTP {resp.status_code})."
                )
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
                    error_message="Google Geocoding v4 Destinations rate limit reached (HTTP 429).",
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
                error_message=f"Google Geocoding v4 Destinations error ({exc.__class__.__name__}).",
            )

        candidates: List[EvalCandidate] = []
        for dest in (data.get("destinations") or []):
            primary = dest.get("primary") or {}
            entrances = [
                e
                for e in (dest.get("entrances") or [])
                if isinstance(e, dict)
                and (e.get("location") or {}).get("latitude") is not None
                and (e.get("location") or {}).get("longitude") is not None
            ]
            nav_points = [np for np in (dest.get("navigationPoints") or []) if isinstance(np, dict)]
            loc = (
                primary.get("location")
                or primary.get("displayPoint")
                or (entrances[0].get("location") if entrances else {})
                or {}
            )
            lat = float(loc["latitude"]) if "latitude" in loc else None
            lng = float(loc["longitude"]) if "longitude" in loc else None
            name = str((primary.get("displayName") or {}).get("text") or primary.get("formattedAddress") or "").strip()
            formatted = str(primary.get("formattedAddress") or name).strip()
            types = list(primary.get("types") or [])
            if primary.get("primaryType") and primary["primaryType"] not in types:
                types.insert(0, primary["primaryType"])
            # Structured postalAddress if returned
            postal = primary.get("postalAddress") or {}
            addr_lines = list(postal.get("addressLines") or [])
            street_line = addr_lines[0] if addr_lines else ""
            m_hn = re.match(r"^\s*(\d+[a-zA-Z]?)\s+(.+)$", street_line)
            hn = m_hn.group(1) if m_hn else None
            street = m_hn.group(2).strip() if m_hn else (street_line or None)
            locality = postal.get("locality") or postal.get("sublocality")
            region = postal.get("administrativeArea")
            country = postal.get("regionCode") or "NG"

            precision, is_exact, verified_ent = _classify_google_precision(
                types=types,
                name=name,
                housenumber=hn,
                street=street,
                location_type=primary.get("structureType"),
                entrance_count=len(entrances),
                navigation_point_count=len(nav_points),
            )
            candidates.append(
                EvalCandidate(
                    name=name or formatted,
                    formatted_address=formatted or name,
                    latitude=lat,
                    longitude=lng,
                    provider=self.provider_id,
                    endpoint=endpoint,
                    precision=precision,
                    is_exact=is_exact,
                    provider_verified_entrance=verified_ent,
                    housenumber=hn,
                    street=street,
                    locality=locality,
                    region=region,
                    country=country,
                    raw_location_type=primary.get("structureType") or ("entrances" if entrances else None),
                    provider_place_id=primary.get("placeId") or primary.get("place"),
                    entrance_count=len(entrances),
                    navigation_point_count=len(nav_points),
                )
            )

        return EndpointCallResult(
            provider=self.provider_id,
            endpoint=endpoint,
            status="ok",
            http_status=resp.status_code,
            latency_ms=latency_ms,
            request_count=1,
            candidates=candidates,
        )
