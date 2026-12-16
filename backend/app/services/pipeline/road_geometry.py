"""
One-time / admin-only road-geometry enrichment service for canonical transit edges.

Design guarantees:
- NEVER invoked during normal user routing requests (`/api/v1/routing/*`).
- Uses the current supported HeiGIT OpenRouteService host
  (`https://api.heigit.org/openrouteservice`), NOT the deprecated `api.openrouteservice.org`.
- Caches precision-5 encoded polylines in `edges.geometry_polyline` with explicit
  provenance `edges.geometry_source = "osm_road_approx"` (never falsely labelled as
  `verified_transit_path` and never overwriting verified transit paths).
- Preserves stop-to-stop `corridor_direct` fallback for any edge that cannot be enriched
  or represents a non-road mode (e.g. `ferry`).
"""
import logging
import math
import threading
import time
from collections import deque
from datetime import datetime, timezone
from typing import Any, Callable, Deque, Dict, List, Optional, Tuple
from urllib.parse import urlparse
import httpx
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.transit import BusStop, Edge
from app.services.location_service import extract_coords
from app.services.routing.geometry import (
    GEOMETRY_SOURCE_CORRIDOR_DIRECT,
    GEOMETRY_SOURCE_OSM_ROAD_APPROX,
    GEOMETRY_SOURCE_VERIFIED_TRANSIT,
    OSM_ATTRIBUTION_TEXT,
    encode_polyline,
    lng_lat_to_lat_lng,
)

logger = logging.getLogger(__name__)

# Map transit modes to OpenRouteService routing profiles (ferry excluded — waterways are not roads)
MODE_TO_ORS_PROFILE: Dict[str, Optional[str]] = {
    "walk": "foot-walking",
    "brt": "driving-car",
    "bus": "driving-car",
    "shuttle": "driving-car",
    "danfo": "driving-car",
    "keke": "driving-car",
    "ferry": None,
}

# Reject deprecated ORS host defensively so misconfigured env vars never hit shut-down endpoints
DEPRECATED_ORS_HOST = "api.openrouteservice.org"
DEFAULT_HEIGIT_ORS_BASE_URL = "https://api.heigit.org/openrouteservice"

ORS_ATTRIBUTION_TEXT = (
    "© OpenStreetMap contributors · Pedestrian routing via OpenRouteService (HeiGIT)"
)
OSRM_FOOT_ATTRIBUTION_TEXT = "© OpenStreetMap contributors · Pedestrian routing via OSRM"

# OpenRouteService v2 instruction type code -> normalized semantic maneuver string
ORS_STEP_TYPE_MAP: Dict[int, str] = {
    0: "turn_left",
    1: "turn_right",
    2: "sharp_left",
    3: "sharp_right",
    4: "slight_left",
    5: "slight_right",
    6: "continue",
    7: "roundabout",
    8: "exit_roundabout",
    9: "arrive",
    10: "depart",
    11: "continue",
    12: "keep_left",
    13: "keep_right",
}


class ORSRoutingError(RuntimeError):
    """Sanitized OpenRouteService error (never includes credentials)."""

    def __init__(self, error_kind: str, message: str, status_code: Optional[int] = None):
        super().__init__(message)
        self.error_kind = error_kind
        self.message = message
        self.status_code = status_code


def _haversine_meters(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371000.0
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lng2 - lng1)
    a = math.sin(dphi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2.0) ** 2
    return r * 2.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def normalize_ors_base_url(base_url: Optional[str]) -> str:
    """
    Normalizes OPENROUTESERVICE_BASE_URL to the official HeiGIT OpenRouteService API prefix.
    - Rejects deprecated `api.openrouteservice.org` (permanently shut down).
    - Accepts both `https://api.heigit.org` and `https://api.heigit.org/openrouteservice`.
    - Strips trailing slashes to prevent HTTP 405 errors on HeiGIT gateway.
    """
    cleaned = (base_url or DEFAULT_HEIGIT_ORS_BASE_URL).strip().rstrip("/")
    if not cleaned:
        return DEFAULT_HEIGIT_ORS_BASE_URL
    if DEPRECATED_ORS_HOST in cleaned.lower():
        raise ValueError(
            "Deprecated OpenRouteService host detected. "
            "Use https://api.heigit.org/openrouteservice instead."
        )
    parsed = urlparse(cleaned)
    host = (parsed.hostname or "").lower()
    path = (parsed.path or "").rstrip("/")
    if host == "api.heigit.org" and path == "":
        return f"{cleaned}/openrouteservice"
    return cleaned


def _normalize_ors_maneuver_type(raw_type: Any) -> Optional[str]:
    if raw_type is None:
        return None
    try:
        code = int(raw_type)
        return ORS_STEP_TYPE_MAP.get(code, str(code))
    except (TypeError, ValueError):
        cleaned = str(raw_type).strip().lower()
        return cleaned or None


_walking_cache_lock = threading.Lock()
_walking_cache: Dict[str, Tuple[float, Dict[str, Any]]] = {}
_WALKING_CACHE_MAX_ENTRIES = 512

# OpenRouteService Standard quota & cooldown state (40 req/min, 2,000 req/day)
_ors_rate_lock = threading.Lock()
_ors_minute_timestamps: Deque[float] = deque()
_ors_day_count_key: str = ""
_ors_day_count: int = 0
_ors_cooldown_until: float = 0.0
_ors_cooldown_reason: Optional[str] = None

# OSRM Foot strict 1 req/s rate discipline
_osrm_rate_lock = threading.Lock()
_osrm_last_request_monotonic: float = 0.0
_OSRM_MIN_INTERVAL_SECONDS = 1.05


def clear_walking_route_cache() -> None:
    """Clears in-memory pedestrian caches and ORS/OSRM rate-limit windows (used in tests)."""
    global _osrm_last_request_monotonic, _ors_day_count_key, _ors_day_count
    global _ors_cooldown_until, _ors_cooldown_reason
    with _walking_cache_lock:
        _walking_cache.clear()
    with _ors_rate_lock:
        _ors_minute_timestamps.clear()
        _ors_day_count_key = ""
        _ors_day_count = 0
        _ors_cooldown_until = 0.0
        _ors_cooldown_reason = None
    with _osrm_rate_lock:
        _osrm_last_request_monotonic = 0.0


def _cache_get(cache_key: str) -> Optional[Dict[str, Any]]:
    now = time.monotonic()
    with _walking_cache_lock:
        entry = _walking_cache.get(cache_key)
        if entry and now < entry[0]:
            return {**entry[1], "cached": True}
        if entry:
            _walking_cache.pop(cache_key, None)
    return None


def _cache_set(cache_key: str, value: Dict[str, Any], ttl: int) -> None:
    if ttl <= 0:
        return
    with _walking_cache_lock:
        if len(_walking_cache) >= _WALKING_CACHE_MAX_ENTRIES:
            oldest_key = next(iter(_walking_cache))
            _walking_cache.pop(oldest_key, None)
        stored = {k: v for k, v in value.items() if k != "cached"}
        _walking_cache[cache_key] = (time.monotonic() + ttl, stored)


def _ors_acquire_quota_slot() -> None:
    """
    Enforces OpenRouteService Standard plan rate/daily guardrails and active cooldowns
    before making an outbound request. Raises ORSRoutingError so the caller can fail over
    immediately to OSRM Foot without wasting latency or exceeding Standard quotas.
    """
    global _ors_day_count_key, _ors_day_count, _ors_cooldown_until, _ors_cooldown_reason

    now = time.monotonic()
    utc_day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    max_per_min = max(1, int(getattr(settings, "ORS_MAX_REQUESTS_PER_MINUTE", 35)))
    max_per_day = max(1, int(getattr(settings, "ORS_MAX_REQUESTS_PER_DAY", 1900)))

    with _ors_rate_lock:
        if _ors_cooldown_until > now:
            remaining = max(1, int(math.ceil(_ors_cooldown_until - now)))
            reason = _ors_cooldown_reason or "OpenRouteService temporary cooldown active"
            raise ORSRoutingError(
                "rate_limited",
                f"{reason} (retrying in ~{remaining}s).",
                status_code=429,
            )

        # Prune timestamps older than 60s
        cutoff = now - 60.0
        while _ors_minute_timestamps and _ors_minute_timestamps[0] < cutoff:
            _ors_minute_timestamps.popleft()

        if len(_ors_minute_timestamps) >= max_per_min:
            raise ORSRoutingError(
                "quota_guard",
                f"OpenRouteService per-minute safety quota ({max_per_min}/min) reached.",
                status_code=429,
            )

        if _ors_day_count_key != utc_day:
            _ors_day_count_key = utc_day
            _ors_day_count = 0

        if _ors_day_count >= max_per_day:
            raise ORSRoutingError(
                "quota_guard",
                f"OpenRouteService daily safety quota ({max_per_day}/day) reached.",
                status_code=429,
            )

        _ors_minute_timestamps.append(now)
        _ors_day_count += 1


def _ors_set_cooldown(seconds: float, reason: str) -> None:
    global _ors_cooldown_until, _ors_cooldown_reason
    clamped = max(15.0, min(float(seconds), 300.0))
    with _ors_rate_lock:
        _ors_cooldown_until = max(_ors_cooldown_until, time.monotonic() + clamped)
        _ors_cooldown_reason = reason


def fetch_ors_road_polyline(
    origin_lat: float,
    origin_lng: float,
    dest_lat: float,
    dest_lng: float,
    profile: str,
    api_key: str,
    base_url: str,
    timeout_seconds: float = 15.0,
) -> Optional[str]:
    """
    Request a road-aligned GeoJSON LineString from HeiGIT OpenRouteService API v2
    and return a precision-5 Google encoded polyline (`[lat, lng]` order).
    """
    cleaned_base = normalize_ors_base_url(base_url)

    url = f"{cleaned_base}/v2/directions/{profile}/geojson"
    payload = {
        "coordinates": [
            [float(origin_lng), float(origin_lat)],
            [float(dest_lng), float(dest_lat)],
        ]
    }
    headers = {
        "Authorization": api_key,
        "Content-Type": "application/json",
        "Accept": "application/geo+json, application/json",
        "User-Agent": settings.GEOCODING_USER_AGENT,
    }

    with httpx.Client(timeout=httpx.Timeout(timeout_seconds, connect=min(5.0, timeout_seconds))) as client:
        resp = client.post(url, json=payload, headers=headers)
        resp.raise_for_status()
        body = resp.json()

    features = body.get("features") or []
    if not features:
        return None
    geometry = features[0].get("geometry") or {}
    raw_coords = geometry.get("coordinates") or []
    if len(raw_coords) < 2:
        return None

    lat_lng_coords = lng_lat_to_lat_lng(raw_coords)
    if len(lat_lng_coords) < 2:
        return None
    return encode_polyline(lat_lng_coords)


def fetch_ors_walking_route(
    origin_lat: float,
    origin_lng: float,
    dest_lat: float,
    dest_lng: float,
    api_key: str,
    base_url: str = DEFAULT_HEIGIT_ORS_BASE_URL,
    timeout_seconds: Optional[float] = None,
    cache_ttl_seconds: Optional[int] = None,
) -> Optional[Dict[str, Any]]:
    """
    Primary pedestrian walking-route client for HeiGIT OpenRouteService API v2 (`foot-walking`).

    Guarantees:
    - Always targets the official HeiGIT API host (`https://api.heigit.org/openrouteservice`).
    - Server-side TTL caching (default 10 min on ~11m coordinate buckets) avoids duplicate quota usage.
    - Enforces OpenRouteService Standard plan guardrails (per-minute + daily limits) and HTTP 429/401/403
      cooldowns so failures hand off quickly to OSRM Foot without leaking API keys.
    - Returns road-following `[lat, lng]` coordinates, precision-5 polyline, distance, duration,
      and normalized turn-by-turn steps with coordinates and street names.
    - Never fabricates straight-line geometry if ORS is unavailable.
    """
    cleaned_key = (api_key or "").strip()
    if not cleaned_key:
        raise ORSRoutingError("auth_error", "OPENROUTESERVICE_API_KEY is missing.", status_code=401)

    cleaned_base = normalize_ors_base_url(base_url)

    # Guard against unrealistic cross-country pedestrian calls (well under ORS 100 km Standard limit)
    max_walk_m = int(getattr(settings, "ORS_MAX_WALKING_DISTANCE_METERS", 25000))
    straight_m = _haversine_meters(origin_lat, origin_lng, dest_lat, dest_lng)
    if straight_m > max_walk_m:
        raise ORSRoutingError(
            "distance_limit",
            f"Walking distance ({int(round(straight_m))}m) exceeds pedestrian routing ceiling ({max_walk_m}m).",
        )

    ttl = (
        cache_ttl_seconds
        if cache_ttl_seconds is not None
        else int(getattr(settings, "WALKING_ROUTING_CACHE_TTL_SECONDS", 600))
    )
    cache_key = (
        f"ors:{cleaned_base}:{origin_lat:.4f},{origin_lng:.4f}->{dest_lat:.4f},{dest_lng:.4f}"
    )
    cached_hit = _cache_get(cache_key)
    if cached_hit is not None:
        return cached_hit

    # Enforce Standard plan quota & cooldown before hitting api.heigit.org
    _ors_acquire_quota_slot()

    effective_timeout = (
        float(timeout_seconds)
        if timeout_seconds is not None
        else float(getattr(settings, "ORS_TIMEOUT_SECONDS", 8.0))
    )
    url = f"{cleaned_base}/v2/directions/foot-walking/geojson"
    payload = {
        "coordinates": [
            [float(origin_lng), float(origin_lat)],
            [float(dest_lng), float(dest_lat)],
        ],
        "instructions": True,
        "language": "en",
        "units": "m",
    }
    headers = {
        "Authorization": cleaned_key,
        "Content-Type": "application/json",
        "Accept": "application/geo+json, application/json",
        "User-Agent": settings.GEOCODING_USER_AGENT,
    }

    try:
        with httpx.Client(
            timeout=httpx.Timeout(effective_timeout, connect=min(4.0, effective_timeout))
        ) as client:
            resp = client.post(url, json=payload, headers=headers)
    except httpx.TimeoutException as exc:
        raise ORSRoutingError("timeout", "OpenRouteService request timed out.") from exc
    except httpx.HTTPError as exc:
        raise ORSRoutingError(
            "upstream_error", f"OpenRouteService network error ({exc.__class__.__name__})."
        ) from exc

    status = resp.status_code
    if status in (401, 403):
        _ors_set_cooldown(120.0, f"OpenRouteService authentication rejected (HTTP {status})")
        raise ORSRoutingError(
            "auth_error",
            f"OpenRouteService API key was rejected (HTTP {status}).",
            status_code=status,
        )
    if status == 429:
        retry_after_raw = resp.headers.get("Retry-After")
        cooldown_s = float(getattr(settings, "ORS_RATE_LIMIT_COOLDOWN_SECONDS", 60))
        if retry_after_raw:
            try:
                cooldown_s = max(cooldown_s, float(retry_after_raw))
            except ValueError:
                pass
        _ors_set_cooldown(cooldown_s, "OpenRouteService Standard rate limit or quota exceeded (HTTP 429)")
        raise ORSRoutingError(
            "rate_limited",
            "OpenRouteService rate limit or daily quota exceeded (HTTP 429).",
            status_code=429,
        )
    if status >= 400:
        # Sanitize upstream error detail (never echo request headers/key)
        ors_err_msg = None
        try:
            err_body = resp.json()
            err_obj = err_body.get("error")
            if isinstance(err_obj, dict):
                ors_err_msg = str(err_obj.get("message") or "").strip() or None
            elif isinstance(err_obj, str):
                ors_err_msg = err_obj.strip() or None
        except Exception:
            ors_err_msg = None
        detail = f": {ors_err_msg[:140]}" if ors_err_msg else ""
        raise ORSRoutingError(
            "upstream_error",
            f"OpenRouteService returned HTTP {status}{detail}",
            status_code=status,
        )

    # Proactively honor remaining rate-limit header if provider signals exhaustion
    remaining_hdr = resp.headers.get("x-ratelimit-remaining") or resp.headers.get("X-RateLimit-Remaining")
    if remaining_hdr is not None:
        try:
            if int(remaining_hdr) <= 0:
                _ors_set_cooldown(
                    float(getattr(settings, "ORS_RATE_LIMIT_COOLDOWN_SECONDS", 60)),
                    "OpenRouteService rate-limit window exhausted",
                )
        except ValueError:
            pass

    body = resp.json()
    features = body.get("features") or []
    if not features:
        return None
    feat = features[0]
    raw_coords = (feat.get("geometry") or {}).get("coordinates") or []
    lat_lng_coords = lng_lat_to_lat_lng(raw_coords)
    if len(lat_lng_coords) < 2:
        return None

    props = feat.get("properties") or {}
    summary = props.get("summary") or {}
    segments = props.get("segments") or []
    steps: List[Dict[str, Any]] = []
    for seg in segments:
        for st in seg.get("steps") or []:
            instr = str(st.get("instruction") or "").strip()
            if instr:
                way_pts = st.get("way_points") or []
                step_lat = None
                step_lng = None
                if isinstance(way_pts, list) and len(way_pts) >= 1:
                    idx = int(way_pts[0])
                    if 0 <= idx < len(lat_lng_coords):
                        step_lat, step_lng = lat_lng_coords[idx][0], lat_lng_coords[idx][1]
                raw_name = str(st.get("name") or "").strip()
                street_name = None if raw_name in ("", "-") else raw_name
                steps.append(
                    {
                        "instruction": instr,
                        "distance_meters": int(round(float(st.get("distance") or 0))),
                        "duration_seconds": int(round(float(st.get("duration") or 0))),
                        "lat": step_lat,
                        "lng": step_lng,
                        "street_name": street_name,
                        "maneuver_type": _normalize_ors_maneuver_type(st.get("type")),
                    }
                )

    distance_meters = int(round(float(summary.get("distance") or 0)))
    duration_seconds = float(summary.get("duration") or 0)
    duration_minutes = max(1, int(round(duration_seconds / 60.0))) if duration_seconds > 0 else 1

    result = {
        "coordinates": lat_lng_coords,
        "polyline": encode_polyline(lat_lng_coords),
        "distance_meters": distance_meters,
        "duration_minutes": duration_minutes,
        "steps": steps,
        "cached": False,
    }
    _cache_set(cache_key, result, ttl)
    return result


def _format_osrm_step_instruction(step: Dict[str, Any]) -> str:
    maneuver = step.get("maneuver") or {}
    m_type = str(maneuver.get("type") or "").strip().lower()
    modifier = str(maneuver.get("modifier") or "").strip().lower()
    street = str(step.get("name") or "").strip()
    street_ref = f" onto {street}" if street else ""
    along_street = f" along {street}" if street else ""

    if m_type == "depart":
        return f"Start walking{along_street}" if street else "Start walking along the footpath"
    if m_type == "arrive":
        side = f" on your {modifier}" if modifier in ("left", "right") else ""
        return f"Arrive at your stop or destination{side}"
    if m_type in ("roundabout", "rotary"):
        exit_num = maneuver.get("exit")
        exit_part = f" and take exit {exit_num}" if exit_num else ""
        return f"At the roundabout, continue{exit_part}{street_ref}"
    if m_type == "new name":
        return f"Continue{along_street}" if street else "Continue straight"
    if m_type in ("turn", "end of road", "fork", "merge", "continue"):
        if modifier == "uturn":
            return f"Turn around{street_ref}"
        if modifier in ("slight left", "slight right"):
            return f"Keep {modifier.replace('slight ', '')}{street_ref}"
        if modifier in ("left", "right", "sharp left", "sharp right"):
            return f"Turn {modifier}{street_ref}"
        return f"Continue straight{along_street}"
    return f"Continue{along_street}" if street else "Continue walking"


def fetch_osrm_walking_route(
    origin_lat: float,
    origin_lng: float,
    dest_lat: float,
    dest_lng: float,
    base_url: str = "https://routing.openstreetmap.de/routed-foot",
    timeout_seconds: float = 8.0,
    cache_ttl_seconds: Optional[int] = None,
) -> Optional[Dict[str, Any]]:
    """
    Request a real pedestrian footpath route from FOSSGIS OSRM Foot (or a self-hosted OSRM
    instance configured via OSRM_FOOT_BASE_URL).

    Respects FOSSGIS fair-use requirements:
    - Server-side TTL caching (default 10 min) on 4-decimal (~11m) coordinate buckets.
    - Strict <= 1 request/second pacing across requests.
    - Explicit application User-Agent and Referer headers.
    """
    global _osrm_last_request_monotonic

    cleaned_base = (base_url or "https://routing.openstreetmap.de/routed-foot").strip().rstrip("/")
    ttl = (
        cache_ttl_seconds
        if cache_ttl_seconds is not None
        else settings.WALKING_ROUTING_CACHE_TTL_SECONDS
    )
    cache_key = (
        f"osrm:{cleaned_base}:{origin_lat:.4f},{origin_lng:.4f}->{dest_lat:.4f},{dest_lng:.4f}"
    )

    cached_hit = _cache_get(cache_key)
    if cached_hit is not None:
        return cached_hit

    # Enforce strict <= 1 req/s rate discipline on public FOSSGIS OSRM
    with _osrm_rate_lock:
        elapsed = time.monotonic() - _osrm_last_request_monotonic
        if _osrm_last_request_monotonic > 0 and elapsed < _OSRM_MIN_INTERVAL_SECONDS:
            wait_s = _OSRM_MIN_INTERVAL_SECONDS - elapsed
            if wait_s <= 1.2:
                time.sleep(wait_s)
        _osrm_last_request_monotonic = time.monotonic()

    url = (
        f"{cleaned_base}/route/v1/foot/"
        f"{float(origin_lng):.6f},{float(origin_lat):.6f};"
        f"{float(dest_lng):.6f},{float(dest_lat):.6f}"
    )
    headers = {
        "User-Agent": settings.GEOCODING_USER_AGENT,
        "Referer": "https://rydr.ng",
        "Accept": "application/json",
    }
    params = {
        "overview": "full",
        "geometries": "geojson",
        "steps": "true",
    }

    with httpx.Client(timeout=httpx.Timeout(timeout_seconds, connect=min(4.0, timeout_seconds))) as client:
        resp = client.get(url, params=params, headers=headers)
        resp.raise_for_status()
        body = resp.json()

    if body.get("code") != "Ok":
        return None
    routes = body.get("routes") or []
    if not routes:
        return None

    route = routes[0]
    raw_coords = (route.get("geometry") or {}).get("coordinates") or []
    lat_lng_coords = lng_lat_to_lat_lng(raw_coords)
    if len(lat_lng_coords) < 2:
        return None

    steps: List[Dict[str, Any]] = []
    for leg in route.get("legs") or []:
        for st in leg.get("steps") or []:
            maneuver = st.get("maneuver") or {}
            loc = maneuver.get("location") or []
            step_lng = float(loc[0]) if len(loc) >= 2 else None
            step_lat = float(loc[1]) if len(loc) >= 2 else None
            instr = _format_osrm_step_instruction(st)
            steps.append(
                {
                    "instruction": instr,
                    "distance_meters": int(round(float(st.get("distance") or 0))),
                    "duration_seconds": int(round(float(st.get("duration") or 0))),
                    "lat": step_lat,
                    "lng": step_lng,
                    "street_name": str(st.get("name") or "").strip() or None,
                    "maneuver_type": str(maneuver.get("type") or "").strip() or None,
                }
            )

    distance_meters = int(round(float(route.get("distance") or 0)))
    duration_seconds = float(route.get("duration") or 0)
    duration_minutes = max(1, int(round(duration_seconds / 60.0))) if duration_seconds > 0 else 1

    result = {
        "coordinates": lat_lng_coords,
        "polyline": encode_polyline(lat_lng_coords),
        "distance_meters": distance_meters,
        "duration_minutes": duration_minutes,
        "steps": steps,
        "cached": False,
    }

    _cache_set(cache_key, result, ttl)
    return result


class RoadGeometryEnricher:
    """
    Admin-triggered batch enricher that caches OSM road-aligned polylines onto
    PostgreSQL `edges` rows. Deduplicates identical `(origin, dest, profile)` queries
    so multiple corridors sharing a segment only trigger one external lookup.
    """

    def __init__(
        self,
        db: Session,
        api_key: Optional[str] = None,
        base_url: Optional[str] = None,
        fetcher: Optional[Callable[..., Optional[str]]] = None,
        delay_seconds: float = 0.5,
    ):
        self.db = db
        self.api_key = (api_key if api_key is not None else (settings.OPENROUTESERVICE_API_KEY or "")).strip()
        self.base_url = (base_url or settings.OPENROUTESERVICE_BASE_URL or "https://api.heigit.org/openrouteservice").strip()
        self.fetcher = fetcher or fetch_ors_road_polyline
        self.delay_seconds = max(0.0, float(delay_seconds))

    def enrich_active_edges(
        self,
        overwrite_approx: bool = False,
        max_requests: int = 100,
    ) -> Dict[str, Any]:
        if self.fetcher is fetch_ors_road_polyline and not self.api_key:
            return {
                "success": False,
                "error": "OPENROUTESERVICE_API_KEY is not configured in this environment.",
            }

        if DEPRECATED_ORS_HOST in self.base_url.lower():
            return {
                "success": False,
                "error": "Deprecated OpenRouteService host configured. Use https://api.heigit.org/openrouteservice.",
            }

        stops: Dict[str, BusStop] = {
            s.id: s for s in self.db.query(BusStop).filter(BusStop.status == "active").all()
        }
        edges: List[Edge] = self.db.query(Edge).filter(Edge.status == "active").all()

        # Group edges by unique (origin_stop_id, dest_stop_id, profile) to minimize API calls
        groups: Dict[Tuple[str, str, str], List[Edge]] = {}
        skipped_verified = 0
        skipped_existing = 0
        skipped_non_road = 0
        skipped_missing_coords = 0

        for edge in edges:
            current_source = (edge.geometry_source or "").strip().lower()
            if current_source == GEOMETRY_SOURCE_VERIFIED_TRANSIT:
                skipped_verified += 1
                continue
            if edge.geometry_polyline and not overwrite_approx:
                skipped_existing += 1
                continue

            mode = (edge.transport_type or "bus").lower().strip()
            profile = MODE_TO_ORS_PROFILE.get(mode, "driving-car")
            if profile is None:
                skipped_non_road += 1
                continue

            o_stop = stops.get(edge.origin_stop_id)
            d_stop = stops.get(edge.dest_stop_id)
            if not o_stop or not d_stop:
                skipped_missing_coords += 1
                continue
            o_lat, o_lng = extract_coords(o_stop)
            d_lat, d_lng = extract_coords(d_stop)
            if o_lat is None or o_lng is None or d_lat is None or d_lng is None:
                skipped_missing_coords += 1
                continue

            key = (edge.origin_stop_id, edge.dest_stop_id, profile)
            groups.setdefault(key, []).append(edge)

        requests_made = 0
        edges_enriched = 0
        edges_failed = 0
        warnings: List[str] = []

        for (origin_id, dest_id, profile), group_edges in groups.items():
            if requests_made >= max_requests:
                warnings.append(f"Reached max_requests cap ({max_requests}); remaining segments left as corridor_direct.")
                break

            o_lat, o_lng = extract_coords(stops[origin_id])
            d_lat, d_lng = extract_coords(stops[dest_id])

            if requests_made > 0 and self.delay_seconds > 0:
                time.sleep(self.delay_seconds)

            requests_made += 1
            try:
                encoded = self.fetcher(
                    origin_lat=o_lat,
                    origin_lng=o_lng,
                    dest_lat=d_lat,
                    dest_lng=d_lng,
                    profile=profile,
                    api_key=self.api_key,
                    base_url=self.base_url,
                )
            except Exception as exc:
                edges_failed += len(group_edges)
                warnings.append(f"{origin_id}->{dest_id} ({profile}): {exc.__class__.__name__}")
                logger.warning("Road geometry lookup failed for %s -> %s (%s): %s", origin_id, dest_id, profile, exc.__class__.__name__)
                continue

            if not encoded:
                edges_failed += len(group_edges)
                for edge in group_edges:
                    if not edge.geometry_source:
                        edge.geometry_source = GEOMETRY_SOURCE_CORRIDOR_DIRECT
                warnings.append(f"{origin_id}->{dest_id} ({profile}): empty road geometry returned")
                continue

            for edge in group_edges:
                edge.geometry_polyline = encoded
                edge.geometry_source = GEOMETRY_SOURCE_OSM_ROAD_APPROX
                edges_enriched += 1

        self.db.commit()
        return {
            "success": True,
            "provider": "openrouteservice_heigit",
            "attribution": OSM_ATTRIBUTION_TEXT,
            "geometry_source_assigned": GEOMETRY_SOURCE_OSM_ROAD_APPROX,
            "unique_segments_queried": requests_made,
            "edges_enriched": edges_enriched,
            "edges_failed": edges_failed,
            "skipped_verified": skipped_verified,
            "skipped_existing": skipped_existing,
            "skipped_non_road": skipped_non_road,
            "skipped_missing_coords": skipped_missing_coords,
            "warnings": warnings[:20],
        }
