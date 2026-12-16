"""
Server-side geocoding and address autocomplete abstraction for Rydr.

Default provider: Photon (https://photon.komoot.io or self-hosted PHOTON_BASE_URL)
- Explicitly designed for type-as-you-go address autocomplete (unlike public Nominatim).
- Built on OpenStreetMap data (requires © OpenStreetMap contributors attribution).
- No API key or billing dependency required for development/staging; swap PHOTON_BASE_URL
  to a self-hosted Photon instance for high-volume production traffic, or set
  GEOCODING_PROVIDER=ors with OPENROUTESERVICE_API_KEY to use HeiGIT Pelias.

Privacy & Fair Use:
- Never logs raw user search queries or residential addresses.
- Enforces server-side TTL caching and sliding-window request rate protection.
"""
from __future__ import annotations

import abc
from collections import deque
from dataclasses import dataclass, field
from difflib import SequenceMatcher
import logging
import math
import re
import threading
import time
from typing import Any, Deque, Dict, List, Optional, Tuple

import httpx

_REAL_HTTPX_CLIENT = httpx.Client

from app.core.config import settings
from app.schemas.search import AddressComponents, SearchResult
from app.services.service_area import (
    STATUS_OUTSIDE_SERVICE_AREA,
    detect_out_of_lagos_intent,
    extract_unrecognized_trailing_qualifiers,
    get_service_area_bounds,
    validate_service_area_point,
)

logger = logging.getLogger(__name__)

# Lagos metropolitan centre used as default geographic search bias
LAGOS_CENTER_LAT = 6.5244
LAGOS_CENTER_LNG = 3.3792

# Greater Lagos + Ogun commuter belt (includes Badagry, Ota, Mowe, Ikorodu, Epe)
SW_NIGERIA_LAT_MIN = 6.15
SW_NIGERIA_LAT_MAX = 7.35
SW_NIGERIA_LNG_MIN = 2.50
SW_NIGERIA_LNG_MAX = 4.65

# Nigeria national bounding box for graceful validation of user bias coordinates
NIGERIA_LAT_MIN = 4.1
NIGERIA_LAT_MAX = 14.0
NIGERIA_LNG_MIN = 2.6
NIGERIA_LNG_MAX = 14.8

PHOTON_ATTRIBUTION = "Search data © OpenStreetMap contributors · Geocoding via Photon"
ORS_PELIAS_ATTRIBUTION = "Search data © OpenStreetMap contributors · Geocoding via OpenRouteService Pelias"
HEIGIT_PELIAS_BASE_URL = "https://api.heigit.org/pelias/v1"

CATEGORY_LABELS: Dict[str, str] = {
    "entrance": "Mapped entrance / gate",
    "manual_pin": "Map pin",
    "address": "Address",
    "street": "Street",
    "neighbourhood": "Neighbourhood",
    "landmark": "Landmark",
    "place": "Place",
    "bus_stop": "Bus stop",
    "bus_terminal": "Bus terminal",
    "saved": "Saved place",
}

PRECISION_NOTES: Dict[str, Optional[str]] = {
    "entrance": None,
    "manual_pin": "Passenger-placed map pin — not a mapped building or entrance record.",
    "building": None,
    "bus_stop": None,
    "street": "Street-level match — adjust the pin on the map to your exact building or gate.",
    "neighbourhood": "Estate or neighbourhood area — drag the pin on the map to your exact spot.",
    "area_centroid": "Approximate area centre — drag the pin on the map to confirm the exact point.",
}

_ENTRANCE_OSM_BARRIERS = {
    "gate",
    "entrance",
    "lift_gate",
    "swing_gate",
    "sally_port",
    "turnstile",
    "cycle_barrier",
}

_ENTRANCE_NAME_RE = re.compile(
    r"\b(?:main\s+gate|first\s+gate|second\s+gate|third\s+gate|1st\s+gate|2nd\s+gate|3rd\s+gate|"
    r"estate\s+gate|pedestrian\s+gate|back\s+gate|side\s+gate|gate\s+\d+|main\s+entrance|entrance)\b",
    re.IGNORECASE,
)

_LARGE_AREA_OSM_VALUES = {
    "university",
    "college",
    "airport",
    "aerodrome",
    "marketplace",
    "park",
    "stadium",
}

LANDMARK_OSM_VALUES = {
    "university",
    "college",
    "school",
    "hospital",
    "clinic",
    "mall",
    "marketplace",
    "stadium",
    "airport",
    "aerodrome",
    "place_of_worship",
    "church",
    "mosque",
    "townhall",
    "courthouse",
    "embassy",
    "police",
    "museum",
    "theatre",
    "cinema",
    "park",
    "library",
    "monument",
    "memorial",
    "attraction",
    "ferry_terminal",
    "train_station",
    "station",
    "retail",
}


def _haversine_meters(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371000.0
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2.0 * r * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def _deduplicate_external_results(items: List[SearchResult]) -> List[SearchResult]:
    """
    Collapse duplicate external geocoding results representing segments of the
    same road (for example multiple OSM ways for Bourdillon Road or Admiralty Way)
    or overlapping POIs/nodes within a tight radius.
    """
    deduped: List[SearchResult] = []
    for item in items:
        norm_name = item.name.lower().strip()
        norm_sub = (item.subtitle or "").lower().strip()
        is_dup = False
        for existing in deduped:
            if existing.name.lower().strip() == norm_name and existing.category == item.category:
                dist = _haversine_meters(
                    existing.latitude, existing.longitude, item.latitude, item.longitude
                )
                same_subtitle = (existing.subtitle or "").lower().strip() == norm_sub
                threshold = (
                    3500.0
                    if (item.category == "street" and same_subtitle)
                    else (1800.0 if item.category == "street" else 250.0)
                )
                if dist <= threshold:
                    is_dup = True
                    break
        if not is_dup:
            deduped.append(item)
    return deduped


def _is_in_lagos_service_area(lat: float, lng: float) -> bool:
    return validate_service_area_point(lat, lng).is_valid


def _is_in_sw_nigeria(lat: float, lng: float) -> bool:
    return (
        SW_NIGERIA_LAT_MIN <= lat <= SW_NIGERIA_LAT_MAX
        and SW_NIGERIA_LNG_MIN <= lng <= SW_NIGERIA_LNG_MAX
    )


def _is_in_nigeria(lat: float, lng: float) -> bool:
    return NIGERIA_LAT_MIN <= lat <= NIGERIA_LAT_MAX and NIGERIA_LNG_MIN <= lng <= NIGERIA_LNG_MAX


def _resolve_bias_point(lat: Optional[float], lng: Optional[float]) -> Tuple[float, float]:
    if lat is not None and lng is not None and validate_service_area_point(lat, lng).is_valid:
        return float(lat), float(lng)
    return LAGOS_CENTER_LAT, LAGOS_CENTER_LNG


def _clean_text(val: Any) -> Optional[str]:
    if val is None:
        return None
    text = str(val).strip()
    return text if text else None


def _join_unique_parts(parts: List[Optional[str]]) -> str:
    seen: List[str] = []
    seen_lower: set[str] = set()
    for part in parts:
        cleaned = _clean_text(part)
        if not cleaned:
            continue
        key = cleaned.lower()
        if key in seen_lower:
            continue
        seen_lower.add(key)
        seen.append(cleaned)
    return ", ".join(seen)


# ---------------------------------------------------------------------------
# Address-query understanding & spelling variation engine (provider independent)
# ---------------------------------------------------------------------------
_LEADING_SUBUNIT_RE = re.compile(
    r"^\s*(?:(?:flat|suite|apt|apartment|unit|block|blk)\s+[a-z0-9-]+\s*[,;/-]+\s*)+",
    re.IGNORECASE,
)
_LEADING_OFF_RE = re.compile(r"^\s*off\s+", re.IGNORECASE)
_LEADING_HOUSE_NUMBER_RE = re.compile(
    r"^\s*(?:(?:no|number|plot|house|flat|hse)\.?\s*)?(\d{1,5}[a-zA-Z]?(?:\s*[-/]\s*\d{1,5}[a-zA-Z]?)?)\b[,.]?\s+(\S.*)$",
    re.IGNORECASE,
)
_NUMBERED_ROAD_RE = re.compile(r"\b(\d{1,3})(?:st|nd|rd|th)?\s+road\b", re.IGNORECASE)
_ESTATE_OR_CAMPUS_QUERY_RE = re.compile(
    r"\b(?:gra|g\.r\.a\.?|estate|phase\s+[i123]+|university|college|campus|garden\s+city|festac\s+town)\b",
    re.IGNORECASE,
)
_STREET_SUFFIX_RE = re.compile(
    r"\b(?:road|rd|street|st|str|avenue|ave|way|close|cl|crescent|cres|drive|dr|lane|ln|expressway)\b",
    re.IGNORECASE,
)
_COUNTRY_TAIL_RE = re.compile(r"[,\s]+(?:nigeria|ng)\s*$", re.IGNORECASE)
_STATE_TAIL_RE = re.compile(r"[,\s]+lagos(?:\s+state)?\s*$", re.IGNORECASE)
_ABBREV_SUBS = (
    (re.compile(r"\bV\.?\s*/?\s*I\.?(?=\s|,|$)", re.IGNORECASE), "Victoria Island"),
    (re.compile(r"\bV\.?\s*G\.?\s*C\.?(?=\s|,|$)", re.IGNORECASE), "Victoria Garden City"),
    (re.compile(r"\bG\.?\s*R\.?\s*A\.?(?=\s|,|$)", re.IGNORECASE), "GRA"),
    (re.compile(r"\bPh\.?\s*1\b", re.IGNORECASE), "Phase I"),
    (re.compile(r"\bPh\.?\s*2\b", re.IGNORECASE), "Phase II"),
    (re.compile(r"\bPh\.?\s*3\b", re.IGNORECASE), "Phase III"),
    (re.compile(r"\bPhase\s+1\b", re.IGNORECASE), "Phase I"),
    (re.compile(r"\bPhase\s+2\b", re.IGNORECASE), "Phase II"),
    (re.compile(r"\bPhase\s+3\b", re.IGNORECASE), "Phase III"),
    (re.compile(r"\bRd\.?(?=\s|,|$)", re.IGNORECASE), "Road"),
    (re.compile(r"\bStr?\.?(?=\s|,|$)", re.IGNORECASE), "Street"),
    (re.compile(r"\bAve?\.?(?=\s|,|$)", re.IGNORECASE), "Avenue"),
    (re.compile(r"\bWy\.?(?=\s|,|$)", re.IGNORECASE), "Way"),
    (re.compile(r"\bCres\.?(?=\s|,|$)", re.IGNORECASE), "Crescent"),
    (re.compile(r"\bCl\.?(?=\s|,|$)", re.IGNORECASE), "Close"),
    (re.compile(r"\bDrv?\.?(?=\s|,|$)", re.IGNORECASE), "Drive"),
    (re.compile(r"\bLn\.?(?=\s|,|$)", re.IGNORECASE), "Lane"),
    (re.compile(r"\bExp(?:wy|y)?\.?(?=\s|,|$)", re.IGNORECASE), "Expressway"),
    (re.compile(r"\bEst\.?(?=\s|,|$)", re.IGNORECASE), "Estate"),
    (re.compile(r"\bB[-/]?Stop\b", re.IGNORECASE), "Bus Stop"),
    (re.compile(r"\bJct\.?(?=\s|,|$)", re.IGNORECASE), "Junction"),
    (re.compile(r"\bR/About\b", re.IGNORECASE), "Roundabout"),
)

# Common Lagos residential street, estate, and landmark spelling variations / typos
_SPELLING_SUBS = (
    (re.compile(r"\bAvnue\b|\bAvenu\b|\bAvn\b", re.IGNORECASE), "Avenue"),
    (re.compile(r"\bCresent\b|\bCresnt\b", re.IGNORECASE), "Crescent"),
    (re.compile(r"\bStret\b|\bSteet\b", re.IGNORECASE), "Street"),
    (re.compile(r"\bRaod\b", re.IGNORECASE), "Road"),
    (re.compile(r"\bBourdil+on\b|\bBordil+on\b", re.IGNORECASE), "Bourdillon"),
    (re.compile(r"\bAdmirality\b|\bAdmiraty\b|\bAdmrty\b|\bAdmirlt?y\b", re.IGNORECASE), "Admiralty"),
    (re.compile(r"\bOdekun\b|\bOdekuu\b", re.IGNORECASE), "Odeku"),
    (re.compile(r"\bAkin\s*o?la\s*su[nk]{1,2}a?n?m+i\b", re.IGNORECASE), "Akin Olasunkanmi"),
    (re.compile(r"\bOlasukanmi\b|\bOlasunkami\b|\bOlasukanmmi\b", re.IGNORECASE), "Olasunkanmi"),
    (re.compile(r"\bBode\s+Tomas\b", re.IGNORECASE), "Bode Thomas"),
    (re.compile(r"\bAwolwo\b|\bAwolow\b", re.IGNORECASE), "Awolowo"),
    (re.compile(r"\bMacauley\b|\bMacauly\b|\bMacaully\b", re.IGNORECASE), "Macaulay"),
    (re.compile(r"\bGbagda\b|\bGbagadda\b", re.IGNORECASE), "Gbagada"),
    (re.compile(r"\bSuru[-\s]lere\b|\bSurulre\b", re.IGNORECASE), "Surulere"),
    (re.compile(r"\bOworoshoki\b|\bOworonshokii\b", re.IGNORECASE), "Oworonshoki"),
    (re.compile(r"\bShomolu\b", re.IGNORECASE), "Somolu"),
    (re.compile(r"\bShangotedo\b", re.IGNORECASE), "Sangotedo"),
    (re.compile(r"\bLeki\b|\bLekii\b", re.IGNORECASE), "Lekki"),
    (re.compile(r"\bIkejaa\b", re.IGNORECASE), "Ikeja"),
    (re.compile(r"\bIkoyii\b", re.IGNORECASE), "Ikoyi"),
    (re.compile(r"\bOshodii\b", re.IGNORECASE), "Oshodi"),
    (re.compile(r"\bUnilag\b", re.IGNORECASE), "University of Lagos"),
    (re.compile(r"\bLasu\b", re.IGNORECASE), "Lagos State University"),
)

_GENERIC_ADDRESS_TOKENS = {
    "road", "rd", "street", "st", "str", "avenue", "ave", "way", "close", "cl",
    "crescent", "cres", "drive", "dr", "lane", "ln", "expressway", "estate", "phase",
    "gra", "lagos", "nigeria", "state", "island", "mainland", "town", "city", "off",
    "plot", "no", "number", "house", "flat", "block", "suite", "senator", "chief",
    "dr", "prof", "alhaji", "prince", "sir", "i", "ii", "iii", "1", "2", "3",
    "gate", "main", "first", "second", "third", "entrance", "bus", "stop", "terminal",
    "of", "the", "and", "in", "at", "by", "on", "for", "to",
}


def _expand_lagos_abbreviations(text: str) -> str:
    out = re.sub(r"\s+", " ", (text or "").strip())
    for pattern, repl in _ABBREV_SUBS:
        out = pattern.sub(repl, out)
    return re.sub(r"\s+", " ", out).strip(" ,")


def normalize_spelling_variations(text: str) -> Tuple[str, bool]:
    """
    Normalizes common Lagos street, estate, and road-type spelling variations and typos
    (e.g. Bourdilon -> Bourdillon, Admirality -> Admiralty, Olasukanmi -> Olasunkanmi,
    Avnue -> Avenue, UNILAG -> University of Lagos, VGC -> Victoria Garden City).
    Returns (normalized_text, spelling_typo_corrected) where `spelling_typo_corrected` is True
    when an actual spelling/typo correction or acronym expansion occurred (not mere Phase 1 -> Phase I).
    """
    base = re.sub(r"\s+", " ", (text or "").strip())
    typo_fixed = base
    for pattern, repl in _SPELLING_SUBS:
        typo_fixed = pattern.sub(repl, typo_fixed)
    # Collapse accidental triple+ character typos (e.g. "Ikejaaa" -> "Ikeja")
    typo_fixed = re.sub(r"([a-zA-Z])\1{2,}", r"\1", typo_fixed)
    typo_fixed = re.sub(r"\s+", " ", typo_fixed).strip(" ,")
    typo_changed = typo_fixed.lower() != base.lower()
    expanded = _expand_lagos_abbreviations(typo_fixed)
    return expanded, typo_changed


def _meaningful_tokens(text: str) -> List[str]:
    norm, _ = normalize_spelling_variations(text or "")
    raw_tokens = re.split(r"[^a-z0-9]+", norm.lower())
    return [
        t for t in raw_tokens
        if len(t) >= 2 and t not in _GENERIC_ADDRESS_TOKENS and not t.isdigit()
    ]


def _fuzzy_token_similarity(a: str, b: str) -> float:
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    if len(a) >= 4 and len(b) >= 4 and (a in b or b in a):
        return 0.9
    return SequenceMatcher(None, a, b).ratio()


def _best_token_overlap_score(query_tokens: List[str], cand_tokens: List[str]) -> float:
    if not query_tokens or not cand_tokens:
        return 0.0
    total = 0.0
    for qt in query_tokens:
        best = max(_fuzzy_token_similarity(qt, ct) for ct in cand_tokens)
        total += best
    return total / len(query_tokens)


_PURE_SUBUNIT_SEGMENT_RE = re.compile(
    r"^\s*(?:flat|suite|apt|apartment|unit|block|blk|wing|floor|flr|shop|office)\s+[a-z0-9-]+\s*$",
    re.IGNORECASE,
)
_INCOMPLETE_SUBUNIT_SEGMENT_RE = re.compile(
    r"^\s*(?:flat|suite|apt|apartment|unit|block|blk|wing|floor|flr|shop|office|plot|house|hse|no\.?)\s+[a-z0-9-]+(?:\s+[a-z0-9-]+)?\s*$",
    re.IGNORECASE,
)
_INCOMPLETE_SUBUNIT_HEAD_RE = re.compile(
    r"^\s*(?:flat|suite|apt|apartment|unit|block|blk|wing|floor|flr|shop|office|plot|house|hse|no\.?)\s+[a-z0-9-]+\s*$",
    re.IGNORECASE,
)
INCOMPLETE_SUBUNIT_NOTE = (
    "Please add a street name, estate, or Lagos neighbourhood "
    "(for example: 'Block 4, Jakande Estate, Isolo') or drop a pin on the map."
)
_VENUE_OR_STREET_ANCHOR_RE = re.compile(
    r"\b(?:road|rd|street|st|avenue|ave|way|close|crescent|drive|lane|expressway|"
    r"mall|plaza|market|centre|center|tower|building|hospital|estate|university|airport|square|complex)\b",
    re.IGNORECASE,
)
_LAGOS_LOCALITY_PATTERN = (
    r"magodo(?:\s+phase\s+[i123]+)?|shangisha|victoria\s+garden\s+city|vgc|"
    r"victoria\s+island|lekki(?:\s+phase\s+[i123]+)?|ikoyi|ikeja(?:\s+gra)?|"
    r"alausa|ogba|agidingbi|omole(?:\s+phase\s+[i123]+)?|maryland|ojota|ketu|mile\s*12|"
    r"oshodi|yaba|akoka|bariga|gbagada(?:\s+phase\s+[i123]+)?|oworonshoki|surulere|"
    r"festac(?:\s+town)?|mile\s*2|ajah|chevron|sangotedo|badore|ikate|isolo|okota|"
    r"egbeda|akowonjo|abule\s+egba|iyana\s+ipaja|ikorodu|apapa|badagry|epe|obalende|"
    r"costain|somolu|shomolu|mushin|palmgrove|onipanu|anthony|ojuelegba|tejuosho|"
    r"amuwo\s*odofin|itire|opebi|allen|berger|ojodu|agege|ifako|ikota|osapa|jakande"
)
_KNOWN_LAGOS_LOCALITIES_RE = re.compile(
    rf"(?:^|[\s,])({_LAGOS_LOCALITY_PATTERN})\s*$",
    re.IGNORECASE,
)
_KNOWN_LAGOS_LOCALITY_ANYWHERE_RE = re.compile(
    rf"\b({_LAGOS_LOCALITY_PATTERN})\b",
    re.IGNORECASE,
)

# Approximate geographic anchors (lat, lng, generous radius_km) for Lagos localities used to
# validate explicit locality constraints without rejecting valid adjacent OSM neighbourhood labels
# (e.g., Ikeja City Mall tagged Agidingbi/Ikeja when the passenger searched Alausa).
_LAGOS_LOCALITY_ANCHORS: Dict[str, Tuple[float, float, float]] = {
    "magodo": (6.6200, 3.3750, 4.5),
    "shangisha": (6.6200, 3.3660, 3.5),
    "victoria garden city": (6.4630, 3.5500, 4.0),
    "vgc": (6.4630, 3.5500, 4.0),
    "victoria island": (6.4300, 3.4250, 5.0),
    "lekki": (6.4500, 3.5150, 14.0),
    "ikoyi": (6.4530, 3.4340, 4.5),
    "ikeja": (6.6010, 3.3510, 6.5),
    "alausa": (6.6140, 3.3580, 4.0),
    "ogba": (6.6320, 3.3380, 4.0),
    "agidingbi": (6.6220, 3.3550, 3.5),
    "omole": (6.6350, 3.3620, 3.5),
    "maryland": (6.5740, 3.3670, 3.5),
    "ojota": (6.5870, 3.3790, 3.5),
    "ketu": (6.5970, 3.3860, 4.0),
    "mile 12": (6.6030, 3.3960, 4.0),
    "oshodi": (6.5560, 3.3460, 4.5),
    "yaba": (6.5120, 3.3750, 4.0),
    "akoka": (6.5200, 3.3900, 3.5),
    "bariga": (6.5350, 3.3900, 4.0),
    "gbagada": (6.5550, 3.3880, 4.5),
    "oworonshoki": (6.5520, 3.4020, 4.0),
    "surulere": (6.5000, 3.3520, 5.0),
    "itire": (6.5120, 3.3420, 4.0),
    "festac": (6.4660, 3.2830, 5.0),
    "mile 2": (6.4650, 3.3140, 4.0),
    "amuwo odofin": (6.4650, 3.3050, 5.5),
    "ajah": (6.4680, 3.5750, 7.0),
    "chevron": (6.4480, 3.5300, 4.0),
    "sangotedo": (6.4680, 3.6350, 6.0),
    "badore": (6.5020, 3.6000, 5.0),
    "ikate": (6.4340, 3.4850, 4.0),
    "isolo": (6.5280, 3.3200, 4.5),
    "okota": (6.5050, 3.3200, 4.0),
    "egbeda": (6.5950, 3.2900, 5.0),
    "akowonjo": (6.5880, 3.3050, 4.0),
    "abule egba": (6.6470, 3.3040, 5.0),
    "iyana ipaja": (6.6150, 3.3000, 4.5),
    "ikorodu": (6.6190, 3.5100, 9.0),
    "apapa": (6.4480, 3.3600, 5.0),
    "badagry": (6.4310, 2.8880, 12.0),
    "epe": (6.5840, 3.9830, 12.0),
    "obalende": (6.4480, 3.4130, 3.0),
    "costain": (6.4800, 3.3700, 3.0),
    "somolu": (6.5380, 3.3770, 4.0),
    "shomolu": (6.5380, 3.3770, 4.0),
    "mushin": (6.5300, 3.3500, 4.0),
    "palmgrove": (6.5440, 3.3670, 3.0),
    "onipanu": (6.5330, 3.3660, 3.0),
    "anthony": (6.5570, 3.3690, 3.0),
    "ojuelegba": (6.5090, 3.3670, 3.0),
    "tejuosho": (6.5080, 3.3700, 3.0),
    "opebi": (6.5940, 3.3600, 3.0),
    "allen": (6.6010, 3.3520, 3.0),
    "berger": (6.6470, 3.3740, 4.0),
    "ojodu": (6.6470, 3.3740, 4.0),
    "agege": (6.6200, 3.3200, 4.5),
}


def _canonical_locality_key(text: str) -> str:
    norm = re.sub(r"\bphase\s+[i123]+\b", "", (text or "").lower(), flags=re.IGNORECASE)
    norm = re.sub(r"\b(?:gra|town|lagos|state|nigeria)\b", "", norm, flags=re.IGNORECASE)
    return re.sub(r"\s+", " ", norm).strip(" ,")


def _lookup_locality_anchor(locality: str) -> Optional[Tuple[float, float, float]]:
    key = _canonical_locality_key(locality)
    if key in _LAGOS_LOCALITY_ANCHORS:
        return _LAGOS_LOCALITY_ANCHORS[key]
    for known_key, anchor in _LAGOS_LOCALITY_ANCHORS.items():
        if known_key in key or (len(key) >= 4 and key in known_key):
            return anchor
    return None


def is_pure_subunit_query(raw_query: str) -> bool:
    """
    Returns True when a query consists solely of interior building/unit markers
    (e.g. 'Block C', 'Flat 3', 'Block 4, Flat 3', 'Plot 5, Block C, Lagos')
    with no street, estate, landmark, or Lagos neighbourhood anchor.
    """
    cleaned = re.sub(r"\s+", " ", (raw_query or "").strip())
    if not cleaned:
        return False
    stripped = _strip_geographic_tails(cleaned)
    if not stripped:
        return False
    segments = [seg.strip() for seg in re.split(r"[,;/]+", stripped) if seg.strip()]
    if not segments:
        return False
    if all(_INCOMPLETE_SUBUNIT_HEAD_RE.match(seg) for seg in segments):
        return True
    # Also catch space-separated pure subunit chains like "Block 4 Flat 3"
    rem = stripped
    matched_any = False
    while rem:
        m = re.match(
            r"^(?:flat|suite|apt|apartment|unit|block|blk|wing|floor|flr|shop|office|plot|house|hse|no\.?)\s+[a-z0-9-]+(?:\s*[,;/]\s*|\s+|$)",
            rem,
            re.IGNORECASE,
        )
        if not m:
            return False
        matched_any = True
        rem = rem[m.end():].strip()
    return matched_any


def _is_locality_only_query(parsed_query: "ParsedAddressQuery") -> bool:
    """
    Returns True when the user searched for a neighbourhood / district / estate area
    (e.g. 'Agidingbi, Ikeja, Lagos', 'Chevron', 'Surulere, Lagos') rather than a
    specific street, building, house number, or named commercial venue.
    """
    if parsed_query.housenumber or parsed_query.is_incomplete_subunit:
        return False
    cleaned = parsed_query.cleaned
    if _STREET_SUFFIX_RE.search(cleaned) or _ENTRANCE_NAME_RE.search(cleaned) or _VENUE_OR_STREET_ANCHOR_RE.search(cleaned):
        return False
    stripped = _strip_geographic_tails(parsed_query.core_query or cleaned)
    if not stripped:
        return False
    segments = [seg.strip() for seg in stripped.split(",") if seg.strip()]
    if not segments:
        return False
    return all(_lookup_locality_anchor(seg) is not None for seg in segments)


# Shared composite wall-clock ceiling kept safely beneath frontend's 15s Axios timeout
COMPOSITE_MAX_WALL_CLOCK_SECONDS = 8.5


@dataclass
class ParsedAddressQuery:
    cleaned: str
    housenumber: Optional[str]
    street_part: Optional[str]
    # Ordered fallback variants tried ONLY when the primary query yields zero provider results.
    fallback_variants: List[Tuple[str, bool]] = field(default_factory=list)  # (text, dropped_housenumber)
    spelling_normalized: Optional[str] = None
    spelling_changed: bool = False
    is_off_street: bool = False
    area_fallback_variants: List[str] = field(default_factory=list)
    core_query: Optional[str] = None
    explicit_localities: List[str] = field(default_factory=list)
    is_incomplete_subunit: bool = False


def _strip_geographic_tails(text: str) -> str:
    out = (text or "").strip()
    for _ in range(3):
        before = out
        out = _COUNTRY_TAIL_RE.sub("", out)
        out = _STATE_TAIL_RE.sub("", out)
        out = out.strip(" ,")
        if out == before:
            break
    return out


def parse_address_query(raw_query: str) -> ParsedAddressQuery:
    """
    Splits a free-text Lagos address into house number / street / area parts and builds an
    ordered ladder of spelling-normalized and fallback variants. Handles Nigerian abbreviations
    (Rd, St, Ave, VI, VGC, GRA, Ph 1/2, Plot, No., Flat, Off) and common spelling variations
    while keeping exact user query first.
    """
    cleaned = re.sub(r"\s+", " ", (raw_query or "").strip())
    if is_pure_subunit_query(cleaned):
        return ParsedAddressQuery(
            cleaned=cleaned,
            housenumber=None,
            street_part=None,
            fallback_variants=[],
            spelling_normalized=None,
            spelling_changed=False,
            is_off_street=False,
            area_fallback_variants=[],
            core_query=None,
            explicit_localities=[],
            is_incomplete_subunit=True,
        )
    without_subunit = _LEADING_SUBUNIT_RE.sub("", cleaned).strip(" ,")
    is_off_street = bool(_LEADING_OFF_RE.match(without_subunit or cleaned))
    without_off = _LEADING_OFF_RE.sub("", without_subunit or cleaned).strip(" ,") if is_off_street else (without_subunit or cleaned)

    match = _LEADING_HOUSE_NUMBER_RE.match(without_off or cleaned)
    housenumber = re.sub(r"\s+", "", match.group(1)) if match else None
    raw_street_part = match.group(2).strip(" ,") if match else None
    # Strip interior subunit prefixes appearing AFTER Plot/House number (e.g. "Plot 5, Block C, Chevron Drive, Lekki")
    if raw_street_part:
        cleaned_street_part = _LEADING_SUBUNIT_RE.sub("", raw_street_part).strip(" ,")
        street_part = cleaned_street_part or raw_street_part
    else:
        street_part = None

    core_base = (
        f"{housenumber} {street_part}".strip()
        if (housenumber and street_part and raw_street_part and street_part != raw_street_part)
        else (without_off or cleaned)
    )
    expanded_full, spelling_changed = normalize_spelling_variations(core_base)
    # Also retain plain abbreviation expansion so Phase 1 -> Phase I works even without spelling changes
    abbrev_only = _expand_lagos_abbreviations(core_base)

    expanded_street: Optional[str] = None
    if street_part:
        expanded_street, street_sp_changed = normalize_spelling_variations(street_part)
        spelling_changed = spelling_changed or street_sp_changed

    variants: List[Tuple[str, bool]] = []
    seen = {cleaned.lower()}

    def _add(text: str, dropped: bool) -> None:
        norm = re.sub(r"\s+", " ", (text or "").strip(" ,"))
        if len(norm) < 3 or _PURE_SUBUNIT_SEGMENT_RE.match(norm):
            return
        if norm.lower() not in seen:
            seen.add(norm.lower())
            variants.append((norm, dropped))

    # 1. Spelling-normalized + Nigerian-abbreviations expanded full query (retains house number)
    #    When a clear spelling typo was corrected, do NOT re-inject typo-bearing variants.
    _add(expanded_full, False)
    if not spelling_changed:
        _add(abbrev_only, False)
    _add(_strip_geographic_tails(expanded_full), False)
    if not spelling_changed:
        _add(_strip_geographic_tails(cleaned), False)

    if housenumber and street_part:
        # 2. Street + district without the house number (house numbers are sparse in OSM Lagos)
        _add(_strip_geographic_tails(expanded_street or street_part), True)
        # 3. Street name only (first non-subunit comma-separated segment)
        street_segments = [
            seg.strip()
            for seg in (expanded_street or street_part).split(",")
            if seg.strip() and not _PURE_SUBUNIT_SEGMENT_RE.match(seg.strip())
        ]
        if street_segments:
            _add(_strip_geographic_tails(street_segments[0]), True)
    else:
        stripped = _strip_geographic_tails(expanded_full)
        if "," in stripped:
            parts = [
                p.strip()
                for p in stripped.split(",")
                if p.strip() and not _PURE_SUBUNIT_SEGMENT_RE.match(p.strip())
            ]
            # For multi-part commercial queries like "Shoprite, Ikeja City Mall, Alausa",
            # prefer the venue + area anchor ("Ikeja City Mall, Alausa") ahead of bare store name.
            if len(parts) >= 3:
                _add(", ".join(parts[1:]), False)
            # Handle "Admiralty Way, Lekki Phase 1" -> try "Admiralty Way, Lekki"
            _add(re.sub(r"\bPhase\s+[I123]+\b", "", stripped, flags=re.IGNORECASE), False)
            # Preserve explicit disambiguating locality segments (e.g. never strip "Isolo" from
            # "Jakande Estate, Isolo" into bare "Jakande Estate", which collides with Mile 2 / Lekki).
            has_explicit_tail_locality = len(parts) == 2 and _lookup_locality_anchor(parts[1]) is not None
            if parts and not has_explicit_tail_locality:
                _add(parts[0], False)
        # Handle "Festac Town 23 Road" -> try "23 Road, Festac" and keep "Festac Town" as area fallback
        num_road = _NUMBERED_ROAD_RE.search(stripped)
        if num_road and "festac" in stripped.lower():
            _add(f"{num_road.group(1)} Road, Festac", False)

    # 4. Separate estate/neighbourhood fallback ONLY when the query contains a real sub-area
    #    beyond bare "Lagos" / "Nigeria" (either comma-separated or a known Lagos locality),
    #    or a known numbered-road estate like "Festac Town".
    area_fallbacks: List[str] = []
    explicit_localities: List[str] = []
    area_source = _strip_geographic_tails(expanded_street or expanded_full)
    if "," in area_source:
        tail_parts = [
            p.strip()
            for p in area_source.split(",")[1:]
            if p.strip() and not _PURE_SUBUNIT_SEGMENT_RE.match(p.strip())
        ]
        for tp in tail_parts:
            tp_clean = _strip_geographic_tails(tp)
            if tp_clean and _lookup_locality_anchor(tp_clean) is not None:
                if tp_clean.lower() not in {x.lower() for x in explicit_localities}:
                    explicit_localities.append(tp_clean)
        area_candidate = _strip_geographic_tails(", ".join(tail_parts))
        if len(area_candidate) >= 3 and area_candidate.lower() not in ("lagos", "nigeria", "lagos state"):
            area_fallbacks.append(area_candidate)
            area_no_phase = re.sub(r"\bPhase\s+[I123]+\b", "", area_candidate, flags=re.IGNORECASE).strip(" ,")
            if len(area_no_phase) >= 3 and area_no_phase.lower() != area_candidate.lower():
                area_fallbacks.append(area_no_phase)
    elif "festac" in area_source.lower() and _NUMBERED_ROAD_RE.search(area_source):
        area_fallbacks.append("Festac Town, Lagos")
        explicit_localities.append("Festac")
    else:
        loc_match = _KNOWN_LAGOS_LOCALITIES_RE.search(area_source) or _KNOWN_LAGOS_LOCALITY_ANYWHERE_RE.search(area_source)
        if loc_match:
            loc_name = loc_match.group(1).strip()
            # Only treat as an area fallback when the user also typed something beyond the bare locality
            if len(loc_name) < len(area_source.strip()):
                area_fallbacks.append(f"{loc_name}, Lagos")
                if _lookup_locality_anchor(loc_name) is not None:
                    explicit_localities.append(loc_name)

    return ParsedAddressQuery(
        cleaned=cleaned,
        housenumber=housenumber,
        street_part=expanded_street or street_part,
        fallback_variants=variants[:6],
        spelling_normalized=expanded_full if spelling_changed else None,
        spelling_changed=spelling_changed,
        is_off_street=is_off_street,
        area_fallback_variants=area_fallbacks[:2],
        core_query=expanded_full,
        explicit_localities=explicit_localities,
        is_incomplete_subunit=False,
    )


def _select_fallback_variants(
    parsed_query: ParsedAddressQuery,
    primary_text: str,
    max_variants: int = 2,
) -> List[Tuple[str, bool]]:
    """
    Chooses a bounded set of high-signal fallback variants so degraded or nonexistent
    queries do not accumulate multi-second sequential retries, while ensuring
    house-number-stripped street matches and Nigerian format expansions stay reachable.
    """
    primary_key = (primary_text or "").strip().lower()
    candidates = [
        (text, dropped)
        for text, dropped in parsed_query.fallback_variants
        if text.strip().lower() != primary_key
    ]
    if not candidates or max_variants <= 0:
        return []

    if parsed_query.housenumber:
        dropped_variants = [(t, d) for t, d in candidates if d]
        kept_variants = [(t, d) for t, d in candidates if not d]
        primary_stripped = _strip_geographic_tails(primary_text).strip().lower()
        material_kept = [
            (t, d)
            for t, d in kept_variants
            if _strip_geographic_tails(t).strip().lower() != primary_stripped
        ]
        selected: List[Tuple[str, bool]] = []
        if material_kept and max_variants >= 2:
            selected.append(material_kept[0])
        for item in dropped_variants:
            if len(selected) >= max_variants:
                break
            selected.append(item)
        for item in candidates:
            if len(selected) >= max_variants:
                break
            if item not in selected:
                selected.append(item)
        return selected[:max_variants]

    return candidates[:max_variants]


def _resolve_pelias_base_url(base_url: Optional[str]) -> str:
    """
    Normalizes HeiGIT / OpenRouteService host strings to the live Pelias geocoding base URL.

    HeiGIT serves ORS directions under `https://api.heigit.org/openrouteservice/v2/...`,
    whereas Pelias geocoding lives at `https://api.heigit.org/pelias/v1/{autocomplete,search,reverse}`.
    Custom self-hosted Pelias URLs are preserved verbatim.
    """
    raw = (base_url or settings.OPENROUTESERVICE_BASE_URL or HEIGIT_PELIAS_BASE_URL).strip().rstrip("/")
    lowered = raw.lower()
    if lowered in (
        "https://api.heigit.org",
        "https://api.heigit.org/openrouteservice",
        "https://api.heigit.org/openrouteservice/v2",
        "https://api.heigit.org/openrouteservice/geocode",
        "https://api.openrouteservice.org",
        "https://api.openrouteservice.org/geocode",
    ):
        return HEIGIT_PELIAS_BASE_URL
    return raw


def _is_hard_provider_error(exc: Exception) -> bool:
    """
    Distinguishes hard upstream outages/misconfigurations (connection refused, HTTP 5xx,
    auth 401, endpoint 404) from isolated read timeouts so CompositeGeocodingProvider can
    immediately cool down a broken endpoint instead of stalling every search.
    """
    if isinstance(exc, httpx.ConnectError):
        return True
    if isinstance(exc, httpx.HTTPStatusError):
        code = exc.response.status_code
        return code >= 500 or code in (401, 404)
    return False


def _housenumber_core(value: Optional[str]) -> Optional[str]:
    if not value:
        return None
    m = re.match(r"^\s*(\d{1,5})", value)
    return m.group(1) if m else None


def _result_housenumber(result: SearchResult) -> Optional[str]:
    comp = result.address_components
    if comp and comp.housenumber:
        return re.sub(r"\s+", "", comp.housenumber).lower()
    m = re.match(r"^\s*(\d{1,5}[a-zA-Z]?)\b", result.name or "")
    return m.group(1).lower() if m else None


def _tokens_coherently_match(
    req_tokens: List[str],
    cand_tokens: List[str],
    *,
    min_avg: float = 0.62,
    min_pair_token: float = 0.55,
) -> bool:
    """
    Requires meaningful token coverage so a single shared word (e.g. 'Akinola' in
    'Akinola Street' vs 'Akinola Sukanmi Street') cannot carry an unmatched distinctive token.
    """
    if not req_tokens or not cand_tokens:
        return False
    sims = [max(_fuzzy_token_similarity(qt, ct) for ct in cand_tokens) for qt in req_tokens]
    avg = sum(sims) / len(sims)
    if len(req_tokens) == 1:
        return avg >= min_avg
    if len(req_tokens) == 2:
        return avg >= max(min_avg, 0.65) and min(sims) >= min_pair_token
    matched_count = sum(1 for s in sims if s >= 0.60)
    return avg >= min_avg and matched_count >= max(2, math.ceil(len(req_tokens) * 0.66))


def _candidate_matches_street(result: SearchResult, requested_street: Optional[str]) -> bool:
    if not requested_street:
        return True
    first_seg = requested_street.split(",")[0].strip()
    req_tokens = _meaningful_tokens(first_seg)
    if not req_tokens:
        return True
    comp = result.address_components
    # Prefer the explicit street component whenever present so a matching district/building name
    # (e.g. district='Chevron') cannot mask a conflicting street ('Wood Dove Drive').
    cand_street_text = (comp.street if (comp and comp.street) else None) or result.name or ""
    cand_tokens = _meaningful_tokens(cand_street_text)
    if not cand_tokens:
        return False
    return _tokens_coherently_match(req_tokens, cand_tokens, min_avg=0.72, min_pair_token=0.60)


def _candidate_matches_locality(result: SearchResult, locality: str, cand_full: str) -> bool:
    """
    Verifies a candidate matches an explicitly requested Lagos locality via either
    address text overlap OR geographic proximity to the locality's Lagos anchor.
    """
    loc_tokens = _meaningful_tokens(locality)
    cand_tokens = _meaningful_tokens(cand_full)
    if loc_tokens and cand_tokens and _tokens_coherently_match(loc_tokens, cand_tokens, min_avg=0.78, min_pair_token=0.72):
        return True
    anchor = _lookup_locality_anchor(locality)
    if anchor is not None:
        a_lat, a_lng, radius_km = anchor
        dist_m = _haversine_meters(result.latitude, result.longitude, a_lat, a_lng)
        return dist_m <= radius_km * 1000.0
    # Unknown/unanchored locality: require text match if tokens exist
    return not loc_tokens


def classify_housenumber_match(
    requested: Optional[str],
    results: List[SearchResult],
    requested_street: Optional[str] = None,
) -> Tuple[Optional[bool], Optional[SearchResult]]:
    """
    Returns (matched, best_result).
    matched is None when no house number was requested, True ONLY when a result carries the
    requested number (exact or same core numeric part) AND matches the requested street
    (preventing '7 Emmanuel Street' from falsely matching '7 Toyin Street'), and False when
    the provider only knows the street / area.
    """
    if not requested:
        return None, None
    req = requested.lower()
    req_core = _housenumber_core(req)
    exact: Optional[SearchResult] = None
    near: Optional[SearchResult] = None
    for r in results:
        num = _result_housenumber(r)
        if not num:
            continue
        if requested_street and not _candidate_matches_street(r, requested_street):
            continue
        if num == req:
            exact = exact or r
        elif req_core and _housenumber_core(num) == req_core:
            near = near or r
    best = exact or near
    return (best is not None), best


def _filter_incoherent_results(
    parsed_query: ParsedAddressQuery,
    results: List[SearchResult],
    *,
    is_area_fallback: bool = False,
) -> List[SearchResult]:
    """
    Discards blatantly unrelated external matches such as:
    - Wrong street with same house number ('7 Emmanuel Street' for '7 Toyin Street')
    - Wrong numbered road ('209 Road' for 'Festac Town 23 Road')
    - Random nearby POI with zero overlap for an estate query ('296 Apapa-Oworonshoki Expressway' for 'Gbagada Phase 2')
    """
    if not results or is_area_fallback:
        return results

    target_text = (
        parsed_query.street_part
        or parsed_query.core_query
        or parsed_query.spelling_normalized
        or parsed_query.cleaned
    )
    raw_segments = [
        _strip_geographic_tails(seg)
        for seg in target_text.split(",")
        if seg.strip() and not _PURE_SUBUNIT_SEGMENT_RE.match(seg.strip())
    ]
    req_tokens: List[str] = []
    primary_idx = 0
    for idx, seg in enumerate(raw_segments):
        toks = _meaningful_tokens(seg)
        if toks:
            req_tokens = toks
            primary_idx = idx
            break

    # For non-housenumber multi-part commercial queries ("Shoprite, Ikeja City Mall, Alausa"),
    # allow strong matches against the secondary venue/street anchor ("Ikeja City Mall").
    anchor_tokens: List[str] = []
    if parsed_query.housenumber is None and len(raw_segments) > primary_idx + 1:
        second_seg = raw_segments[primary_idx + 1]
        is_intermediate_venue = (len(raw_segments) > primary_idx + 2) or bool(
            _VENUE_OR_STREET_ANCHOR_RE.search(second_seg)
        )
        if is_intermediate_venue:
            anchor_tokens = _meaningful_tokens(second_seg)

    req_road_match = _NUMBERED_ROAD_RE.search(target_text)
    req_road_num = req_road_match.group(1) if req_road_match else None
    primary_seg = raw_segments[primary_idx] if raw_segments else target_text
    wants_street_identity = bool(
        parsed_query.housenumber is not None or _STREET_SUFFIX_RE.search(primary_seg)
    )

    filtered: List[SearchResult] = []
    for r in results:
        cand_full = " ".join(
            p for p in [
                r.name,
                r.subtitle,
                r.address_components.street if r.address_components else None,
                r.address_components.district if r.address_components else None,
                r.address_components.neighbourhood if r.address_components else None,
                r.address_components.city if r.address_components else None,
                r.address_components.lga if r.address_components else None,
            ]
            if p
        )
        # 1. Reject numbered-road mismatch (e.g. 209 Road or unrelated building when user asked for 23 Road)
        if req_road_num:
            cand_road_match = _NUMBERED_ROAD_RE.search(r.name or "")
            if cand_road_match and cand_road_match.group(1) != req_road_num:
                continue
            if r.category not in ("neighbourhood",) and not re.search(rf"\b{re.escape(req_road_num)}\b", cand_full):
                continue

        # 2. Reject wrong-street candidates when the user explicitly queried a street or numbered address
        #    (e.g., building '5' on 'Wood Dove Drive' inside district 'Chevron' for 'Plot 5, Chevron Drive').
        #    Numbered Festac roads ('23 Road') are validated strictly by step 1 above.
        if wants_street_identity and not req_road_num and (
            (r.address_components and r.address_components.street)
            or r.category in ("street", "address")
            or _result_housenumber(r) is not None
        ):
            if not _candidate_matches_street(r, parsed_query.street_part or primary_seg):
                continue

        # 3. Require meaningful distinctive-token overlap with the primary street/estate/landmark name
        #    (or strong overlap with a commercial venue/street anchor in multi-part queries)
        if req_tokens:
            cand_tokens = _meaningful_tokens(cand_full)
            primary_ok = _tokens_coherently_match(req_tokens, cand_tokens, min_avg=0.62, min_pair_token=0.55)
            anchor_ok = (
                _tokens_coherently_match(anchor_tokens, cand_tokens, min_avg=0.72, min_pair_token=0.65)
                if anchor_tokens
                else False
            )
            if not primary_ok and not anchor_ok:
                continue

        # 4. Enforce explicit Lagos locality constraints (e.g., 'Isolo' in 'Jakande Estate, Isolo'
        #    must reject Mile 2 / Amuwo Odofin and Lekki / Eti-Osa results).
        if parsed_query.explicit_localities:
            if not all(_candidate_matches_locality(r, loc, cand_full) for loc in parsed_query.explicit_localities):
                continue

        # 5. Guard against false Lagos homonym substitution when the query includes an explicit
        #    trailing geographic qualifier outside our Lagos anchor list (e.g. 'Boise, Idaho').
        unrecognized_qualifiers = extract_unrecognized_trailing_qualifiers(parsed_query.cleaned)
        if unrecognized_qualifiers:
            cand_tokens_all = _meaningful_tokens(cand_full)
            qualifier_missing = False
            for qual in unrecognized_qualifiers:
                q_tokens = _meaningful_tokens(qual)
                if q_tokens and not _tokens_coherently_match(
                    q_tokens, cand_tokens_all, min_avg=0.78, min_pair_token=0.72
                ):
                    qualifier_missing = True
                    break
            if qualifier_missing:
                continue

        filtered.append(r)

    return filtered


def _apply_honesty_metadata(
    results: List[SearchResult],
    *,
    parsed_query: ParsedAddressQuery,
    hn_matched: Optional[bool],
    spelling_corrected: bool,
    area_fallback: bool,
    note: Optional[str],
) -> None:
    """
    Ensures uncertain locations are NEVER marked exact (`is_exact=True`).
    Clearly separates entrance, building, street, neighbourhood, and area_centroid precision.
    """
    for r in results:
        if spelling_corrected:
            r.spelling_corrected = True

        if area_fallback:
            if r.precision in ("building", "entrance"):
                r.precision = "neighbourhood"
            r.is_exact = False
            r.confidence = "low"
            r.needs_pin_confirmation = True
            if note:
                r.precision_note = note
            continue

        if parsed_query.is_off_street:
            r.is_exact = False
            r.confidence = "medium"
            r.needs_pin_confirmation = True
            r.precision_note = (
                note
                or f"Matched nearby street ({r.name}) — place the pin at your exact entrance on the map."
            )
            continue

        if parsed_query.housenumber:
            if hn_matched is True and _result_housenumber(r):
                exact_num = _result_housenumber(r) == parsed_query.housenumber.lower()
                r.is_exact = bool(exact_num and not spelling_corrected and r.precision in ("building", "entrance"))
                r.confidence = "high" if exact_num else "medium"
                r.needs_pin_confirmation = not r.is_exact
                if not r.is_exact and note and not r.precision_note:
                    r.precision_note = note
            else:
                # House number did NOT match — NEVER present any result as exact!
                r.is_exact = False
                r.confidence = "medium" if r.precision == "street" else "low"
                r.needs_pin_confirmation = True
                if note:
                    r.precision_note = note
            continue

        # No house number requested
        is_estate_or_campus_query = bool(
            _ESTATE_OR_CAMPUS_QUERY_RE.search(parsed_query.cleaned)
            and not _STREET_SUFFIX_RE.search(parsed_query.cleaned)
            and not _ENTRANCE_NAME_RE.search(parsed_query.cleaned)
        )
        is_locality_only = _is_locality_only_query(parsed_query)
        req_road_match = _NUMBERED_ROAD_RE.search(parsed_query.cleaned)
        unmatched_numbered_road = bool(
            req_road_match
            and not re.search(rf"\b{re.escape(req_road_match.group(1))}\b", r.name or "")
        )

        if is_estate_or_campus_query or is_locality_only or unmatched_numbered_road:
            r.is_exact = False
            r.confidence = "medium" if r.precision in ("neighbourhood", "building", "street") else "low"
            r.needs_pin_confirmation = True
            if not r.precision_note:
                r.precision_note = (
                    PRECISION_NOTES["neighbourhood"]
                    if is_locality_only
                    else "Broad estate, campus, or area match — place the pin at your exact gate or building on the map."
                )
        elif r.precision == "entrance":
            r.is_exact = not spelling_corrected
            r.confidence = "high" if not spelling_corrected else "medium"
            r.needs_pin_confirmation = spelling_corrected
        elif r.precision == "bus_stop":
            r.is_exact = not spelling_corrected
            r.confidence = "high"
            r.needs_pin_confirmation = False
        elif r.precision == "building":
            r.is_exact = not spelling_corrected
            r.confidence = "high" if not spelling_corrected else "medium"
            r.needs_pin_confirmation = spelling_corrected
        elif r.precision == "street":
            r.is_exact = False
            r.confidence = "medium"
            r.needs_pin_confirmation = True
            if not r.precision_note:
                r.precision_note = PRECISION_NOTES["street"]
        elif r.precision == "neighbourhood":
            r.is_exact = False
            r.confidence = "low"
            r.needs_pin_confirmation = True
            if not r.precision_note:
                r.precision_note = PRECISION_NOTES["neighbourhood"]
        else:
            r.is_exact = False
            r.confidence = "low"
            r.needs_pin_confirmation = True
            if not r.precision_note:
                r.precision_note = PRECISION_NOTES["area_centroid"]


def _postprocess_housenumber_results(
    results: List[SearchResult],
    parsed_query: ParsedAddressQuery,
    *,
    spelling_corrected: bool,
    dropped_housenumber: bool,
    area_fallback: bool,
    provider_label: str = "OpenStreetMap",
) -> Tuple[List[SearchResult], Optional[bool], Optional[str]]:
    """
    Shared honest house-number reconciliation across Photon, Pelias, and Nominatim:
    - Never presents a mismatched house number (e.g. 51 for 15, or 7 Emmanuel St for 7 Toyin St) as exact.
    - Prefers matching street features over unrelated POIs/landmarks when the house number is absent.
    - Stamps honest `is_exact`, `confidence`, `needs_pin_confirmation`, and `precision_note`.
    """
    requested = parsed_query.housenumber
    if area_fallback:
        area_note = (
            f"Couldn't find that exact street in map data; showing the {results[0].name} area — "
            "drag the pin on the map to your exact street or gate."
            if results
            else None
        )
        _apply_honesty_metadata(
            results,
            parsed_query=parsed_query,
            hn_matched=False if requested else None,
            spelling_corrected=spelling_corrected,
            area_fallback=True,
            note=area_note,
        )
        return results, (False if requested else None), area_note

    hn_matched, best = classify_housenumber_match(
        requested, results, requested_street=parsed_query.street_part
    )
    note: Optional[str] = None

    if requested and results:
        if hn_matched and best is not None:
            if _result_housenumber(best) != requested.lower():
                note = (
                    f"Closest mapped number is {best.name} (you entered {requested}) — "
                    "confirm the exact spot on the map."
                )
            elif spelling_corrected:
                note = f"Matched spelling variation as {best.name} — confirm the pin on the map."
            results = [best] + [r for r in results if r is not best]
        else:
            # Strip mismatched house numbers (e.g. no. 51 when no. 15 was requested)
            without_wrong_hn = [
                r for r in results if not (r.category == "address" and _result_housenumber(r))
            ]
            if without_wrong_hn:
                results = without_wrong_hn
            # Prefer street-level matches over unrelated building/landmark POIs on that street
            streets = [r for r in results if r.precision == "street"]
            if streets:
                results = streets + [r for r in results if r.precision != "street"]
            target_street = parsed_query.street_part or parsed_query.cleaned
            note = (
                f"No exact building number was found on {provider_label} for '{requested}'; "
                f"showing street or area match for {target_street}. Drag the pin on the map to your exact gate or building."
            )
    elif dropped_housenumber and results and requested:
        note = (
            f"No exact building number was found on {provider_label} for '{requested}'; "
            f"showing street or area match for {parsed_query.street_part or parsed_query.cleaned}."
        )
    elif spelling_corrected and results:
        note = f"Matched spelling variation ({results[0].name}) — confirm the exact pin on the map."

    # If query is a pure estate/GRA/campus or neighbourhood/locality area query (no house number,
    # no street suffix, no entrance), prefer neighbourhood/area results over arbitrary interior buildings.
    if (
        not requested
        and results
        and (
            (
                _ESTATE_OR_CAMPUS_QUERY_RE.search(parsed_query.cleaned)
                and not _STREET_SUFFIX_RE.search(parsed_query.cleaned)
                and not _ENTRANCE_NAME_RE.search(parsed_query.cleaned)
            )
            or _is_locality_only_query(parsed_query)
        )
    ):
        area_hits = [r for r in results if r.precision in ("neighbourhood", "area_centroid", "street")]
        if area_hits:
            results = area_hits + [r for r in results if r not in area_hits]

    _apply_honesty_metadata(
        results,
        parsed_query=parsed_query,
        hn_matched=hn_matched,
        spelling_corrected=spelling_corrected,
        area_fallback=False,
        note=note,
    )
    return results, hn_matched, note


@dataclass
class GeocodingOutcome:
    results: List[SearchResult] = field(default_factory=list)
    provider: str = "photon_osm"
    status: str = "ok"  # ok | unavailable | rate_limited | disabled
    message: Optional[str] = None
    attribution: Optional[str] = None
    # Additive, honest resolution metadata (never implies an exact address when only a street matched)
    resolution_note: Optional[str] = None
    matched_query: Optional[str] = None
    housenumber_requested: Optional[str] = None
    housenumber_matched: Optional[bool] = None
    spelling_corrected: Optional[bool] = None
    # Internal circuit-breaker hint: True for connection refused / 5xx / 401 / 404
    hard_failure: bool = False
    # True when results came ONLY from a coarse estate/locality area fallback
    used_area_fallback: bool = False
    # Authoritative Lagos service-area enforcement flags
    outside_service_area: bool = False
    outside_service_area_message: Optional[str] = None


@dataclass
class ReverseGeocodingOutcome:
    result: Optional[SearchResult] = None
    provider: str = "photon_osm"
    status: str = "ok"
    attribution: Optional[str] = None
    outside_service_area: bool = False
    outside_service_area_message: Optional[str] = None


class _TTLCache:
    """Thread-safe bounded in-memory TTL cache."""

    def __init__(self, max_entries: int = 512):
        self._max_entries = max_entries
        self._lock = threading.Lock()
        self._store: Dict[str, Tuple[float, Any]] = {}

    def get(self, key: str) -> Optional[Any]:
        now = time.monotonic()
        with self._lock:
            entry = self._store.get(key)
            if not entry:
                return None
            expires_at, value = entry
            if now >= expires_at:
                self._store.pop(key, None)
                return None
            return value

    def set(self, key: str, value: Any, ttl_seconds: int) -> None:
        if ttl_seconds <= 0:
            return
        now = time.monotonic()
        with self._lock:
            if len(self._store) >= self._max_entries:
                # Evict expired entries first, then oldest
                expired = [k for k, (exp, _) in self._store.items() if now >= exp]
                for k in expired:
                    self._store.pop(k, None)
                while len(self._store) >= self._max_entries:
                    oldest_key = next(iter(self._store))
                    self._store.pop(oldest_key, None)
            self._store[key] = (now + ttl_seconds, value)

    def clear(self) -> None:
        with self._lock:
            self._store.clear()


class _SlidingWindowLimiter:
    """Thread-safe sliding-window per-minute request limiter."""

    def __init__(self, max_per_minute: int):
        self._max_per_minute = max(1, max_per_minute)
        self._lock = threading.Lock()
        self._timestamps: Deque[float] = deque()

    def allow(self) -> bool:
        now = time.monotonic()
        cutoff = now - 60.0
        with self._lock:
            while self._timestamps and self._timestamps[0] < cutoff:
                self._timestamps.popleft()
            if len(self._timestamps) >= self._max_per_minute:
                return False
            self._timestamps.append(now)
            return True

    def reset(self) -> None:
        with self._lock:
            self._timestamps.clear()


class GeocodingProvider(abc.ABC):
    provider_id: str = "disabled"
    attribution: Optional[str] = None

    @abc.abstractmethod
    def autocomplete(
        self,
        query: str,
        *,
        lat: Optional[float] = None,
        lng: Optional[float] = None,
        limit: int = 8,
    ) -> GeocodingOutcome:
        pass

    def resolve_address(
        self,
        query: str,
        *,
        lat: Optional[float] = None,
        lng: Optional[float] = None,
        limit: int = 8,
    ) -> GeocodingOutcome:
        return self.autocomplete(query, lat=lat, lng=lng, limit=limit)

    @abc.abstractmethod
    def reverse(self, lat: float, lng: float) -> ReverseGeocodingOutcome:
        pass


class DisabledGeocodingProvider(GeocodingProvider):
    provider_id = "disabled"
    attribution = None

    def autocomplete(
        self,
        query: str,
        *,
        lat: Optional[float] = None,
        lng: Optional[float] = None,
        limit: int = 8,
    ) -> GeocodingOutcome:
        return GeocodingOutcome(
            results=[],
            provider=self.provider_id,
            status="disabled",
            message="External address search is disabled in this environment.",
            attribution=None,
        )

    def reverse(self, lat: float, lng: float) -> ReverseGeocodingOutcome:
        return ReverseGeocodingOutcome(
            result=None,
            provider=self.provider_id,
            status="disabled",
            attribution=None,
        )


def _classify_photon_feature(
    props: Dict[str, Any], raw_query: str = ""
) -> Tuple[str, str, str, Optional[str]]:
    """
    Returns (category, primary_name, subtitle, precision) from a Photon GeoJSON feature's properties.
    Strictly distinguishes building-level, street-level, neighbourhood-level, and area-centroid results.
    """
    name = _clean_text(props.get("name"))
    housenumber = _clean_text(props.get("housenumber"))
    street = _clean_text(props.get("street"))
    district = _clean_text(props.get("district"))
    locality = _clean_text(props.get("locality"))
    city = _clean_text(props.get("city"))
    county = _clean_text(props.get("county"))
    state = _clean_text(props.get("state"))
    country = _clean_text(props.get("country"))
    ptype = (_clean_text(props.get("type")) or "").lower()
    osm_key = (_clean_text(props.get("osm_key")) or "").lower()
    osm_value = (_clean_text(props.get("osm_value")) or "").lower()

    # Ignore opaque OSM internal locality placeholders like "res1"
    if locality and re.fullmatch(r"[a-z]{1,4}\d+", locality.lower()):
        locality = None

    area_tail = _join_unique_parts([district or locality, city, county, state])

    # 0. Explicit building / estate / campus entrance or gate
    if (
        osm_key == "entrance"
        or (osm_key == "barrier" and osm_value in _ENTRANCE_OSM_BARRIERS)
        or (name and osm_key != "highway" and _ENTRANCE_NAME_RE.search(name))
    ):
        primary = name or (f"{street} Entrance" if street else "Entrance")
        subtitle = _join_unique_parts(
            [street if street and street.lower() not in primary.lower() else None, district or locality, city, county, state]
        )
        return "entrance", primary, subtitle or area_tail, "entrance"

    # 1. Transit stops & terminals from OSM
    if osm_value in ("bus_station", "ferry_terminal", "station", "train_station") or (
        osm_key == "public_transport" and osm_value == "station"
    ):
        category = "bus_terminal"
        precision = "bus_stop"
        primary = name or street or area_tail or "Bus Terminal"
        subtitle = _join_unique_parts([street if street and street != primary else None, district, city, state])
        return category, primary, subtitle or area_tail, precision

    if osm_value in ("bus_stop", "platform", "stop_position") or (
        osm_key == "public_transport" and osm_value in ("stop_position", "platform")
    ):
        category = "bus_stop"
        precision = "bus_stop"
        primary = name or street or "Bus Stop"
        subtitle = _join_unique_parts([street if street and street != primary else None, district, city, state])
        return category, primary, subtitle or area_tail, precision

    # 2. Street / road
    if ptype == "street" or (osm_key == "highway" and not housenumber):
        category = "street"
        precision = "street"
        primary = name or street or "Unnamed Street"
        subtitle = _join_unique_parts([district or locality, city, county, state])
        return category, primary, subtitle, precision

    # 3. Neighbourhood / suburb / locality / city / county / state
    if ptype in ("district", "locality", "suburb", "neighbourhood", "quarter") and osm_key in (
        "place",
        "boundary",
        "",
    ):
        category = "neighbourhood"
        precision = "neighbourhood"
        primary = name or district or locality or city or "Neighbourhood"
        subtitle = _join_unique_parts(
            [p for p in [city, county, state] if p and p.lower() != primary.lower()]
        )
        return category, primary, subtitle, precision

    if ptype in ("city", "town", "village", "county", "state", "country") or osm_key in (
        "place",
        "boundary",
    ):
        category = "neighbourhood"
        # In OSM Lagos, estates/districts like "Lekki Phase I" are tagged place=town/suburb;
        # broad administrative counties/states/cities are area_centroid.
        precision = (
            "neighbourhood"
            if osm_value in ("suburb", "neighbourhood", "quarter", "hamlet", "isolated_dwelling", "town")
            and ptype not in ("county", "state", "country")
            else "area_centroid"
        )
        primary = name or city or county or state or "Area"
        subtitle = _join_unique_parts(
            [p for p in [county, state, country if not state else None] if p and p.lower() != primary.lower()]
        )
        return category, primary, subtitle, precision

    # 4. House number + street address vs named landmark/place
    query_lower = (raw_query or "").lower().strip()
    query_starts_with_number = bool(re.match(r"^\d+[a-z]?\b", query_lower))

    if housenumber and street:
        formatted_addr = f"{housenumber} {street}"
        # If user searched for a named landmark/mall (e.g. "Ikeja City Mall") rather than house number
        name_matches_query = bool(
            name and query_lower and (name.lower() in query_lower or query_lower in name.lower())
        )
        if name and not query_starts_with_number and (
            name_matches_query or osm_value in LANDMARK_OSM_VALUES
        ):
            category = "landmark" if osm_value in LANDMARK_OSM_VALUES else "place"
            subtitle = _join_unique_parts([formatted_addr, district, city, state])
            return category, name, subtitle, "building"

        # Address-first display (e.g., "12e Admiralty Way")
        category = "address"
        subtitle = _join_unique_parts(
            [
                name if (name and name.lower() != formatted_addr.lower() and osm_key != "building") else None,
                district or locality,
                city or county,
                state,
            ]
        )
        return category, formatted_addr, subtitle, "building"

    # 5. Landmarks (hospitals, universities, malls, stadiums, churches, etc.)
    if osm_value in LANDMARK_OSM_VALUES or osm_key in ("tourism", "historic", "leisure", "aeroway"):
        category = "landmark"
        # Broad campuses, airports, markets, and parks span large areas — do not claim single-building precision
        if osm_value in _LARGE_AREA_OSM_VALUES and not housenumber:
            precision = "neighbourhood"
        else:
            precision = "building"
        primary = name or street or area_tail or "Landmark"
        subtitle = _join_unique_parts([street if street and street != primary else None, district, city, county, state])
        return category, primary, subtitle, precision

    # 6. Residential estates, commercial buildings, offices, shops, amenities
    if osm_key in ("building", "shop", "office", "amenity", "landuse", "healthcare"):
        if osm_key == "landuse" and not housenumber:
            category = "neighbourhood" if osm_value == "residential" else "place"
            precision = "neighbourhood"
        else:
            category = "address" if (osm_key == "building" and street) else "place"
            precision = "building" if ptype == "house" or osm_key in ("building", "amenity", "shop", "office") else "neighbourhood"
        primary = name or street or area_tail or "Place"
        subtitle = _join_unique_parts([street if street and street != primary else None, district, city, county, state])
        return category, primary, subtitle, precision

    # Default fallback
    primary = name or street or area_tail or "Location"
    precision = "street" if street else "area_centroid"
    category = "street" if street and not name else "place"
    return category, primary, area_tail, precision


class PhotonGeocodingProvider(GeocodingProvider):
    """
    Open-source Photon OSM geocoder client with caching, rate limiting, and Lagos bias.
    Uses `settings.PHOTON_BASE_URL` (default: https://photon.komoot.io).
    """

    provider_id = "photon_osm"
    attribution = PHOTON_ATTRIBUTION
    _supports_deadline = True

    def __init__(
        self,
        base_url: Optional[str] = None,
        timeout_seconds: Optional[float] = None,
        cache_ttl_seconds: Optional[int] = None,
        max_per_minute: Optional[int] = None,
    ):
        self.base_url = (base_url or settings.PHOTON_BASE_URL).rstrip("/")
        self.timeout_seconds = timeout_seconds or settings.GEOCODING_TIMEOUT_SECONDS
        self.cache_ttl_seconds = (
            cache_ttl_seconds if cache_ttl_seconds is not None else settings.GEOCODING_CACHE_TTL_SECONDS
        )
        self._cache = _TTLCache(max_entries=512)
        self._limiter = _SlidingWindowLimiter(
            max_per_minute or settings.GEOCODING_MAX_REQUESTS_PER_MINUTE
        )
        self._client_lock = threading.Lock()
        self._http_client: Optional[httpx.Client] = None

    def _get_http_client(self) -> Optional[httpx.Client]:
        if httpx.Client is not _REAL_HTTPX_CLIENT:
            return None
        with self._client_lock:
            if self._http_client is None or self._http_client.is_closed:
                read_timeout = min(float(self.timeout_seconds), 5.0)
                self._http_client = httpx.Client(
                    timeout=httpx.Timeout(read_timeout, connect=3.5),
                    limits=httpx.Limits(max_keepalive_connections=10, max_connections=20),
                )
            return self._http_client

    def clear_cache(self) -> None:
        self._cache.clear()
        self._limiter.reset()

    def _parse_features_with_audit(
        self,
        features: List[Dict[str, Any]],
        raw_query: str = "",
        limit: int = 8,
        *,
        enforce_sw_bounds: bool = True,
    ) -> Tuple[List[SearchResult], int]:
        lagos_results: List[SearchResult] = []
        rejected_outside_count = 0

        for feat in features:
            geom = feat.get("geometry") or {}
            coords = geom.get("coordinates") or []
            if len(coords) < 2:
                continue
            try:
                lng = float(coords[0])
                lat = float(coords[1])
            except (TypeError, ValueError):
                continue

            validation = validate_service_area_point(lat, lng)
            if not validation.is_valid:
                if validation.status == STATUS_OUTSIDE_SERVICE_AREA:
                    rejected_outside_count += 1
                if enforce_sw_bounds:
                    continue

            props = feat.get("properties") or {}
            category, primary, subtitle, precision = _classify_photon_feature(props, raw_query)
            osm_type = _clean_text(props.get("osm_type")) or "X"
            osm_id = props.get("osm_id")
            provider_uid = f"photon:{osm_type}{osm_id}" if osm_id is not None else f"photon:{lat:.5f},{lng:.5f}"

            components = AddressComponents(
                housenumber=_clean_text(props.get("housenumber")),
                street=_clean_text(props.get("street")),
                neighbourhood=_clean_text(props.get("locality")),
                district=_clean_text(props.get("district")),
                city=_clean_text(props.get("city")),
                lga=_clean_text(props.get("county")),
                state=_clean_text(props.get("state")),
                country=_clean_text(props.get("country")) or "Nigeria",
            )

            cat_label = CATEGORY_LABELS.get(category, "Place")
            result = SearchResult(
                id=provider_uid,
                name=primary,
                type=cat_label,
                latitude=lat,
                longitude=lng,
                relevance_score=0.0,
                subtitle=subtitle or _join_unique_parts([components.city, components.state, "Nigeria"]),
                category=category,
                category_label=cat_label,
                precision=precision,
                precision_note=PRECISION_NOTES.get(precision),
                provider=self.provider_id,
                provider_id=provider_uid,
                attribution=self.attribution,
                address_components=components,
                is_transit_stop=False,
                bus_stop_id=None,
                service_area_status=validation.status,
            )
            lagos_results.append(result)

        return self._deduplicate_external(lagos_results)[:limit], rejected_outside_count

    def _parse_features(
        self,
        features: List[Dict[str, Any]],
        raw_query: str = "",
        limit: int = 8,
        *,
        enforce_sw_bounds: bool = True,
    ) -> List[SearchResult]:
        results, _ = self._parse_features_with_audit(
            features,
            raw_query=raw_query,
            limit=limit,
            enforce_sw_bounds=enforce_sw_bounds,
        )
        return results

    @staticmethod
    def _deduplicate_external(items: List[SearchResult]) -> List[SearchResult]:
        return _deduplicate_external_results(items)

    def autocomplete(
        self,
        query: str,
        *,
        lat: Optional[float] = None,
        lng: Optional[float] = None,
        limit: int = 8,
        deadline: Optional[float] = None,
    ) -> GeocodingOutcome:
        cleaned = re.sub(r"\s+", " ", (query or "").strip())
        if len(cleaned) < 3:
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status="ok",
                attribution=self.attribution,
            )

        bias_lat, bias_lng = _resolve_bias_point(lat, lng)
        cache_key = f"ac:{cleaned.lower()}:{bias_lat:.2f},{bias_lng:.2f}:{limit}"
        cached = self._cache.get(cache_key)
        if cached is not None:
            return cached

        parsed_query = parse_address_query(cleaned)
        if parsed_query.is_incomplete_subunit:
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status="ok",
                attribution=self.attribution,
                resolution_note=INCOMPLETE_SUBUNIT_NOTE,
            )
        outside_intent = detect_out_of_lagos_intent(cleaned)
        if outside_intent.is_outside:
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status="ok",
                attribution=self.attribution,
                resolution_note=outside_intent.message,
                outside_service_area=True,
                outside_service_area_message=outside_intent.message,
            )
        matched_query = cleaned
        dropped_housenumber = False
        spelling_corrected = False
        area_fallback = False
        outside_rejected_total = 0

        # 1. Primary query (use spelling-normalized first only when a clear typo was corrected,
        #    while still checking exact query first if no typo was detected)
        local_deadline = time.monotonic() + min(float(self.timeout_seconds), 4.5)
        effective_deadline = min(local_deadline, deadline) if deadline is not None else local_deadline
        if time.monotonic() >= effective_deadline:
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status="unavailable",
                message="Address search timed out before upstream lookup.",
                attribution=self.attribution,
            )
        primary_text = (
            parsed_query.spelling_normalized
            if (parsed_query.spelling_changed and parsed_query.spelling_normalized)
            else cleaned
        )
        fetched = self._fetch_features(
            primary_text, bias_lat, bias_lng, limit, deadline=effective_deadline
        )
        if isinstance(fetched, GeocodingOutcome):
            return fetched  # rate_limited / unavailable (never cached)
        parsed_primary, rej_primary = self._parse_features_with_audit(
            fetched, raw_query=primary_text, limit=limit
        )
        outside_rejected_total += rej_primary
        results = _filter_incoherent_results(parsed_query, parsed_primary)
        if results:
            matched_query = primary_text
            spelling_corrected = parsed_query.spelling_changed and primary_text.lower() != cleaned.lower()

        # If a house number was requested and primary returned only wrong house numbers or nothing,
        # also check whether a street-level match exists via the bounded fallback ladder.
        hn_precheck, _ = classify_housenumber_match(
            parsed_query.housenumber, results, requested_street=parsed_query.street_part
        )
        needs_ladder = (not results) or (
            parsed_query.housenumber is not None
            and hn_precheck is False
            and not any(r.precision == "street" for r in results)
        )

        # 2. Bounded fallback ladder (max 2 fallback calls, respecting wall-clock deadline)
        if needs_ladder:
            for variant_text, dropped in _select_fallback_variants(
                parsed_query, primary_text, max_variants=2
            ):
                if time.monotonic() >= effective_deadline:
                    break
                fetched_variant = self._fetch_features(
                    variant_text, bias_lat, bias_lng, limit, deadline=effective_deadline
                )
                if isinstance(fetched_variant, GeocodingOutcome):
                    if results:
                        break
                    return fetched_variant
                parsed_var, rej_var = self._parse_features_with_audit(
                    fetched_variant, raw_query=variant_text, limit=limit
                )
                outside_rejected_total += rej_var
                variant_results = _filter_incoherent_results(parsed_query, parsed_var)
                if variant_results:
                    if not results:
                        results = variant_results
                        matched_query = variant_text
                        dropped_housenumber = dropped
                        spelling_corrected = parsed_query.spelling_changed
                    else:
                        # Merge street-level hits ahead of unrelated POIs
                        results = _deduplicate_external_results(variant_results + results)[:limit]
                    break

        # 3. Estate / neighbourhood area fallback ONLY if street/address lookup yielded zero results
        #    and the user explicitly included a real Lagos estate/area (never bare "Lagos")
        if not results and parsed_query.area_fallback_variants and time.monotonic() < effective_deadline:
            for area_text in parsed_query.area_fallback_variants[:1]:
                fetched_area = self._fetch_features(
                    area_text, bias_lat, bias_lng, limit, deadline=effective_deadline
                )
                if isinstance(fetched_area, GeocodingOutcome):
                    break
                area_results, rej_area = self._parse_features_with_audit(
                    fetched_area, raw_query=area_text, limit=limit
                )
                outside_rejected_total += rej_area
                if area_results:
                    results = area_results[:3]
                    matched_query = area_text
                    dropped_housenumber = bool(parsed_query.housenumber)
                    area_fallback = True
                    break

        # 4. Honest house-number & precision reconciliation
        results, hn_matched, note = _postprocess_housenumber_results(
            results,
            parsed_query,
            spelling_corrected=spelling_corrected,
            dropped_housenumber=dropped_housenumber,
            area_fallback=area_fallback,
            provider_label="OpenStreetMap",
        )

        only_outside = bool(not results and outside_rejected_total > 0)
        outside_msg = (
            "Matching locations were found outside Lagos State. "
            "Rydr currently supports journeys within Lagos State only."
            if only_outside
            else None
        )
        outcome = GeocodingOutcome(
            results=results[:limit],
            provider=self.provider_id,
            status="ok",
            attribution=self.attribution,
            resolution_note=outside_msg if only_outside else note,
            matched_query=matched_query if matched_query != cleaned else None,
            housenumber_requested=parsed_query.housenumber,
            housenumber_matched=hn_matched,
            spelling_corrected=spelling_corrected if results else None,
            used_area_fallback=area_fallback,
            outside_service_area=only_outside,
            outside_service_area_message=outside_msg,
        )
        self._cache.set(cache_key, outcome, self.cache_ttl_seconds)
        return outcome

    def resolve_address(
        self,
        query: str,
        *,
        lat: Optional[float] = None,
        lng: Optional[float] = None,
        limit: int = 8,
        deadline: Optional[float] = None,
    ) -> GeocodingOutcome:
        return self.autocomplete(query, lat=lat, lng=lng, limit=limit, deadline=deadline)

    def _fetch_features(
        self,
        query_text: str,
        bias_lat: float,
        bias_lng: float,
        limit: int,
        deadline: Optional[float] = None,
    ) -> "List[Dict[str, Any]] | GeocodingOutcome":
        """
        Performs one rate-limited, cached upstream Photon request restricted to the
        Greater Lagos / SW Nigeria bounding box so global OSM hits cannot crowd out Lagos results.
        """
        raw_cache_key = f"raw:{query_text.lower()}:{bias_lat:.2f},{bias_lng:.2f}"
        cached_raw = self._cache.get(raw_cache_key)
        if cached_raw is not None:
            return cached_raw

        if deadline is not None and time.monotonic() >= deadline:
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status="unavailable",
                message="Address search timed out before upstream lookup.",
                attribution=self.attribution,
            )

        if not self._limiter.allow():
            logger.warning("Photon autocomplete rate limit reached; returning local results only.")
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status="rate_limited",
                message="Address autocomplete is busy right now. Showing Rydr transit stops — try again in a moment.",
                attribution=self.attribution,
            )

        lagos_bounds = get_service_area_bounds()
        params = {
            "q": query_text,
            "lat": f"{bias_lat:.5f}",
            "lon": f"{bias_lng:.5f}",
            "bbox": lagos_bounds.as_photon_bbox(),
            "limit": str(min(max(limit * 2, 10), 18)),
            "lang": "en",
        }
        headers = {
            "User-Agent": settings.GEOCODING_USER_AGENT,
            "Accept": "application/json",
        }

        remaining = (deadline - time.monotonic()) if deadline is not None else float(self.timeout_seconds)
        read_timeout = min(float(self.timeout_seconds), 4.0, max(0.8, remaining))
        connect_timeout = min(3.0, read_timeout)

        try:
            shared_client = self._get_http_client()
            resp = None
            for attempt in range(2):
                try:
                    if shared_client is not None:
                        resp = shared_client.get(
                            f"{self.base_url}/api/",
                            params=params,
                            headers=headers,
                            timeout=httpx.Timeout(read_timeout, connect=connect_timeout),
                        )
                    else:
                        with httpx.Client(timeout=httpx.Timeout(read_timeout, connect=connect_timeout)) as client:
                            resp = client.get(f"{self.base_url}/api/", params=params, headers=headers)
                    break
                except httpx.RemoteProtocolError:
                    # Retry once only if a keep-alive pooled connection was closed mid-flight
                    if attempt == 0 and shared_client is not None:
                        continue
                    raise
            assert resp is not None
            if resp.status_code in (403, 429):
                logger.warning("Photon autocomplete throttled (HTTP %s).", resp.status_code)
                return GeocodingOutcome(
                    results=[],
                    provider=self.provider_id,
                    status="rate_limited",
                    message="Address search provider is temporarily throttled. You can still search bus stops or pick a point on the map.",
                    attribution=self.attribution,
                )
            resp.raise_for_status()
            payload = resp.json()
        except Exception as exc:
            logger.warning("Photon autocomplete request failed (%s).", exc.__class__.__name__)
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status="unavailable",
                message="External address search is temporarily unavailable. You can still search Rydr bus stops or drop a pin on the map.",
                attribution=self.attribution,
                hard_failure=_is_hard_provider_error(exc),
            )

        features = (payload.get("features") if isinstance(payload, dict) else None) or []
        self._cache.set(raw_cache_key, features, self.cache_ttl_seconds)
        return features

    def reverse(self, lat: float, lng: float) -> ReverseGeocodingOutcome:
        validation = validate_service_area_point(lat, lng)
        if not validation.is_valid:
            return ReverseGeocodingOutcome(
                result=None,
                provider=self.provider_id,
                status=validation.status,
                attribution=self.attribution,
                outside_service_area=(validation.status == STATUS_OUTSIDE_SERVICE_AREA),
                outside_service_area_message=validation.message,
            )

        cache_key = f"rev:{lat:.4f},{lng:.4f}"
        cached = self._cache.get(cache_key)
        if cached is not None:
            return cached

        if not self._limiter.allow():
            return ReverseGeocodingOutcome(
                result=None,
                provider=self.provider_id,
                status="rate_limited",
                attribution=self.attribution,
            )

        headers = {
            "User-Agent": settings.GEOCODING_USER_AGENT,
            "Accept": "application/json",
        }
        try:
            with httpx.Client(timeout=self.timeout_seconds) as client:
                resp = client.get(
                    f"{self.base_url}/reverse",
                    params={"lat": f"{lat:.6f}", "lon": f"{lng:.6f}", "lang": "en", "limit": "3"},
                    headers=headers,
                )
                if resp.status_code in (403, 429):
                    return ReverseGeocodingOutcome(
                        result=None,
                        provider=self.provider_id,
                        status="rate_limited",
                        attribution=self.attribution,
                    )
                resp.raise_for_status()
                payload = resp.json()
        except Exception as exc:
            logger.warning("Photon reverse geocode failed (%s).", exc.__class__.__name__)
            return ReverseGeocodingOutcome(
                result=None,
                provider=self.provider_id,
                status="unavailable",
                attribution=self.attribution,
            )

        features = payload.get("features") if isinstance(payload, dict) else []
        parsed = self._parse_features(features or [], raw_query="", limit=1, enforce_sw_bounds=False)
        result = parsed[0] if parsed else None
        if result is not None:
            # Preserve the exact user-pinned coordinates while keeping the resolved address details
            result.latitude = lat
            result.longitude = lng
        outcome = ReverseGeocodingOutcome(
            result=result,
            provider=self.provider_id,
            status="ok",
            attribution=self.attribution,
        )
        self._cache.set(cache_key, outcome, self.cache_ttl_seconds)
        return outcome


class OpenRouteServicePeliasProvider(GeocodingProvider):
    """
    Optional Pelias geocoder backed by HeiGIT OpenRouteService (requires OPENROUTESERVICE_API_KEY).
    """

    provider_id = "openrouteservice_pelias"
    attribution = ORS_PELIAS_ATTRIBUTION
    _supports_deadline = True

    def __init__(
        self,
        api_key: Optional[str] = None,
        base_url: Optional[str] = None,
        timeout_seconds: Optional[float] = None,
        cache_ttl_seconds: Optional[int] = None,
        max_per_minute: Optional[int] = None,
    ):
        self.api_key = (api_key or settings.OPENROUTESERVICE_API_KEY or "").strip()
        self.base_url = _resolve_pelias_base_url(base_url)
        self.timeout_seconds = timeout_seconds or settings.GEOCODING_TIMEOUT_SECONDS
        self.cache_ttl_seconds = (
            cache_ttl_seconds if cache_ttl_seconds is not None else settings.GEOCODING_CACHE_TTL_SECONDS
        )
        self._cache = _TTLCache(max_entries=512)
        self._limiter = _SlidingWindowLimiter(
            max_per_minute or settings.GEOCODING_MAX_REQUESTS_PER_MINUTE
        )
        self._client_lock = threading.Lock()
        self._http_client: Optional[httpx.Client] = None

    def _get_http_client(self) -> Optional[httpx.Client]:
        if httpx.Client is not _REAL_HTTPX_CLIENT:
            return None
        with self._client_lock:
            if self._http_client is None or self._http_client.is_closed:
                read_timeout = min(float(self.timeout_seconds), 5.0)
                self._http_client = httpx.Client(
                    timeout=httpx.Timeout(read_timeout, connect=3.5),
                    limits=httpx.Limits(max_keepalive_connections=10, max_connections=20),
                )
            return self._http_client

    def _parse_pelias_features_with_audit(
        self,
        features: List[Dict[str, Any]],
        limit: int = 8,
        *,
        enforce_service_area: bool = True,
    ) -> Tuple[List[SearchResult], int]:
        results: List[SearchResult] = []
        rejected_outside_count = 0
        for feat in features:
            geom = feat.get("geometry") or {}
            coords = geom.get("coordinates") or []
            if len(coords) < 2:
                continue
            try:
                lng, lat = float(coords[0]), float(coords[1])
            except (TypeError, ValueError):
                continue
            validation = validate_service_area_point(lat, lng)
            if not validation.is_valid:
                if validation.status == STATUS_OUTSIDE_SERVICE_AREA:
                    rejected_outside_count += 1
                if enforce_service_area:
                    continue
            props = feat.get("properties") or {}
            layer = (_clean_text(props.get("layer")) or "").lower()
            name = _clean_text(props.get("name")) or _clean_text(props.get("label")) or "Location"
            street = _clean_text(props.get("street"))
            housenumber = _clean_text(props.get("housenumber"))
            neighbourhood = _clean_text(props.get("neighbourhood"))
            locality = _clean_text(props.get("locality"))
            county = _clean_text(props.get("county"))
            region = _clean_text(props.get("region"))

            confidence_raw = props.get("confidence")
            match_type = (_clean_text(props.get("match_type")) or "").lower()
            is_entrance = bool(
                layer != "street" and name and _ENTRANCE_NAME_RE.search(name)
            )
            if is_entrance:
                category, precision = "entrance", "entrance"
            elif layer == "address":
                category, precision = "address", "building"
            elif layer == "street":
                category, precision = "street", "street"
            elif layer in ("neighbourhood", "borough", "localadmin"):
                category, precision = "neighbourhood", "neighbourhood"
            elif layer in ("locality", "county", "region"):
                category, precision = "neighbourhood", "area_centroid"
            else:
                category = "place"
                precision = (
                    "building"
                    if match_type != "fallback" and (confidence_raw is None or float(confidence_raw) >= 0.8)
                    else "neighbourhood"
                )

            cat_label = CATEGORY_LABELS.get(category, "Place")
            subtitle = _join_unique_parts(
                [
                    f"{housenumber} {street}".strip() if (housenumber and street and name != f"{housenumber} {street}") else street if (street and street != name) else None,
                    neighbourhood,
                    locality,
                    county,
                    region,
                ]
            )
            gid = _clean_text(props.get("gid")) or f"ors:{lat:.5f},{lng:.5f}"

            results.append(
                SearchResult(
                    id=f"ors:{gid}",
                    name=name,
                    type=cat_label,
                    latitude=lat,
                    longitude=lng,
                    relevance_score=0.0,
                    subtitle=subtitle or "Lagos, Nigeria",
                    category=category,
                    category_label=cat_label,
                    precision=precision,
                    precision_note=PRECISION_NOTES.get(precision),
                    provider=self.provider_id,
                    provider_id=gid,
                    attribution=self.attribution,
                    address_components=AddressComponents(
                        housenumber=housenumber,
                        street=street,
                        neighbourhood=neighbourhood,
                        city=locality,
                        lga=county,
                        state=region,
                        country=_clean_text(props.get("country")) or "Nigeria",
                    ),
                    is_transit_stop=False,
                    bus_stop_id=None,
                    service_area_status=validation.status,
                )
            )
        return _deduplicate_external_results(results)[:limit], rejected_outside_count

    def _parse_pelias_features(
        self,
        features: List[Dict[str, Any]],
        limit: int = 8,
        *,
        enforce_service_area: bool = True,
    ) -> List[SearchResult]:
        parsed, _ = self._parse_pelias_features_with_audit(
            features, limit=limit, enforce_service_area=enforce_service_area
        )
        return parsed

    def autocomplete(
        self,
        query: str,
        *,
        lat: Optional[float] = None,
        lng: Optional[float] = None,
        limit: int = 8,
        deadline: Optional[float] = None,
    ) -> GeocodingOutcome:
        if not self.api_key:
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status="unavailable",
                message="OPENROUTESERVICE_API_KEY is not configured for Pelias geocoding.",
                attribution=self.attribution,
            )

        cleaned = re.sub(r"\s+", " ", (query or "").strip())
        if len(cleaned) < 3:
            return GeocodingOutcome(results=[], provider=self.provider_id, status="ok", attribution=self.attribution)
        if is_pure_subunit_query(cleaned):
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status="ok",
                attribution=self.attribution,
                resolution_note=INCOMPLETE_SUBUNIT_NOTE,
            )
        outside_intent = detect_out_of_lagos_intent(cleaned)
        if outside_intent.is_outside:
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status="ok",
                attribution=self.attribution,
                resolution_note=outside_intent.message,
                outside_service_area=True,
                outside_service_area_message=outside_intent.message,
            )

        bias_lat, bias_lng = _resolve_bias_point(lat, lng)
        cache_key = f"ors-ac:{cleaned.lower()}:{bias_lat:.2f},{bias_lng:.2f}:{limit}"
        cached = self._cache.get(cache_key)
        if cached is not None:
            return cached

        if deadline is not None and time.monotonic() >= deadline:
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status="unavailable",
                message="Address search timed out before fallback lookup.",
                attribution=self.attribution,
            )

        if not self._limiter.allow():
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status="rate_limited",
                message="Address autocomplete rate limit reached. Try again shortly.",
                attribution=self.attribution,
            )

        remaining = (deadline - time.monotonic()) if deadline is not None else float(self.timeout_seconds)
        read_timeout = min(float(self.timeout_seconds), 4.5, max(0.8, remaining))
        connect_timeout = min(3.0, read_timeout)

        try:
            shared_client = self._get_http_client()
            lagos_bounds = get_service_area_bounds()
            params = {
                "text": cleaned,
                "focus.point.lat": f"{bias_lat:.5f}",
                "focus.point.lon": f"{bias_lng:.5f}",
                "boundary.country": "NGA",
                **lagos_bounds.as_pelias_rect_params(),
                "size": str(limit),
            }
            headers = {
                "Authorization": self.api_key,
                "User-Agent": settings.GEOCODING_USER_AGENT,
                "Accept": "application/json",
            }
            if shared_client is not None:
                resp = shared_client.get(
                    f"{self.base_url}/autocomplete",
                    params=params,
                    headers=headers,
                    timeout=httpx.Timeout(read_timeout, connect=connect_timeout),
                )
            else:
                with httpx.Client(timeout=httpx.Timeout(read_timeout, connect=connect_timeout)) as client:
                    resp = client.get(f"{self.base_url}/autocomplete", params=params, headers=headers)
            if resp.status_code in (403, 429):
                return GeocodingOutcome(
                    results=[],
                    provider=self.provider_id,
                    status="rate_limited",
                    message="Address search provider quota or rate limit reached.",
                    attribution=self.attribution,
                )
            resp.raise_for_status()
            payload = resp.json()
        except Exception as exc:
            logger.warning("ORS Pelias autocomplete failed (%s).", exc.__class__.__name__)
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status="unavailable",
                message="External address search is temporarily unavailable.",
                attribution=self.attribution,
                hard_failure=_is_hard_provider_error(exc),
            )

        parsed_query = parse_address_query(cleaned)
        parsed_raw, outside_rejected = self._parse_pelias_features_with_audit(
            (payload or {}).get("features") or [], limit=limit
        )
        parsed = _filter_incoherent_results(parsed_query, parsed_raw)
        parsed, hn_matched, note = _postprocess_housenumber_results(
            parsed,
            parsed_query,
            spelling_corrected=False,
            dropped_housenumber=False,
            area_fallback=False,
            provider_label="OpenStreetMap",
        )
        only_outside = bool(not parsed and outside_rejected > 0)
        outside_msg = (
            "Matching locations were found outside Lagos State. "
            "Rydr currently supports journeys within Lagos State only."
            if only_outside
            else None
        )
        outcome = GeocodingOutcome(
            results=parsed[:limit],
            provider=self.provider_id,
            status="ok",
            attribution=self.attribution,
            resolution_note=outside_msg if only_outside else note,
            housenumber_requested=parsed_query.housenumber,
            housenumber_matched=hn_matched,
            outside_service_area=only_outside,
            outside_service_area_message=outside_msg,
        )
        self._cache.set(cache_key, outcome, self.cache_ttl_seconds)
        return outcome

    def reverse(self, lat: float, lng: float) -> ReverseGeocodingOutcome:
        validation = validate_service_area_point(lat, lng)
        if not validation.is_valid:
            return ReverseGeocodingOutcome(
                result=None,
                provider=self.provider_id,
                status=validation.status,
                attribution=self.attribution,
                outside_service_area=(validation.status == STATUS_OUTSIDE_SERVICE_AREA),
                outside_service_area_message=validation.message,
            )
        if not self.api_key:
            return ReverseGeocodingOutcome(result=None, provider=self.provider_id, status="unavailable", attribution=self.attribution)
        cache_key = f"ors-rev:{lat:.4f},{lng:.4f}"
        cached = self._cache.get(cache_key)
        if cached is not None:
            return cached
        if not self._limiter.allow():
            return ReverseGeocodingOutcome(result=None, provider=self.provider_id, status="rate_limited", attribution=self.attribution)
        try:
            shared_client = self._get_http_client()
            params = {"point.lat": f"{lat:.6f}", "point.lon": f"{lng:.6f}", "size": "1"}
            headers = {"Authorization": self.api_key, "User-Agent": settings.GEOCODING_USER_AGENT}
            if shared_client is not None:
                resp = shared_client.get(f"{self.base_url}/reverse", params=params, headers=headers)
            else:
                read_timeout = min(float(self.timeout_seconds), 5.0)
                with httpx.Client(timeout=httpx.Timeout(read_timeout, connect=3.5)) as client:
                    resp = client.get(f"{self.base_url}/reverse", params=params, headers=headers)
            resp.raise_for_status()
            payload = resp.json()
        except Exception as exc:
            logger.warning("ORS Pelias reverse geocode failed (%s).", exc.__class__.__name__)
            return ReverseGeocodingOutcome(result=None, provider=self.provider_id, status="unavailable", attribution=self.attribution)

        parsed = self._parse_pelias_features((payload or {}).get("features") or [], limit=1)
        result = parsed[0] if parsed else None
        if result:
            result.latitude = lat
            result.longitude = lng
        outcome = ReverseGeocodingOutcome(result=result, provider=self.provider_id, status="ok", attribution=self.attribution)
        self._cache.set(cache_key, outcome, self.cache_ttl_seconds)
        return outcome

    def resolve_address(
        self,
        query: str,
        *,
        lat: Optional[float] = None,
        lng: Optional[float] = None,
        limit: int = 8,
        deadline: Optional[float] = None,
    ) -> GeocodingOutcome:
        if not self.api_key:
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status="unavailable",
                message="OPENROUTESERVICE_API_KEY is not configured for Pelias geocoding.",
                attribution=self.attribution,
            )

        parsed_query = parse_address_query(query)
        cleaned = parsed_query.cleaned
        if len(cleaned) < 3:
            return GeocodingOutcome(results=[], provider=self.provider_id, status="ok", attribution=self.attribution)
        if parsed_query.is_incomplete_subunit:
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status="ok",
                attribution=self.attribution,
                resolution_note=INCOMPLETE_SUBUNIT_NOTE,
            )
        outside_intent = detect_out_of_lagos_intent(cleaned)
        if outside_intent.is_outside:
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status="ok",
                attribution=self.attribution,
                resolution_note=outside_intent.message,
                outside_service_area=True,
                outside_service_area_message=outside_intent.message,
            )

        bias_lat, bias_lng = _resolve_bias_point(lat, lng)
        cache_key = f"ors-search:{cleaned.lower()}:{bias_lat:.2f},{bias_lng:.2f}:{limit}"
        cached = self._cache.get(cache_key)
        if cached is not None:
            return cached

        # Start with spelling-normalized text (skipping known raw typos) or materially expanded Nigerian format
        if parsed_query.spelling_changed and parsed_query.spelling_normalized:
            primary_text = parsed_query.spelling_normalized
        elif (
            parsed_query.fallback_variants
            and not parsed_query.fallback_variants[0][1]
            and _strip_geographic_tails(parsed_query.fallback_variants[0][0]).lower()
            != _strip_geographic_tails(cleaned).lower()
        ):
            primary_text = parsed_query.fallback_variants[0][0]
        else:
            primary_text = cleaned

        selected_attempts: List[Tuple[str, bool]] = [(primary_text, False)] + _select_fallback_variants(
            parsed_query,
            primary_text,
            max_variants=1 if parsed_query.housenumber else 2,
        )

        results: List[SearchResult] = []
        matched_query: Optional[str] = None
        dropped_hn = False
        area_fallback = False
        outside_rejected_total = 0
        local_deadline = time.monotonic() + min(float(self.timeout_seconds), 4.5)
        effective_deadline = min(local_deadline, deadline) if deadline is not None else local_deadline

        for idx, (attempt_text, was_dropped) in enumerate(selected_attempts):
            if time.monotonic() >= effective_deadline:
                if idx == 0:
                    return GeocodingOutcome(
                        results=[],
                        provider=self.provider_id,
                        status="unavailable",
                        message="Address search timed out before fallback lookup.",
                        attribution=self.attribution,
                    )
                break

            if not self._limiter.allow():
                return GeocodingOutcome(
                    results=[],
                    provider=self.provider_id,
                    status="rate_limited",
                    message="Address search provider rate limit reached. Try again shortly.",
                    attribution=self.attribution,
                )

            remaining = effective_deadline - time.monotonic()
            read_timeout = min(float(self.timeout_seconds), 4.5, max(0.8, remaining))
            connect_timeout = min(3.0, read_timeout)

            try:
                shared_client = self._get_http_client()
                lagos_bounds = get_service_area_bounds()
                params = {
                    "text": attempt_text,
                    "focus.point.lat": f"{bias_lat:.5f}",
                    "focus.point.lon": f"{bias_lng:.5f}",
                    "boundary.country": "NGA",
                    **lagos_bounds.as_pelias_rect_params(),
                    "size": str(limit),
                }
                headers = {
                    "Authorization": self.api_key,
                    "User-Agent": settings.GEOCODING_USER_AGENT,
                    "Accept": "application/json",
                }
                if shared_client is not None:
                    resp = shared_client.get(
                        f"{self.base_url}/search",
                        params=params,
                        headers=headers,
                        timeout=httpx.Timeout(read_timeout, connect=connect_timeout),
                    )
                else:
                    with httpx.Client(timeout=httpx.Timeout(read_timeout, connect=connect_timeout)) as client:
                        resp = client.get(f"{self.base_url}/search", params=params, headers=headers)
                if resp.status_code in (403, 429):
                    return GeocodingOutcome(
                        results=[],
                        provider=self.provider_id,
                        status="rate_limited",
                        message="Address search provider quota or rate limit reached.",
                        attribution=self.attribution,
                    )
                resp.raise_for_status()
                payload = resp.json()
            except Exception as exc:
                logger.warning("ORS Pelias /search failed (%s).", exc.__class__.__name__)
                return GeocodingOutcome(
                    results=[],
                    provider=self.provider_id,
                    status="unavailable",
                    message="External address search is temporarily unavailable.",
                    attribution=self.attribution,
                    hard_failure=_is_hard_provider_error(exc),
                )

            parsed_raw, rej_count = self._parse_pelias_features_with_audit(
                (payload or {}).get("features") or [], limit=limit
            )
            outside_rejected_total += rej_count
            parsed = _filter_incoherent_results(parsed_query, parsed_raw)
            if parsed:
                results = parsed
                matched_query = attempt_text
                dropped_hn = was_dropped
                break

        spelling_corrected = bool(
            results and parsed_query.spelling_changed and (matched_query or "").lower() != cleaned.lower()
        )
        results, hn_matched, note = _postprocess_housenumber_results(
            results,
            parsed_query,
            spelling_corrected=spelling_corrected,
            dropped_housenumber=dropped_hn,
            area_fallback=area_fallback,
            provider_label="OpenStreetMap",
        )

        only_outside = bool(not results and outside_rejected_total > 0)
        outside_msg = (
            "Matching locations were found outside Lagos State. "
            "Rydr currently supports journeys within Lagos State only."
            if only_outside
            else None
        )
        outcome = GeocodingOutcome(
            results=results[:limit],
            provider=self.provider_id,
            status="ok",
            attribution=self.attribution,
            resolution_note=outside_msg if only_outside else note,
            matched_query=matched_query if matched_query and matched_query != cleaned else None,
            housenumber_requested=parsed_query.housenumber,
            housenumber_matched=hn_matched,
            spelling_corrected=spelling_corrected if results else None,
            used_area_fallback=area_fallback,
            outside_service_area=only_outside,
            outside_service_area_message=outside_msg,
        )
        self._cache.set(cache_key, outcome, self.cache_ttl_seconds)
        return outcome


class NominatimGeocodingProvider(GeocodingProvider):
    """
    Respectful, rate-limited OpenStreetMap Nominatim provider used as a resilient
    fallback for full Nigerian street/residential address resolution when Photon
    times out or misses a street/house query. Enforces >=1.05s between HTTP calls
    and caches responses in-memory for GEOCODING_CACHE_TTL_SECONDS.
    """

    provider_id = "nominatim_osm"
    attribution = "OpenStreetMap Nominatim (ODbL)"
    _supports_deadline = True

    def __init__(
        self,
        base_url: Optional[str] = None,
        timeout_seconds: Optional[float] = None,
        cache_ttl_seconds: Optional[int] = None,
        min_interval_seconds: float = 1.05,
    ):
        self.base_url = (base_url or settings.NOMINATIM_BASE_URL or "https://nominatim.openstreetmap.org").rstrip("/")
        self.timeout_seconds = float(timeout_seconds or settings.GEOCODING_TIMEOUT_SECONDS or 7.5)
        self.cache_ttl_seconds = int(cache_ttl_seconds or settings.GEOCODING_CACHE_TTL_SECONDS)
        self.min_interval_seconds = float(min_interval_seconds)
        self._cache = _TTLCache(max_entries=512)
        self._req_lock = threading.Lock()
        self._last_request_ts = 0.0
        self._client_lock = threading.Lock()
        self._http_client: Optional[httpx.Client] = None

    def _get_http_client(self) -> Optional[httpx.Client]:
        if httpx.Client is not _REAL_HTTPX_CLIENT:
            return None
        with self._client_lock:
            if self._http_client is None or self._http_client.is_closed:
                read_timeout = min(float(self.timeout_seconds), 6.0)
                self._http_client = httpx.Client(
                    timeout=httpx.Timeout(read_timeout, connect=3.5),
                    limits=httpx.Limits(max_keepalive_connections=6, max_connections=12),
                )
            return self._http_client

    def clear_cache(self) -> None:
        self._cache.clear()

    def _respect_rate_limit(self, deadline: Optional[float] = None) -> bool:
        if self.min_interval_seconds <= 0:
            return True
        with self._req_lock:
            now = time.monotonic()
            elapsed = now - self._last_request_ts
            if self._last_request_ts > 0 and elapsed < self.min_interval_seconds:
                wait_s = self.min_interval_seconds - elapsed
                if deadline is not None and (now + wait_s) >= deadline:
                    return False
                time.sleep(wait_s)
            self._last_request_ts = time.monotonic()
            return True

    @staticmethod
    def _classify_item(item: Dict[str, Any]) -> Tuple[str, str, str]:
        # Nominatim jsonv2 returns "category" whereas legacy json returns "class"
        osm_class = str(item.get("category") or item.get("class") or "").lower()
        osm_type = str(item.get("type") or "").lower()
        addr = item.get("address") or {}
        name = _clean_text(item.get("name")) or ""
        if (
            osm_class == "entrance"
            or (osm_class == "barrier" and osm_type in _ENTRANCE_OSM_BARRIERS)
            or (name and osm_class != "highway" and _ENTRANCE_NAME_RE.search(name))
        ):
            return "entrance", CATEGORY_LABELS["entrance"], "entrance"
        if addr.get("house_number") or osm_class == "building" or osm_type == "house":
            return "address", "Address", "building"
        if osm_class == "highway":
            return "street", "Street", "street"
        if (
            (osm_class in {"place", "boundary", "administrative", "landuse"})
            and osm_type in {"suburb", "neighbourhood", "quarter", "city_block", "town", "village", "city", "administrative", "residential"}
        ):
            precision = "area_centroid" if osm_type in {"city", "administrative"} else "neighbourhood"
            return "neighbourhood", "Neighbourhood", precision
        if osm_class in {"amenity", "shop", "tourism", "office", "leisure", "healthcare", "aeroway"}:
            precision = "neighbourhood" if osm_type in _LARGE_AREA_OSM_VALUES else "building"
            return "landmark", "Landmark", precision
        if addr.get("road") and not addr.get("house_number"):
            return "street", "Street", "street"
        return "place", "Place", "area_centroid"

    def _parse_nominatim_items_with_audit(
        self,
        items: List[Dict[str, Any]],
        limit: int,
        *,
        enforce_sw_bounds: bool = True,
    ) -> Tuple[List[SearchResult], int]:
        results: List[SearchResult] = []
        seen_ids: set[str] = set()
        rejected_outside_count = 0
        for item in items:
            try:
                lat = float(item["lat"])
                lng = float(item["lon"])
            except (KeyError, TypeError, ValueError):
                continue
            validation = validate_service_area_point(lat, lng)
            if not validation.is_valid:
                if validation.status == STATUS_OUTSIDE_SERVICE_AREA:
                    rejected_outside_count += 1
                if enforce_sw_bounds:
                    continue

            addr = item.get("address") or {}
            housenumber = _clean_text(addr.get("house_number"))
            street = _clean_text(addr.get("road") or addr.get("pedestrian") or addr.get("footway"))
            district = _clean_text(addr.get("neighbourhood") or addr.get("suburb") or addr.get("quarter"))
            city = _clean_text(addr.get("city") or addr.get("town") or addr.get("village"))
            lga = _clean_text(addr.get("county") or addr.get("state_district"))
            state = _clean_text(addr.get("state"))
            country = _clean_text(addr.get("country")) or "Nigeria"
            display_name = _clean_text(item.get("display_name")) or ""
            primary_part = _clean_text(item.get("name"))

            category, category_label, precision = self._classify_item(item)
            if housenumber and street:
                name = f"{housenumber} {street}"
            elif primary_part:
                name = primary_part
            elif street:
                name = street
            else:
                name = display_name.split(",")[0].strip() if display_name else "Location"

            subtitle = _join_unique_parts([
                street if street and street.lower() not in name.lower() else None,
                district,
                lga,
                city if city and (not district or city.lower() != district.lower()) else None,
                state if state and (not city or state.lower() != city.lower()) else None,
            ]) or country

            osm_id = f"{item.get('osm_type', 'n')}:{item.get('osm_id', f'{lat:.5f},{lng:.5f}')}"
            dedup_key = f"{name.lower()}:{lat:.4f},{lng:.4f}"
            if dedup_key in seen_ids:
                continue
            seen_ids.add(dedup_key)

            results.append(
                SearchResult(
                    id=f"nominatim:{osm_id}",
                    name=name,
                    type=category_label,
                    latitude=lat,
                    longitude=lng,
                    subtitle=subtitle,
                    category=category,
                    category_label=category_label,
                    precision=precision,
                    precision_note=PRECISION_NOTES.get(precision),
                    provider=self.provider_id,
                    provider_id=osm_id,
                    attribution=self.attribution,
                    address_components=AddressComponents(
                        housenumber=housenumber,
                        street=street,
                        district=district,
                        city=city,
                        lga=lga,
                        state=state,
                        country=country,
                    ),
                    is_transit_stop=False,
                    bus_stop_id=None,
                    service_area_status=validation.status,
                )
            )
        return _deduplicate_external_results(results)[:limit], rejected_outside_count

    def _parse_nominatim_items(
        self,
        items: List[Dict[str, Any]],
        limit: int,
        *,
        enforce_sw_bounds: bool = True,
    ) -> List[SearchResult]:
        parsed, _ = self._parse_nominatim_items_with_audit(
            items, limit=limit, enforce_sw_bounds=enforce_sw_bounds
        )
        return parsed

    def autocomplete(
        self,
        query: str,
        *,
        lat: Optional[float] = None,
        lng: Optional[float] = None,
        limit: int = 8,
        deadline: Optional[float] = None,
    ) -> GeocodingOutcome:
        return self.resolve_address(query, lat=lat, lng=lng, limit=limit, deadline=deadline)

    def resolve_address(
        self,
        query: str,
        *,
        lat: Optional[float] = None,
        lng: Optional[float] = None,
        limit: int = 8,
        deadline: Optional[float] = None,
    ) -> GeocodingOutcome:
        parsed_query = parse_address_query(query)
        cleaned = parsed_query.cleaned
        if len(cleaned) < 3:
            return GeocodingOutcome(results=[], provider=self.provider_id, status="ok", attribution=self.attribution)
        if parsed_query.is_incomplete_subunit:
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status="ok",
                attribution=self.attribution,
                resolution_note=INCOMPLETE_SUBUNIT_NOTE,
            )
        outside_intent = detect_out_of_lagos_intent(cleaned)
        if outside_intent.is_outside:
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status="ok",
                attribution=self.attribution,
                resolution_note=outside_intent.message,
                outside_service_area=True,
                outside_service_area_message=outside_intent.message,
            )

        bias_lat, bias_lng = _resolve_bias_point(lat, lng)
        cache_key = f"nom:{cleaned.lower()}:{bias_lat:.2f},{bias_lng:.2f}:{limit}"
        cached = self._cache.get(cache_key)
        if cached is not None:
            return cached

        # Never re-send a known raw typo after spelling_normalized; also start with
        # materially expanded Nigerian formats (e.g. stripping Flat/Block and expanding St/VI)
        if parsed_query.spelling_changed and parsed_query.spelling_normalized:
            primary_text = parsed_query.spelling_normalized
        elif (
            parsed_query.fallback_variants
            and not parsed_query.fallback_variants[0][1]
            and _strip_geographic_tails(parsed_query.fallback_variants[0][0]).lower()
            != _strip_geographic_tails(cleaned).lower()
        ):
            primary_text = parsed_query.fallback_variants[0][0]
        else:
            primary_text = cleaned

        selected_attempts: List[Tuple[str, bool]] = [(primary_text, False)] + _select_fallback_variants(
            parsed_query,
            primary_text,
            max_variants=1 if parsed_query.housenumber else 2,
        )

        results: List[SearchResult] = []
        matched_query: Optional[str] = None
        dropped_hn = False
        area_fallback = False
        outside_rejected_total = 0
        local_deadline = time.monotonic() + min(float(self.timeout_seconds), 5.0)
        effective_deadline = min(local_deadline, deadline) if deadline is not None else local_deadline

        def _query_nominatim(text: str) -> "List[Dict[str, Any]] | GeocodingOutcome":
            key = text.lower()
            raw_cache_key = f"nom-raw:{key}:{limit}"
            cached_raw = self._cache.get(raw_cache_key)
            if cached_raw is not None:
                return cached_raw
            if time.monotonic() >= effective_deadline or not self._respect_rate_limit(deadline=effective_deadline):
                return GeocodingOutcome(
                    results=[],
                    provider=self.provider_id,
                    status="unavailable",
                    message="Address search timed out before fallback lookup.",
                    attribution=self.attribution,
                )
            remaining = effective_deadline - time.monotonic()
            read_timeout = min(float(self.timeout_seconds), 4.5, max(0.8, remaining))
            connect_timeout = min(3.0, read_timeout)
            try:
                shared_client = self._get_http_client()
                lagos_bounds = get_service_area_bounds()
                params = {
                    "q": text,
                    "format": "jsonv2",
                    "addressdetails": "1",
                    "countrycodes": "ng",
                    "viewbox": lagos_bounds.as_nominatim_viewbox(),
                    "bounded": "1",
                    "limit": str(max(limit, 6)),
                }
                headers = {
                    "User-Agent": settings.GEOCODING_USER_AGENT,
                    "Accept": "application/json",
                }
                if shared_client is not None:
                    resp = shared_client.get(
                        f"{self.base_url}/search",
                        params=params,
                        headers=headers,
                        timeout=httpx.Timeout(read_timeout, connect=connect_timeout),
                    )
                else:
                    with httpx.Client(timeout=httpx.Timeout(read_timeout, connect=connect_timeout)) as client:
                        resp = client.get(f"{self.base_url}/search", params=params, headers=headers)
                if resp.status_code == 429:
                    return GeocodingOutcome(
                        results=[],
                        provider=self.provider_id,
                        status="rate_limited",
                        message="OpenStreetMap Nominatim rate limit reached. Try again shortly.",
                        attribution=self.attribution,
                    )
                resp.raise_for_status()
                items = resp.json() if isinstance(resp.json(), list) else []
                self._cache.set(raw_cache_key, items, self.cache_ttl_seconds)
                return items
            except Exception as exc:
                logger.warning("Nominatim search failed (%s).", exc.__class__.__name__)
                return GeocodingOutcome(
                    results=[],
                    provider=self.provider_id,
                    status="unavailable",
                    message="External address search is temporarily unavailable.",
                    attribution=self.attribution,
                    hard_failure=_is_hard_provider_error(exc),
                )

        for idx, (attempt_text, was_dropped) in enumerate(selected_attempts):
            if idx > 0 and time.monotonic() >= effective_deadline:
                break
            raw_or_err = _query_nominatim(attempt_text)
            if isinstance(raw_or_err, GeocodingOutcome):
                return raw_or_err
            parsed_raw, rej_count = self._parse_nominatim_items_with_audit(raw_or_err or [], limit=limit)
            outside_rejected_total += rej_count
            parsed = _filter_incoherent_results(parsed_query, parsed_raw)
            if parsed:
                results = parsed
                matched_query = attempt_text
                dropped_hn = was_dropped
                break

        # Estate / neighbourhood fallback when street isn't indexed but estate/area exists
        if not results and parsed_query.area_fallback_variants and time.monotonic() < effective_deadline:
            for area_text in parsed_query.area_fallback_variants[:1]:
                raw_area = _query_nominatim(area_text)
                if isinstance(raw_area, GeocodingOutcome):
                    break
                parsed_area, rej_area = self._parse_nominatim_items_with_audit(raw_area or [], limit=3)
                outside_rejected_total += rej_area
                if parsed_area:
                    results = parsed_area
                    matched_query = area_text
                    dropped_hn = bool(parsed_query.housenumber)
                    area_fallback = True
                    break

        spelling_corrected = bool(
            results and parsed_query.spelling_changed and (matched_query or "").lower() != cleaned.lower()
        )
        results, hn_matched, note = _postprocess_housenumber_results(
            results,
            parsed_query,
            spelling_corrected=spelling_corrected,
            dropped_housenumber=dropped_hn,
            area_fallback=area_fallback,
            provider_label="OpenStreetMap",
        )

        only_outside = bool(not results and outside_rejected_total > 0)
        outside_msg = (
            "Matching locations were found outside Lagos State. "
            "Rydr currently supports journeys within Lagos State only."
            if only_outside
            else None
        )
        outcome = GeocodingOutcome(
            results=results[:limit],
            provider=self.provider_id,
            status="ok",
            attribution=self.attribution,
            resolution_note=outside_msg if only_outside else note,
            matched_query=matched_query if matched_query and matched_query != cleaned else None,
            housenumber_requested=parsed_query.housenumber,
            housenumber_matched=hn_matched,
            spelling_corrected=spelling_corrected if results else None,
            used_area_fallback=area_fallback,
            outside_service_area=only_outside,
            outside_service_area_message=outside_msg,
        )
        self._cache.set(cache_key, outcome, self.cache_ttl_seconds)
        return outcome

    def reverse(self, lat: float, lng: float) -> ReverseGeocodingOutcome:
        validation = validate_service_area_point(lat, lng)
        if not validation.is_valid:
            return ReverseGeocodingOutcome(
                result=None,
                provider=self.provider_id,
                status=validation.status,
                attribution=self.attribution,
                outside_service_area=(validation.status == STATUS_OUTSIDE_SERVICE_AREA),
                outside_service_area_message=validation.message,
            )

        cache_key = f"nom-rev:{lat:.4f},{lng:.4f}"
        cached = self._cache.get(cache_key)
        if cached is not None:
            return cached

        self._respect_rate_limit()
        try:
            with httpx.Client(timeout=self.timeout_seconds) as client:
                resp = client.get(
                    f"{self.base_url}/reverse",
                    params={"lat": f"{lat:.6f}", "lon": f"{lng:.6f}", "format": "jsonv2", "addressdetails": "1"},
                    headers={"User-Agent": settings.GEOCODING_USER_AGENT, "Accept": "application/json"},
                )
                resp.raise_for_status()
                item = resp.json()
        except Exception as exc:
            logger.warning("Nominatim reverse failed (%s).", exc.__class__.__name__)
            return ReverseGeocodingOutcome(result=None, provider=self.provider_id, status="unavailable", attribution=self.attribution)

        parsed = self._parse_nominatim_items(
            [item] if isinstance(item, dict) else [], limit=1, enforce_sw_bounds=False
        )
        result = parsed[0] if parsed else None
        if result:
            result.latitude = lat
            result.longitude = lng
        outcome = ReverseGeocodingOutcome(result=result, provider=self.provider_id, status="ok", attribution=self.attribution)
        self._cache.set(cache_key, outcome, self.cache_ttl_seconds)
        return outcome


class CompositeGeocodingProvider(GeocodingProvider):
    """
    Failover chain that keeps fast Photon autocomplete primary while seamlessly falling
    back to OpenRouteService Pelias and/or cached rate-limited OSM Nominatim when
    upstream providers time out, hit limits, or miss Lagos residential street/house queries.
    Applies a short outage cooldown after unavailable errors so degraded providers
    do not stall subsequent searches.
    """

    def __init__(
        self,
        providers: List[GeocodingProvider],
        outage_cooldown_seconds: float = 15.0,
        hard_outage_cooldown_seconds: float = 30.0,
        max_wall_clock_seconds: float = COMPOSITE_MAX_WALL_CLOCK_SECONDS,
    ):
        self.providers = providers
        self.outage_cooldown_seconds = float(outage_cooldown_seconds)
        self.hard_outage_cooldown_seconds = float(hard_outage_cooldown_seconds)
        self.max_wall_clock_seconds = float(max_wall_clock_seconds)
        self._cooldown_until: Dict[int, float] = {}
        self._consecutive_failures: Dict[int, int] = {}
        primary = providers[0] if providers else DisabledGeocodingProvider()
        self.provider_id = primary.provider_id
        self.attribution = primary.attribution

    @staticmethod
    def _invoke(
        provider_obj: GeocodingProvider,
        method_name: str,
        query: str,
        *,
        lat: Optional[float],
        lng: Optional[float],
        limit: int,
        deadline: float,
    ) -> GeocodingOutcome:
        method = getattr(provider_obj, method_name)
        if getattr(provider_obj, "_supports_deadline", False):
            return method(query, lat=lat, lng=lng, limit=limit, deadline=deadline)
        return method(query, lat=lat, lng=lng, limit=limit)

    def _ordered_indices(self) -> List[int]:
        if not self.providers:
            return []
        now = time.monotonic()
        active = [i for i in range(len(self.providers)) if now >= self._cooldown_until.get(i, 0.0)]
        if active:
            return active
        # If every provider cooled down simultaneously, try the one closest to recovery
        earliest = min(range(len(self.providers)), key=lambda i: self._cooldown_until.get(i, 0.0))
        return [earliest]

    def _record_outcome_health(self, idx: int, outcome: GeocodingOutcome) -> None:
        if outcome.status == "unavailable":
            fails = self._consecutive_failures.get(idx, 0) + 1
            self._consecutive_failures[idx] = fails
            if outcome.hard_failure:
                # Immediately back off on connection refused / 5xx / 401 / 404
                self._cooldown_until[idx] = time.monotonic() + self.hard_outage_cooldown_seconds
            elif fails >= 2:
                # Only cool down soft timeouts after 2 consecutive failures
                self._cooldown_until[idx] = time.monotonic() + self.outage_cooldown_seconds
        elif outcome.status == "rate_limited":
            # Respect upstream 403/429 throttling instead of hammering the provider
            self._cooldown_until[idx] = time.monotonic() + self.outage_cooldown_seconds
        elif outcome.status == "ok":
            self._consecutive_failures.pop(idx, None)
            self._cooldown_until.pop(idx, None)

    def autocomplete(
        self,
        query: str,
        *,
        lat: Optional[float] = None,
        lng: Optional[float] = None,
        limit: int = 8,
    ) -> GeocodingOutcome:
        if not self.providers:
            return DisabledGeocodingProvider().autocomplete(query, lat=lat, lng=lng, limit=limit)

        cleaned = (query or "").strip()
        if len(cleaned) < 3:
            return GeocodingOutcome(results=[], provider=self.provider_id, status="ok", attribution=self.attribution)

        parsed_query = parse_address_query(cleaned)
        if parsed_query.is_incomplete_subunit:
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status="ok",
                attribution=self.attribution,
                resolution_note=INCOMPLETE_SUBUNIT_NOTE,
            )
        outside_intent = detect_out_of_lagos_intent(cleaned)
        if outside_intent.is_outside:
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status="ok",
                attribution=self.attribution,
                resolution_note=outside_intent.message,
                outside_service_area=True,
                outside_service_area_message=outside_intent.message,
            )

        shared_deadline = time.monotonic() + self.max_wall_clock_seconds
        wants_specific_address = bool(parsed_query.housenumber or _STREET_SUFFIX_RE.search(cleaned))

        indices = self._ordered_indices()
        first_idx = indices[0]
        first_outcome = self._invoke(
            self.providers[first_idx],
            "autocomplete",
            query,
            lat=lat,
            lng=lng,
            limit=limit,
            deadline=shared_deadline,
        )
        self._record_outcome_health(first_idx, first_outcome)

        has_specific_hit = any(
            r.precision in ("entrance", "building", "street", "bus_stop")
            for r in first_outcome.results
        )
        is_weak_landmark_fallback = bool(
            first_outcome.used_area_fallback
            or (
                first_outcome.results
                and all(
                    r.confidence == "low" and r.precision in ("neighbourhood", "area_centroid")
                    for r in first_outcome.results
                )
                and ("," in cleaned or len(_meaningful_tokens(cleaned)) >= 2)
            )
        )
        if first_outcome.results and not is_weak_landmark_fallback and (not wants_specific_address or has_specific_hit):
            return first_outcome

        best_coarse = first_outcome if first_outcome.results else None
        healthy_empty: Optional[GeocodingOutcome] = (
            first_outcome if first_outcome.status == "ok" and not first_outcome.results else None
        )
        outside_empty: Optional[GeocodingOutcome] = (
            first_outcome if first_outcome.outside_service_area and not first_outcome.results else None
        )

        for idx in indices[1:]:
            if (shared_deadline - time.monotonic()) < 0.8:
                break
            fb_outcome = self._invoke(
                self.providers[idx],
                "autocomplete",
                query,
                lat=lat,
                lng=lng,
                limit=limit,
                deadline=shared_deadline,
            )
            self._record_outcome_health(idx, fb_outcome)
            if fb_outcome.results:
                fb_has_specific = any(
                    r.precision in ("entrance", "building", "street", "bus_stop")
                    for r in fb_outcome.results
                )
                fb_beats_coarse = (
                    best_coarse is None
                    or fb_has_specific
                    or (best_coarse.used_area_fallback and not fb_outcome.used_area_fallback)
                )
                if fb_beats_coarse:
                    return fb_outcome
            elif fb_outcome.status == "ok":
                if fb_outcome.outside_service_area and outside_empty is None:
                    outside_empty = fb_outcome
                if healthy_empty is None:
                    healthy_empty = fb_outcome

        if best_coarse is not None:
            return best_coarse
        if outside_empty is not None:
            return outside_empty
        if first_outcome.status != "ok" and healthy_empty is not None:
            return healthy_empty
        return first_outcome

    def resolve_address(
        self,
        query: str,
        *,
        lat: Optional[float] = None,
        lng: Optional[float] = None,
        limit: int = 8,
    ) -> GeocodingOutcome:
        if not self.providers:
            return DisabledGeocodingProvider().resolve_address(query, lat=lat, lng=lng, limit=limit)

        shared_deadline = time.monotonic() + self.max_wall_clock_seconds
        best_non_empty: Optional[GeocodingOutcome] = None
        first_outcome: Optional[GeocodingOutcome] = None
        healthy_empty: Optional[GeocodingOutcome] = None
        outside_empty: Optional[GeocodingOutcome] = None
        parsed_query = parse_address_query(query)
        if parsed_query.is_incomplete_subunit:
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status="ok",
                attribution=self.attribution,
                resolution_note=INCOMPLETE_SUBUNIT_NOTE,
            )
        outside_intent = detect_out_of_lagos_intent(parsed_query.cleaned)
        if outside_intent.is_outside:
            return GeocodingOutcome(
                results=[],
                provider=self.provider_id,
                status="ok",
                attribution=self.attribution,
                resolution_note=outside_intent.message,
                outside_service_area=True,
                outside_service_area_message=outside_intent.message,
            )

        for pos, idx in enumerate(self._ordered_indices()):
            if pos > 0 and (shared_deadline - time.monotonic()) < 0.8:
                break
            provider_obj = self.providers[idx]
            # Avoid spending 5-10s querying public Nominatim (same OSM dataset) when Photon
            # already returned a coherent street-level match for a missing OSM house number.
            if (
                best_non_empty is not None
                and best_non_empty.provider == "photon_osm"
                and provider_obj.provider_id == "nominatim_osm"
                and any(r.precision in ("street", "building", "entrance") for r in best_non_empty.results)
            ):
                continue

            outcome = self._invoke(
                provider_obj,
                "resolve_address",
                query,
                lat=lat,
                lng=lng,
                limit=limit,
                deadline=shared_deadline,
            )
            self._record_outcome_health(idx, outcome)
            if first_outcome is None:
                first_outcome = outcome
            if outcome.results:
                is_weak_fallback = bool(
                    outcome.used_area_fallback
                    or (
                        all(
                            r.confidence == "low" and r.precision in ("neighbourhood", "area_centroid")
                            for r in outcome.results
                        )
                        and ("," in query or len(_meaningful_tokens(query)) >= 2)
                    )
                )
                # Return immediately if non-fallback AND (no house number was requested OR exact house number matched)
                if not is_weak_fallback and (not parsed_query.housenumber or outcome.housenumber_matched is True):
                    return outcome
                if best_non_empty is None or (best_non_empty.used_area_fallback and not outcome.used_area_fallback):
                    best_non_empty = outcome
            elif outcome.status == "ok":
                if outcome.outside_service_area and outside_empty is None:
                    outside_empty = outcome
                if healthy_empty is None:
                    healthy_empty = outcome

        if best_non_empty is not None:
            return best_non_empty
        if outside_empty is not None:
            return outside_empty
        if first_outcome is not None and first_outcome.status != "ok" and healthy_empty is not None:
            return healthy_empty
        return first_outcome or GeocodingOutcome(results=[], provider=self.provider_id, status="unavailable")

    def reverse(self, lat: float, lng: float) -> ReverseGeocodingOutcome:
        validation = validate_service_area_point(lat, lng)
        if not validation.is_valid:
            return ReverseGeocodingOutcome(
                result=None,
                provider=self.provider_id,
                status=validation.status,
                attribution=self.attribution,
                outside_service_area=(validation.status == STATUS_OUTSIDE_SERVICE_AREA),
                outside_service_area_message=validation.message,
            )
        first_outcome: Optional[ReverseGeocodingOutcome] = None
        for idx in self._ordered_indices():
            outcome = self.providers[idx].reverse(lat, lng)
            if outcome.status == "unavailable":
                self._cooldown_until[idx] = time.monotonic() + self.outage_cooldown_seconds
            elif outcome.status == "ok":
                self._cooldown_until.pop(idx, None)
            if first_outcome is None:
                first_outcome = outcome
            if outcome.result is not None:
                return outcome
        return first_outcome or ReverseGeocodingOutcome(result=None, provider=self.provider_id, status="unavailable")


_provider_lock = threading.Lock()
_cached_provider_key: Optional[Tuple[str, str, str, str]] = None
_cached_provider: Optional[GeocodingProvider] = None


def get_geocoding_provider() -> GeocodingProvider:
    """
    Returns a process-shared GeocodingProvider singleton so TTL cache & rate limits
    persist cleanly across FastAPI requests, while auto-refreshing if settings change.
    """
    global _cached_provider, _cached_provider_key
    mode = (settings.GEOCODING_PROVIDER or "photon").strip().lower()
    photon_url = (settings.PHOTON_BASE_URL or "https://photon.komoot.io").strip()
    nominatim_url = (getattr(settings, "NOMINATIM_BASE_URL", None) or "https://nominatim.openstreetmap.org").strip()
    ors_key_present = "1" if (settings.OPENROUTESERVICE_API_KEY or "").strip() else "0"
    config_key = (mode, photon_url, nominatim_url, ors_key_present)

    with _provider_lock:
        if _cached_provider is not None and (
            _cached_provider_key == ("__override__", "", "", "") or _cached_provider_key == config_key
        ):
            return _cached_provider

        if mode == "disabled":
            provider: GeocodingProvider = DisabledGeocodingProvider()
        elif mode == "nominatim":
            provider = CompositeGeocodingProvider([
                NominatimGeocodingProvider(base_url=nominatim_url),
                PhotonGeocodingProvider(base_url=photon_url),
            ])
        elif mode == "ors" and ors_key_present == "1":
            provider = CompositeGeocodingProvider([
                OpenRouteServicePeliasProvider(),
                PhotonGeocodingProvider(base_url=photon_url),
                NominatimGeocodingProvider(base_url=nominatim_url),
            ])
        else:
            chain: List[GeocodingProvider] = [PhotonGeocodingProvider(base_url=photon_url)]
            if ors_key_present == "1":
                chain.append(OpenRouteServicePeliasProvider())
            chain.append(NominatimGeocodingProvider(base_url=nominatim_url))
            provider = CompositeGeocodingProvider(chain)

        _cached_provider = provider
        _cached_provider_key = config_key
        return provider


def set_geocoding_provider_for_tests(provider: Optional[GeocodingProvider]) -> None:
    """Test helper to inject a deterministic fake GeocodingProvider without network access."""
    global _cached_provider, _cached_provider_key
    with _provider_lock:
        _cached_provider = provider
        _cached_provider_key = ("__override__", "", "", "") if provider is not None else None
