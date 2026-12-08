"""
Polyline encoding/decoding, coordinate-order conversions, and geometry provenance
helpers for Rydr's transit graph and journey builder.

Coordinate order convention:
- Internal / API (`JourneyLeg.coordinates` & encoded polylines): `[lat, lng]`
- GeoJSON / OpenRouteService / MapLibre GL JS: `[lng, lat]`
"""
from typing import List, Sequence, Tuple

GEOMETRY_SOURCE_CORRIDOR_DIRECT = "corridor_direct"
GEOMETRY_SOURCE_OSM_ROAD_APPROX = "osm_road_approx"
GEOMETRY_SOURCE_VERIFIED_TRANSIT = "verified_transit_path"
GEOMETRY_SOURCE_MIXED = "mixed"

VALID_GEOMETRY_SOURCES = {
    GEOMETRY_SOURCE_CORRIDOR_DIRECT,
    GEOMETRY_SOURCE_OSM_ROAD_APPROX,
    GEOMETRY_SOURCE_VERIFIED_TRANSIT,
    GEOMETRY_SOURCE_MIXED,
}

OSM_ATTRIBUTION_TEXT = "© OpenStreetMap contributors"


def _encode_signed_value(value: int) -> str:
    shifted = ~(value << 1) if value < 0 else (value << 1)
    chunks: List[str] = []
    while shifted >= 0x20:
        chunks.append(chr((0x20 | (shifted & 0x1F)) + 63))
        shifted >>= 5
    chunks.append(chr(shifted + 63))
    return "".join(chunks)


def encode_polyline(coords: Sequence[Sequence[float]], precision: int = 5) -> str:
    """Encode a sequence of `[lat, lng]` pairs into a Google Encoded Polyline string."""
    if not coords:
        return ""
    factor = 10 ** precision
    output: List[str] = []
    prev_lat = 0
    prev_lng = 0
    for point in coords:
        lat = int(round(float(point[0]) * factor))
        lng = int(round(float(point[1]) * factor))
        output.append(_encode_signed_value(lat - prev_lat))
        output.append(_encode_signed_value(lng - prev_lng))
        prev_lat = lat
        prev_lng = lng
    return "".join(output)


def decode_polyline(encoded: str, precision: int = 5) -> List[List[float]]:
    """Decode a Google Encoded Polyline string into `[[lat, lng], ...]` pairs."""
    if not encoded or not isinstance(encoded, str):
        return []
    factor = float(10 ** precision)
    coords: List[List[float]] = []
    index = 0
    length = len(encoded)
    lat = 0
    lng = 0

    while index < length:
        shift = 0
        result = 0
        while index < length:
            b = ord(encoded[index]) - 63
            index += 1
            result |= (b & 0x1F) << shift
            shift += 5
            if b < 0x20:
                break
        dlat = ~(result >> 1) if (result & 1) else (result >> 1)
        lat += dlat

        if index >= length:
            break

        shift = 0
        result = 0
        while index < length:
            b = ord(encoded[index]) - 63
            index += 1
            result |= (b & 0x1F) << shift
            shift += 5
            if b < 0x20:
                break
        dlng = ~(result >> 1) if (result & 1) else (result >> 1)
        lng += dlng

        coords.append([round(lat / factor, precision), round(lng / factor, precision)])

    return coords


def lng_lat_to_lat_lng(coords: Sequence[Sequence[float]]) -> List[List[float]]:
    """Convert GeoJSON / ORS `[[lng, lat], ...]` coordinates to API `[[lat, lng], ...]`."""
    return [[float(pt[1]), float(pt[0])] for pt in coords if len(pt) >= 2]


def lat_lng_to_lng_lat(coords: Sequence[Sequence[float]]) -> List[List[float]]:
    """Convert API `[[lat, lng], ...]` coordinates to GeoJSON / MapLibre `[[lng, lat], ...]`."""
    return [[float(pt[1]), float(pt[0])] for pt in coords if len(pt) >= 2]


def _points_close(a: Sequence[float], b: Sequence[float], tol: float = 1e-5) -> bool:
    return abs(float(a[0]) - float(b[0])) <= tol and abs(float(a[1]) - float(b[1])) <= tol


def stitch_coordinate_sequences(
    sequences: Sequence[Sequence[Sequence[float]]],
) -> List[List[float]]:
    """
    Concatenate consecutive `[lat, lng]` edge geometries into a single continuous leg
    path while deduplicating shared stop boundary points.
    """
    stitched: List[List[float]] = []
    for seq in sequences:
        for pt in seq:
            if len(pt) < 2:
                continue
            lat, lng = float(pt[0]), float(pt[1])
            if stitched and _points_close(stitched[-1], (lat, lng)):
                continue
            stitched.append([lat, lng])
    return stitched


def normalize_geometry_source(raw: str | None, has_polyline: bool) -> str:
    """Normalize an edge's geometry_source string safely with honest fallback."""
    if not has_polyline:
        return GEOMETRY_SOURCE_CORRIDOR_DIRECT
    cleaned = (raw or "").strip().lower()
    if cleaned == GEOMETRY_SOURCE_VERIFIED_TRANSIT:
        return GEOMETRY_SOURCE_VERIFIED_TRANSIT
    if cleaned in (GEOMETRY_SOURCE_OSM_ROAD_APPROX, "osm_road_routed"):
        return GEOMETRY_SOURCE_OSM_ROAD_APPROX
    if cleaned == GEOMETRY_SOURCE_CORRIDOR_DIRECT:
        return GEOMETRY_SOURCE_CORRIDOR_DIRECT
    return GEOMETRY_SOURCE_OSM_ROAD_APPROX


def resolve_leg_geometry_source(edge_sources: Sequence[str]) -> str:
    """
    Aggregate edge geometry provenance across a multi-edge leg:
    - All `verified_transit_path` -> `verified_transit_path`
    - All `corridor_direct` (or empty) -> `corridor_direct`
    - Mix containing `corridor_direct` and road-aligned -> `mixed`
    - Road-aligned (all `osm_road_approx`, or verified + osm_road_approx) -> `osm_road_approx`
    """
    if not edge_sources:
        return GEOMETRY_SOURCE_CORRIDOR_DIRECT

    normalized = [s if s in VALID_GEOMETRY_SOURCES else GEOMETRY_SOURCE_CORRIDOR_DIRECT for s in edge_sources]
    unique = set(normalized)

    if unique == {GEOMETRY_SOURCE_VERIFIED_TRANSIT}:
        return GEOMETRY_SOURCE_VERIFIED_TRANSIT
    if unique == {GEOMETRY_SOURCE_CORRIDOR_DIRECT}:
        return GEOMETRY_SOURCE_CORRIDOR_DIRECT
    if GEOMETRY_SOURCE_CORRIDOR_DIRECT in unique:
        return GEOMETRY_SOURCE_MIXED
    return GEOMETRY_SOURCE_OSM_ROAD_APPROX


def extract_edge_coordinates(
    edge_data: dict,
    start_lat: float,
    start_lng: float,
    end_lat: float,
    end_lng: float,
) -> Tuple[List[List[float]], str]:
    """
    Resolve `[lat, lng]` points and provenance for a single graph edge.
    Never invents intermediate vertices: falls back honestly to `[start, end]`
    with `corridor_direct` whenever no valid encoded polyline is stored.
    """
    raw_poly = (edge_data.get("geometry_polyline") or "").strip()
    if raw_poly:
        decoded = decode_polyline(raw_poly)
        if len(decoded) >= 2:
            source = normalize_geometry_source(edge_data.get("geometry_source"), has_polyline=True)
            return decoded, source

    return [[float(start_lat), float(start_lng)], [float(end_lat), float(end_lng)]], GEOMETRY_SOURCE_CORRIDOR_DIRECT
