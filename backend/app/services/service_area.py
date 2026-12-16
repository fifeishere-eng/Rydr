"""
Authoritative Lagos State (Admin-1) service-area validation and locality-intent checks.

This module is the single source of truth for geographic service-area enforcement across
Rydr's backend services (search, geocoding, reverse geocoding, origin resolution,
nearby stops, saved places, and journey routing).

Policy:
- Uses the unmodified official Lagos State Admin-1 administrative boundary
  (geoBoundaries gbOpen NGA-ADM1-27671186 / GRID3 Nigeria State Boundaries, CC BY 4.0,
  WGS84 EPSG:4326 / CRS84) with 0 m buffer.
- Geographic service-area eligibility is strictly separate from transit network coverage.
- Provider bounding boxes are derived from the polygon envelope as relevance hints only;
  authoritative enforcement always runs through `ServiceAreaValidator.validate_point()`.
"""
from __future__ import annotations

from dataclasses import dataclass
import json
import math
from pathlib import Path
import re
import threading
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

try:
    from shapely.geometry import Point as _ShapelyPoint
    from shapely.geometry import shape as _shapely_shape
    from shapely.ops import unary_union as _shapely_unary_union
    from shapely.prepared import prep as _shapely_prep

    _HAS_SHAPELY = True
except ImportError:  # pragma: no cover - local env fallback when Shapely isn't installed
    _ShapelyPoint = None
    _shapely_shape = None
    _shapely_unary_union = None
    _shapely_prep = None
    _HAS_SHAPELY = False


DEFAULT_LAGOS_GEOJSON_PATH = (
    Path(__file__).resolve().parent.parent / "data" / "service_areas" / "lagos_state_adm1.geojson"
)

STATUS_VALID = "valid"
STATUS_OUTSIDE_SERVICE_AREA = "outside_service_area"
STATUS_INVALID_COORDINATES = "invalid_coordinates"

_BOUNDARY_EPSILON_DEG = 1e-10


@dataclass(frozen=True)
class ServiceAreaBounds:
    min_lng: float
    min_lat: float
    max_lng: float
    max_lat: float

    def as_photon_bbox(self) -> str:
        """Photon bbox format: minLon,minLat,maxLon,maxLat."""
        return f"{self.min_lng:.6f},{self.min_lat:.6f},{self.max_lng:.6f},{self.max_lat:.6f}"

    def as_nominatim_viewbox(self) -> str:
        """Nominatim viewbox format: left(minLon),top(maxLat),right(maxLon),bottom(minLat)."""
        return f"{self.min_lng:.6f},{self.max_lat:.6f},{self.max_lng:.6f},{self.min_lat:.6f}"

    def as_pelias_rect_params(self) -> Dict[str, str]:
        """Pelias v1 rectangular boundary filter parameters."""
        return {
            "boundary.rect.min_lat": f"{self.min_lat:.6f}",
            "boundary.rect.max_lat": f"{self.max_lat:.6f}",
            "boundary.rect.min_lon": f"{self.min_lng:.6f}",
            "boundary.rect.max_lon": f"{self.max_lng:.6f}",
        }


@dataclass(frozen=True)
class ServiceAreaMetadata:
    service_area_id: str
    service_area_name: str
    administrative_level: str
    country_iso3: str
    state_iso: str
    buffer_meters: int
    source_provider: str
    source_release: str
    boundary_id: Optional[str]
    boundary_year_represented: Optional[str]
    boundary_source: Optional[str]
    boundary_license: Optional[str]
    download_url: Optional[str]
    source_data_update_date: Optional[str]
    build_date: Optional[str]
    upstream_sha256: Optional[str]
    crs: str
    geometry_preserved_unmodified: bool


@dataclass(frozen=True)
class ServiceAreaValidationResult:
    status: str  # valid | outside_service_area | invalid_coordinates
    is_valid: bool
    in_service_area: bool
    on_boundary: bool
    latitude: Optional[float]
    longitude: Optional[float]
    service_area_id: str
    service_area_name: str
    code: str  # in_service_area | outside_service_area | invalid_coordinates
    message: str
    distance_to_boundary_meters: Optional[float] = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "status": self.status,
            "is_valid": self.is_valid,
            "in_service_area": self.in_service_area,
            "on_boundary": self.on_boundary,
            "latitude": self.latitude,
            "longitude": self.longitude,
            "service_area_id": self.service_area_id,
            "service_area_name": self.service_area_name,
            "code": self.code,
            "message": self.message,
            "distance_to_boundary_meters": self.distance_to_boundary_meters,
        }


@dataclass(frozen=True)
class OutOfServiceAreaIntent:
    is_outside: bool
    matched_locality: Optional[str] = None
    reason: Optional[str] = None
    message: Optional[str] = None


# ---------------------------------------------------------------------------
# Pure-Python GeoJSON Polygon / MultiPolygon geometry helpers (EPSG:4326 lon/lat)
# ---------------------------------------------------------------------------

def _iter_rings(geometries: Sequence[Dict[str, Any]]) -> Iterable[List[List[float]]]:
    for geom in geometries:
        gtype = geom.get("type")
        coords = geom.get("coordinates") or []
        if gtype == "Polygon":
            for ring in coords:
                yield ring
        elif gtype == "MultiPolygon":
            for poly in coords:
                for ring in poly:
                    yield ring


def _compute_bounds_from_geometries(geometries: Sequence[Dict[str, Any]]) -> ServiceAreaBounds:
    xs: List[float] = []
    ys: List[float] = []
    for ring in _iter_rings(geometries):
        for pt in ring:
            if len(pt) >= 2:
                xs.append(float(pt[0]))
                ys.append(float(pt[1]))
    if not xs or not ys:
        raise ValueError("Service-area GeoJSON contains no valid polygon coordinates.")
    return ServiceAreaBounds(
        min_lng=min(xs),
        min_lat=min(ys),
        max_lng=max(xs),
        max_lat=max(ys),
    )


def _point_on_segment(
    px: float,
    py: float,
    x1: float,
    y1: float,
    x2: float,
    y2: float,
    eps: float = _BOUNDARY_EPSILON_DEG,
) -> bool:
    if (
        px < min(x1, x2) - eps
        or px > max(x1, x2) + eps
        or py < min(y1, y2) - eps
        or py > max(y1, y2) + eps
    ):
        return False
    dx = x2 - x1
    dy = y2 - y1
    seg_len = math.hypot(dx, dy)
    if seg_len <= eps:
        return math.hypot(px - x1, py - y1) <= eps
    cross = (px - x1) * dy - (py - y1) * dx
    return abs(cross) / seg_len <= eps


def _ring_contains_or_on(px: float, py: float, ring: Sequence[Sequence[float]]) -> Tuple[bool, bool]:
    inside = False
    n = len(ring)
    if n < 4:
        return False, False
    for i in range(n - 1):
        x1, y1 = float(ring[i][0]), float(ring[i][1])
        x2, y2 = float(ring[i + 1][0]), float(ring[i + 1][1])
        if _point_on_segment(px, py, x1, y1, x2, y2):
            return True, True
        if (y1 > py) != (y2 > py):
            x_intersect = x1 + (py - y1) * (x2 - x1) / (y2 - y1)
            if px < x_intersect:
                inside = not inside
    return inside, False


def _polygon_covers(px: float, py: float, rings: Sequence[Sequence[Sequence[float]]]) -> Tuple[bool, bool]:
    if not rings:
        return False, False
    ext_in, ext_on = _ring_contains_or_on(px, py, rings[0])
    if ext_on:
        return True, True
    if not ext_in:
        return False, False
    for hole in rings[1:]:
        hole_in, hole_on = _ring_contains_or_on(px, py, hole)
        if hole_on:
            return True, True
        if hole_in:
            return False, False
    return True, False


def _geometries_cover_pure_python(
    lng: float, lat: float, geometries: Sequence[Dict[str, Any]]
) -> Tuple[bool, bool]:
    for geom in geometries:
        gtype = geom.get("type")
        coords = geom.get("coordinates") or []
        if gtype == "Polygon":
            covered, on_b = _polygon_covers(lng, lat, coords)
            if covered:
                return True, on_b
        elif gtype == "MultiPolygon":
            for poly in coords:
                covered, on_b = _polygon_covers(lng, lat, poly)
                if covered:
                    return True, on_b
    return False, False


def _approx_distance_to_boundary_meters(
    lat: float, lng: float, geometries: Sequence[Dict[str, Any]]
) -> float:
    cos_lat = max(0.05, math.cos(math.radians(lat)))
    best_m = float("inf")
    for ring in _iter_rings(geometries):
        for i in range(len(ring) - 1):
            x1, y1 = float(ring[i][0]), float(ring[i][1])
            x2, y2 = float(ring[i + 1][0]), float(ring[i + 1][1])
            dx = x2 - x1
            dy = y2 - y1
            denom = dx * dx + dy * dy
            if denom > 0.0:
                t = max(0.0, min(1.0, ((lng - x1) * dx + (lat - y1) * dy) / denom))
            else:
                t = 0.0
            cx = x1 + t * dx
            cy = y1 + t * dy
            dist_m = math.hypot((lng - cx) * 111320.0 * cos_lat, (lat - cy) * 111320.0)
            if dist_m < best_m:
                best_m = dist_m
    return round(best_m, 1) if math.isfinite(best_m) else 0.0


def _parse_numeric_coord(value: Any) -> Optional[float]:
    """Safely converts a coordinate candidate to a finite float, rejecting None, bool, NaN, and Inf."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        num = float(value)
    elif isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        try:
            num = float(text)
        except ValueError:
            return None
    else:
        return None
    if not math.isfinite(num):
        return None
    return num


class ServiceAreaValidator:
    """
    Reusable geographic service-area validator backed by an authoritative WGS84 (EPSG:4326)
    GeoJSON Polygon / MultiPolygon boundary.
    """

    def __init__(
        self,
        geojson_data: Dict[str, Any],
        *,
        use_shapely: bool = True,
    ):
        geometries: List[Dict[str, Any]] = []
        raw_type = geojson_data.get("type")
        if raw_type == "FeatureCollection":
            for feat in geojson_data.get("features") or []:
                geom = (feat or {}).get("geometry")
                if geom and geom.get("type") in ("Polygon", "MultiPolygon"):
                    geometries.append(geom)
        elif raw_type == "Feature":
            geom = geojson_data.get("geometry")
            if geom and geom.get("type") in ("Polygon", "MultiPolygon"):
                geometries.append(geom)
        elif raw_type in ("Polygon", "MultiPolygon"):
            geometries.append(geojson_data)

        if not geometries:
            raise ValueError("Service-area GeoJSON must contain at least one Polygon or MultiPolygon.")

        self._geometries = geometries
        self.bounds = _compute_bounds_from_geometries(geometries)

        meta = geojson_data.get("metadata") or {}
        self.metadata = ServiceAreaMetadata(
            service_area_id=str(meta.get("service_area_id") or "lagos_state_adm1"),
            service_area_name=str(meta.get("service_area_name") or "Lagos State"),
            administrative_level=str(meta.get("administrative_level") or "ADM1"),
            country_iso3=str(meta.get("country_iso3") or "NGA"),
            state_iso=str(meta.get("state_iso") or "NG-LA"),
            buffer_meters=int(meta.get("buffer_meters") or 0),
            source_provider=str(meta.get("source_provider") or "custom"),
            source_release=str(meta.get("source_release") or "custom"),
            boundary_id=meta.get("boundary_id"),
            boundary_year_represented=(
                str(meta.get("boundary_year_represented"))
                if meta.get("boundary_year_represented") is not None
                else None
            ),
            boundary_source=meta.get("boundary_source"),
            boundary_license=meta.get("boundary_license"),
            download_url=meta.get("download_url"),
            source_data_update_date=meta.get("source_data_update_date"),
            build_date=meta.get("build_date"),
            upstream_sha256=meta.get("upstream_sha256"),
            crs=str(meta.get("crs") or "EPSG:4326 (WGS84, GeoJSON RFC 7946 lon/lat)"),
            geometry_preserved_unmodified=bool(meta.get("geometry_preserved_unmodified", True)),
        )

        self._shapely_geom = None
        self._shapely_prepared = None
        if use_shapely and _HAS_SHAPELY:
            shapes = [_shapely_shape(g) for g in geometries]
            self._shapely_geom = shapes[0] if len(shapes) == 1 else _shapely_unary_union(shapes)
            self._shapely_prepared = _shapely_prep(self._shapely_geom)

    @classmethod
    def from_geojson_file(cls, path: Path | str, *, use_shapely: bool = True) -> "ServiceAreaValidator":
        file_path = Path(path)
        raw = json.loads(file_path.read_text(encoding="utf-8"))
        return cls(raw, use_shapely=use_shapely)

    @property
    def engine_name(self) -> str:
        return "shapely" if self._shapely_prepared is not None else "pure_python"

    def validate_point(self, lat: Any, lng: Any) -> ServiceAreaValidationResult:
        """
        Validates a WGS84 (latitude, longitude) coordinate against the approved service-area
        polygon.

        Returns a structured `ServiceAreaValidationResult` distinguishing:
        - `invalid_coordinates` (missing, non-numeric, NaN, Inf, or out of geographic range)
        - `outside_service_area` (valid Earth coordinates outside the Lagos State polygon)
        - `valid` (inside or directly on the Lagos State Admin-1 boundary)
        """
        parsed_lat = _parse_numeric_coord(lat)
        parsed_lng = _parse_numeric_coord(lng)

        if parsed_lat is None or parsed_lng is None:
            return ServiceAreaValidationResult(
                status=STATUS_INVALID_COORDINATES,
                is_valid=False,
                in_service_area=False,
                on_boundary=False,
                latitude=parsed_lat,
                longitude=parsed_lng,
                service_area_id=self.metadata.service_area_id,
                service_area_name=self.metadata.service_area_name,
                code=STATUS_INVALID_COORDINATES,
                message="Invalid coordinates: latitude and longitude must be finite numbers.",
                distance_to_boundary_meters=None,
            )

        if not (-90.0 <= parsed_lat <= 90.0) or not (-180.0 <= parsed_lng <= 180.0):
            return ServiceAreaValidationResult(
                status=STATUS_INVALID_COORDINATES,
                is_valid=False,
                in_service_area=False,
                on_boundary=False,
                latitude=parsed_lat,
                longitude=parsed_lng,
                service_area_id=self.metadata.service_area_id,
                service_area_name=self.metadata.service_area_name,
                code=STATUS_INVALID_COORDINATES,
                message=(
                    "Invalid coordinates: latitude must be between -90 and 90, "
                    "and longitude must be between -180 and 180."
                ),
                distance_to_boundary_meters=None,
            )

        # Fast envelope rejection before polygon traversal
        b = self.bounds
        if (
            parsed_lng < b.min_lng - _BOUNDARY_EPSILON_DEG
            or parsed_lng > b.max_lng + _BOUNDARY_EPSILON_DEG
            or parsed_lat < b.min_lat - _BOUNDARY_EPSILON_DEG
            or parsed_lat > b.max_lat + _BOUNDARY_EPSILON_DEG
        ):
            dist_m = _approx_distance_to_boundary_meters(parsed_lat, parsed_lng, self._geometries)
            return ServiceAreaValidationResult(
                status=STATUS_OUTSIDE_SERVICE_AREA,
                is_valid=False,
                in_service_area=False,
                on_boundary=False,
                latitude=parsed_lat,
                longitude=parsed_lng,
                service_area_id=self.metadata.service_area_id,
                service_area_name=self.metadata.service_area_name,
                code=STATUS_OUTSIDE_SERVICE_AREA,
                message=(
                    f"This location is outside {self.metadata.service_area_name}. "
                    f"Rydr currently supports journeys within {self.metadata.service_area_name} only."
                ),
                distance_to_boundary_meters=dist_m,
            )

        # Authoritative WGS84 point-in-polygon check (GeoJSON lon/lat = x/y axis order)
        if self._shapely_prepared is not None and self._shapely_geom is not None:
            pt = _ShapelyPoint(parsed_lng, parsed_lat)
            covered = bool(self._shapely_prepared.covers(pt))
            on_boundary = False
            if covered:
                on_boundary = bool(self._shapely_geom.boundary.distance(pt) <= _BOUNDARY_EPSILON_DEG)
            else:
                # Guard floating-point edge precision directly on a boundary segment
                if self._shapely_geom.boundary.distance(pt) <= _BOUNDARY_EPSILON_DEG:
                    covered = True
                    on_boundary = True
        else:
            covered, on_boundary = _geometries_cover_pure_python(
                parsed_lng, parsed_lat, self._geometries
            )

        if covered:
            return ServiceAreaValidationResult(
                status=STATUS_VALID,
                is_valid=True,
                in_service_area=True,
                on_boundary=on_boundary,
                latitude=parsed_lat,
                longitude=parsed_lng,
                service_area_id=self.metadata.service_area_id,
                service_area_name=self.metadata.service_area_name,
                code="in_service_area",
                message=f"Location is within {self.metadata.service_area_name}.",
                distance_to_boundary_meters=0.0,
            )

        dist_m = _approx_distance_to_boundary_meters(parsed_lat, parsed_lng, self._geometries)
        return ServiceAreaValidationResult(
            status=STATUS_OUTSIDE_SERVICE_AREA,
            is_valid=False,
            in_service_area=False,
            on_boundary=False,
            latitude=parsed_lat,
            longitude=parsed_lng,
            service_area_id=self.metadata.service_area_id,
            service_area_name=self.metadata.service_area_name,
            code=STATUS_OUTSIDE_SERVICE_AREA,
            message=(
                f"This location is outside {self.metadata.service_area_name}. "
                f"Rydr currently supports journeys within {self.metadata.service_area_name} only."
            ),
            distance_to_boundary_meters=dist_m,
        )


# ---------------------------------------------------------------------------
# Process-shared Lagos State Admin-1 validator singleton
# ---------------------------------------------------------------------------

_validator_lock = threading.Lock()
_cached_validator: Optional[ServiceAreaValidator] = None


def get_service_area_validator() -> ServiceAreaValidator:
    global _cached_validator
    if _cached_validator is not None:
        return _cached_validator
    with _validator_lock:
        if _cached_validator is None:
            _cached_validator = ServiceAreaValidator.from_geojson_file(DEFAULT_LAGOS_GEOJSON_PATH)
        return _cached_validator


def set_service_area_validator_for_tests(validator: Optional[ServiceAreaValidator]) -> None:
    """Test helper allowing controlled polygon fixtures without touching production data."""
    global _cached_validator
    with _validator_lock:
        _cached_validator = validator


def validate_service_area_point(lat: Any, lng: Any) -> ServiceAreaValidationResult:
    return get_service_area_validator().validate_point(lat, lng)


def get_service_area_bounds() -> ServiceAreaBounds:
    return get_service_area_validator().bounds


# ---------------------------------------------------------------------------
# Explicit out-of-Lagos locality-intent classification (homonym-safe)
# ---------------------------------------------------------------------------

# Major Lagos expressways whose names include neighbouring cities (never out-of-Lagos intent)
_LAGOS_EXPRESSWAY_COMPOUND_RE = re.compile(
    r"\b(?:lagos[\s-]+ibadan\s+express(?:way)?|lagos[\s-]+abeokuta\s+express(?:way)?|"
    r"benin[\s-]+ore[\s-]+lagos\s+express(?:way)?|osapa\s+london)\b",
    re.IGNORECASE,
)

# Nouns that indicate a preceding place name is acting as a Lagos street, estate, or venue name
# (e.g. "Abuja Street", "Seattle Residences", "Kano Close", "Ibadan Road", "Ogun Lane")
_STREET_OR_VENUE_MODIFIER_RE = re.compile(
    r"\b(?:street|st|str|road|rd|avenue|ave|close|cl|crescent|cres|drive|dr|way|lane|ln|"
    r"expressway|expwy|boulevard|blvd|residences?|apartments?|apts?|court|plaza|mall|"
    r"hotel|hotels|suites?|towers?|tower|house|building|complex|centre|center|lounge|"
    r"kitchen|restaurant|cafe|bar|bistro|market|park|gardens?|school|academy|college|"
    r"hospital|clinic|church|mosque|bank|junction|roundabout|bridge|gate|bus\s+stop|"
    r"terminal|estate|quarters|annex|villa|villas|terrace|place|square|arcade|gallery|"
    r"pharmacy|supermarket|mart|store|shop)\b",
    re.IGNORECASE,
)

# Authoritative Lagos anchor localities (LGAs, districts, estates, major hubs)
_LAGOS_ANCHOR_RE = re.compile(
    r"\b(?:"
    r"lagos(?:\s+state|\s+island|\s+mainland)?|"
    r"ikeja(?:\s+gra)?|victoria\s+island|v\.?\s*/?\s*i\.?(?=\s|,|$)|"
    r"victoria\s+garden\s+city|v\.?\s*g\.?\s*c\.?(?=\s|,|$)|"
    r"ikoyi|banana\s+island|parkview(?:\s+estate)?|dolphin\s+estate|"
    r"lekki(?:\s+phase\s+[i123]+)?|chevron|ikate|oniru|osapa(?:\s+london)?|ikota|"
    r"ajah|sangotedo|badore|abraham\s+adesanya|abijo|awoyaya|lakowe|ibeju[\s-]+lekki|"
    r"magodo(?:\s+phase\s+[i123]+)?|shangisha|alausa|agidingbi|omole(?:\s+phase\s+[i123]+)?|"
    r"ogba|ojodu|berger|allen(?:\s+avenue)?|opebi|maryland|anthony(?:\s+village)?|"
    r"ojota|ketu|mile\s*12|owode\s+onirin|majidun|ikorodu|agric|igbogbo|"
    r"gbagada(?:\s+phase\s+[i123]+)?|oworonshoki|bariga|akoka|unilag|university\s+of\s+lagos|"
    r"yaba|sabo|alagomeji|ebute\s+metta|oyingbo|iddo|iwaya|makoko|jibowu|fadeyi|"
    r"onipanu|palmgrove|somolu|shomolu|pedro|mushin|idi[\s-]+oro|ilupeju|"
    r"oshodi|bolade|maf[ou]luku|shogunle|ikeja\s+along|cement|dopemu|agege|"
    r"abule\s+egba|iyana\s+ipaja|egbeda|akowonjo|ipaja|ayobo|alimosho|ikotun|igando|idimu|ejigbo|"
    r"isolo|okota|jakande(?:\s+estate)?|ajao\s+estate|oke[\s-]+afa|"
    r"surulere|ojuelegba|tejuosho|itire|lawanson|bode\s+thomas|adeniran\s+ogunsanya|national\s+stadium|"
    r"costain|iganmu|orile|ijora|apapa|tin\s+can|kirikiri|ajegunle|olodi|"
    r"festac(?:\s+town)?|mile\s*2|amuwo[\s-]+odofin|satellite\s+town|maza[\s-]+maza|alaba|ojo|lasu|"
    r"badagry|epe|obalende|cms|marina|eko\s+atlantic|tarkwa\s+bay|ifako[\s-]+ijaiye|iju[\s-]+ishaga"
    r")\b",
    re.IGNORECASE,
)

# Non-Lagos Nigerian states (35 states + FCT) — matched as standalone locality qualifiers
_NON_LAGOS_NIGERIAN_STATES: Tuple[str, ...] = (
    "abia", "adamawa", "akwa ibom", "anambra", "bauchi", "bayelsa", "benue", "borno",
    "cross river", "delta", "ebonyi", "edo", "ekiti", "enugu", "gombe", "imo",
    "jigawa", "kaduna", "kano", "katsina", "kebbi", "kogi", "kwara", "nasarawa",
    "niger state", "ogun", "ondo", "osun", "oyo", "plateau", "rivers", "sokoto",
    "taraba", "yobe", "zamfara", "fct", "federal capital territory", "abuja",
)

# Non-Lagos Nigerian cities, Abuja districts, and neighbouring Ogun towns outside Lagos State
_NON_LAGOS_NIGERIAN_CITIES: Tuple[str, ...] = (
    # FCT / Abuja districts
    "abuja", "wuse", "wuse ii", "wuse 2", "garki", "maitama", "asokoro", "gwarinpa",
    "kubwa", "nyanya", "lugbe", "utako", "jabi", "karu", "kuje", "gwagwalada", "mpape",
    # Ogun State towns outside Lagos State Admin-1
    "mowe", "ibafo", "magboro", "arepo", "sango ota", "sango-ota", "ota",
    "redemption camp", "abeokuta", "sagamu", "shagamu", "ijebu ode", "ijebu-ode",
    "ilaro", "ifo", "ewekoro", "papalanto", "ogijo", "isheri north", "kara market",
    # Oyo & SW Nigeria outside Lagos
    "ibadan", "bodija", "akobo", "mokola", "dugbe", "ogbomoso", "ile-ife", "ile ife",
    "osogbo", "ilesa", "akure", "ado ekiti", "ado-ekiti", "ilorin",
    # Other major Nigerian cities
    "port harcourt", "portharcourt", "warri", "asaba", "benin city", "calabar", "uyo",
    "eket", "onitsha", "awka", "nnewi", "owerri", "aba", "umuahia", "abakaliki",
    "zaria", "lokoja", "jos", "minna", "suleja", "makurdi", "lafia", "yola", "jalingo",
    "maiduguri", "damaturu", "birnin kebbi", "gusau", "dutse", "yenagoa", "sapele", "ughelli",
)

# Non-Nigeria countries, US states (explicitly omitting Maryland which is a Lagos neighbourhood!),
# and major international cities commonly seen in geocoding leakage
_FOREIGN_LOCALITIES: Tuple[str, ...] = (
    # Countries / regions
    "united states", "usa", "u.s.a", "u.s.", "america",
    "united kingdom", "uk", "u.k.", "england", "scotland", "wales", "northern ireland",
    "canada", "australia", "germany", "france", "spain", "italy", "netherlands",
    "switzerland", "ireland", "china", "india", "japan", "brazil", "mexico",
    "south africa", "ghana", "kenya", "egypt", "morocco", "ethiopia", "rwanda",
    "senegal", "cameroon", "togo", "benin republic", "republic of benin", "cote d'ivoire",
    "ivory coast", "united arab emirates", "uae", "saudi arabia", "qatar", "turkey",
    # US states (excluding Maryland & Georgia/Victoria collisions — Maryland is in Lagos!)
    "alabama", "alaska", "arizona", "arkansas", "california", "colorado", "connecticut",
    "delaware", "florida", "hawaii", "idaho", "illinois", "indiana", "iowa", "kansas",
    "kentucky", "louisiana", "maine", "massachusetts", "michigan", "minnesota",
    "mississippi", "missouri", "montana", "nebraska", "nevada", "new hampshire",
    "new jersey", "new mexico", "new york", "north carolina", "north dakota", "ohio",
    "oklahoma", "oregon", "pennsylvania", "rhode island", "south carolina", "south dakota",
    "tennessee", "texas", "utah", "vermont", "virginia", "washington", "washington dc",
    "washington d.c.", "west virginia", "wisconsin", "wyoming",
    # Canadian provinces
    "ontario", "quebec", "british columbia", "alberta", "manitoba", "saskatchewan", "nova scotia",
    # Major international cities
    "seattle", "tacoma", "bellevue", "spokane", "portland", "san francisco", "los angeles",
    "san diego", "chicago", "houston", "dallas", "austin", "miami", "atlanta", "boston",
    "philadelphia", "phoenix", "denver", "detroit", "minneapolis", "las vegas",
    "london", "manchester", "birmingham", "liverpool", "leeds", "glasgow", "edinburgh", "bristol",
    "toronto", "vancouver", "montreal", "ottawa", "calgary", "edmonton",
    "paris", "berlin", "munich", "amsterdam", "madrid", "barcelona", "rome", "milan", "dublin",
    "dubai", "abu dhabi", "doha", "riyadh", "istanbul",
    "accra", "kumasi", "nairobi", "mombasa", "johannesburg", "cape town", "pretoria", "durban",
    "cairo", "casablanca", "kigali", "dakar", "abidjan", "cotonou", "lome", "douala", "yaounde",
    "sydney", "melbourne", "singapore", "tokyo", "beijing", "shanghai", "mumbai", "delhi", "bangalore",
)

# US state two-letter postal codes only matched when trailing after a comma (e.g. "Seattle, WA")
_TRAILING_US_STATE_CODES = {
    "wa", "ca", "ny", "tx", "fl", "il", "pa", "oh", "ga", "nc", "mi", "nj", "va",
    "az", "ma", "tn", "in", "mo", "wi", "co", "mn", "sc", "al", "la", "ky", "or",
    "ok", "ct", "ut", "ia", "nv", "ar", "ms", "ks", "nm", "ne", "id", "wv", "hi",
    "nh", "me", "mt", "ri", "de", "sd", "nd", "ak", "vt", "wy", "dc",
}

_ALL_EXTERNAL_PLACES: set[str] = {
    p.lower() for p in (*_NON_LAGOS_NIGERIAN_STATES, *_NON_LAGOS_NIGERIAN_CITIES, *_FOREIGN_LOCALITIES)
}

# Build sorted multi-word-first alternation for trailing unpunctuated phrase detection
_EXTERNAL_TRAILING_PATTERN = "|".join(
    re.escape(p) for p in sorted(_ALL_EXTERNAL_PLACES, key=len, reverse=True)
)
_TRAILING_EXTERNAL_RE = re.compile(
    rf"(?:^|[\s,])({_EXTERNAL_TRAILING_PATTERN})(?:\s+state)?(?:\s*,?\s*nigeria)?\s*$",
    re.IGNORECASE,
)


def _clean_segment_for_locality(seg: str) -> str:
    text = re.sub(r"\s+", " ", (seg or "").strip(" ,.;:-"))
    text = re.sub(r"\bstate\s*$", "", text, flags=re.IGNORECASE).strip(" ,.;:-")
    return text.lower()


def _segment_is_street_or_venue_modifier(seg: str) -> bool:
    """
    Returns True when a segment uses a place name as a street/building/venue name
    (e.g. 'Abuja Street', '12a Seattle Residences', 'Kano Close', 'Ogun Road').
    """
    return bool(_STREET_OR_VENUE_MODIFIER_RE.search(seg or ""))


def _segment_matches_external_place(seg: str, *, is_trailing_segment: bool = False) -> Optional[str]:
    """
    Checks whether an address segment represents an explicit external geographic locality
    (city, state, district, or country) rather than a street/venue homonym.
    """
    raw = (seg or "").strip(" ,.;:")
    if not raw:
        return None
    if _segment_is_street_or_venue_modifier(raw):
        return None

    # Strip trailing "Nigeria" / "NG" when someone writes "Abuja Nigeria" or "Ibadan Nigeria"
    stripped_ng = re.sub(r"\s+(?:nigeria|ng)\s*$", "", raw, flags=re.IGNORECASE).strip(" ,.;:")
    norm = _clean_segment_for_locality(stripped_ng)
    if not norm:
        return None

    # Explicitly allow "Lagos" / "Nigeria" / "NG"
    if norm in ("lagos", "nigeria", "ng"):
        return None

    if norm in _ALL_EXTERNAL_PLACES:
        return raw

    if is_trailing_segment and norm in _TRAILING_US_STATE_CODES:
        return raw

    # Handle "<Place> State" explicitly (e.g. "Ogun State", "Oyo State", "Rivers State", "Washington State")
    state_match = re.fullmatch(r"([a-z\s'-]+?)\s+state", stripped_ng, flags=re.IGNORECASE)
    if state_match:
        base = state_match.group(1).strip().lower()
        if base != "lagos" and base in _ALL_EXTERNAL_PLACES:
            return raw

    # Handle unpunctuated "<Area> <ExternalCity>" (e.g. "Wuse II Abuja", "Bodija Ibadan", "Mowe Ogun")
    m = _TRAILING_EXTERNAL_RE.search(raw)
    if m:
        matched_text = m.group(1).strip()
        prefix = raw[: m.start(1)].strip(" ,")
        # Never flag when the external word is followed by nothing because of a street suffix earlier
        # e.g. "Street Abuja" doesn't happen, whereas "Wuse II Abuja" has prefix "Wuse II" (no street suffix)
        if not prefix or not _segment_is_street_or_venue_modifier(raw):
            return matched_text

    return None


def detect_out_of_lagos_intent(query: str) -> OutOfServiceAreaIntent:
    """
    Determines whether a user's search query explicitly targets a locality outside Lagos State,
    while preserving legitimate Lagos addresses containing place-name homonyms such as:
    - 'Abuja Street, Banana Island, Lagos' / 'Abuja Street, Banana Island'
    - 'Seattle Residences, Victoria Island' / '12a Seattle Residences, VI, Lagos'
    - 'Kano Street, Ebute Metta, Lagos'
    - 'Lagos-Ibadan Expressway, Ojota'
    - 'Osapa London, Lekki'
    """
    cleaned = re.sub(r"\s+", " ", (query or "").strip())
    if len(cleaned) < 2:
        return OutOfServiceAreaIntent(is_outside=False)

    # Mask known Lagos highway / estate compounds so their embedded city words aren't misread
    masked = _LAGOS_EXPRESSWAY_COMPOUND_RE.sub(" ", cleaned)
    masked = re.sub(r"\s+", " ", masked).strip()
    if not masked:
        return OutOfServiceAreaIntent(is_outside=False)

    has_lagos_anchor = bool(_LAGOS_ANCHOR_RE.search(cleaned))
    segments = [seg.strip() for seg in re.split(r"[,;/]+", masked) if seg.strip()]
    if not segments:
        return OutOfServiceAreaIntent(is_outside=False)

    matched_external: List[str] = []
    explicit_non_lagos_trailing_state_or_country = False

    for idx, seg in enumerate(segments):
        is_last = idx == len(segments) - 1
        # Ignore standalone "Nigeria" / "NG" tail
        seg_low = seg.strip().lower()
        if seg_low in ("nigeria", "ng"):
            continue
        is_effective_last = is_last or (
            idx == len(segments) - 2 and segments[-1].strip().lower() in ("nigeria", "ng")
        )
        hit = _segment_matches_external_place(seg, is_trailing_segment=is_effective_last and len(segments) >= 2)
        if hit:
            matched_external.append(hit)
            if is_effective_last:
                # Check if the trailing qualifier is explicitly a foreign country, US state,
                # or non-Lagos Nigerian state (e.g. ", Abuja", ", Washington", ", Ogun State")
                hit_norm = _clean_segment_for_locality(hit)
                if (
                    hit_norm in _NON_LAGOS_NIGERIAN_STATES
                    or hit_norm in _FOREIGN_LOCALITIES
                    or hit_norm in _TRAILING_US_STATE_CODES
                    or re.search(r"\bstate\s*$", hit, flags=re.IGNORECASE)
                ):
                    explicit_non_lagos_trailing_state_or_country = True

    if not matched_external:
        return OutOfServiceAreaIntent(is_outside=False)

    # If the query anchors to Lagos (e.g., "Abuja Street, Banana Island", "Seattle Residences, VI",
    # "Kano Street, Yaba") AND does NOT end with an explicit contradicting non-Lagos state/country,
    # treat it as a legitimate Lagos address.
    if has_lagos_anchor and not explicit_non_lagos_trailing_state_or_country:
        return OutOfServiceAreaIntent(is_outside=False)

    # Also guard edge case where a Lagos anchor is actually the trailing locality (e.g.
    # "Abuja, Lagos" is ambiguous/nonsensical vs "Maitama, Abuja" -> handled because
    # explicit_non_lagos_trailing_state_or_country is False when last segment is "Lagos").
    if has_lagos_anchor and segments[-1].strip().lower() in ("lagos", "lagos state"):
        # Only allow if the matched segment is NOT an explicit non-Lagos state/district pair
        # like "Wuse II, Abuja, Lagos" (which still shouldn't resolve).
        if len(matched_external) == 1 and _segment_is_street_or_venue_modifier(segments[0]):
            return OutOfServiceAreaIntent(is_outside=False)

    label = ", ".join(dict.fromkeys(matched_external))
    reason = (
        "explicit_non_lagos_country_or_state"
        if explicit_non_lagos_trailing_state_or_country
        else "explicit_non_lagos_locality"
    )
    return OutOfServiceAreaIntent(
        is_outside=True,
        matched_locality=label,
        reason=reason,
        message=(
            f"Rydr currently supports journeys within Lagos State only. "
            f"'{label}' is outside Lagos State — enter a location in Lagos."
        ),
    )


def extract_unrecognized_trailing_qualifiers(query: str) -> List[str]:
    """
    Extracts trailing comma-separated geographic qualifiers that are neither Lagos anchors
    nor generic tails ('Lagos', 'Nigeria', 'NG') nor subunit tokens ('Block C', 'Flat 3').
    Used as a second-line guard against false Lagos homonym substitution for uncatalogued
    external localities (e.g., '10 Main Street, Boise, Idaho' -> ['Boise', 'Idaho']).
    """
    cleaned = re.sub(r"\s+", " ", (query or "").strip())
    if "," not in cleaned:
        return []
    masked = _LAGOS_EXPRESSWAY_COMPOUND_RE.sub(" ", cleaned)
    segments = [seg.strip() for seg in re.split(r"[,;/]+", masked) if seg.strip()]
    if len(segments) < 2:
        return []

    qualifiers: List[str] = []
    for seg in segments[1:]:
        low = seg.lower().strip()
        if low in ("lagos", "lagos state", "nigeria", "ng"):
            continue
        if _LAGOS_ANCHOR_RE.search(seg):
            continue
        if _STREET_OR_VENUE_MODIFIER_RE.search(seg):
            continue
        if re.match(r"^(?:flat|suite|apt|unit|block|blk|plot|phase|no\.?)\b", low):
            continue
        if len(low) >= 2:
            qualifiers.append(seg)
    return qualifiers
