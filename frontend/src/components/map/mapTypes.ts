import { JourneyLeg, JourneyObject } from '../../types/routing';
import { LocationData } from '../../services/navigation/LocationTrackingProvider';
import { ResolvedThemeMode } from '../../constants/theme';
import { getModeMapStyle } from './mapStyles';

export type GeometrySource =
  | 'corridor_direct'
  | 'osm_road_approx'
  | 'verified_transit_path'
  | 'mixed';

export interface JourneyMapAdapterRef {
  renderJourneys: (journeys: JourneyObject[]) => void;
  highlightJourney: (journeyId: string) => void;
  fitJourneyBounds: (journeyId?: string) => void;
  recenterToUser: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  clear: () => void;
}

export interface MapPadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface WalkingPathOverlay {
  /** Road-following `[lat, lng]` coordinates returned by a real pedestrian router. */
  coordinates: [number, number][];
  isRoadRouted: boolean;
  label?: string;
}

export interface JourneyMapProps {
  journeys?: JourneyObject[];
  selectedJourneyId?: string | null;
  currentLocation?: LocationData | null;
  activeLegIndex?: number;
  walkingOverlay?: WalkingPathOverlay | null;
  followUser?: boolean;
  compact?: boolean;
  themeMode?: ResolvedThemeMode;
  padding?: Partial<MapPadding>;
  onSelectJourney?: (journeyId: string) => void;
  onUserMapInteract?: () => void;
  onMapReady?: () => void;
  onMapError?: (message: string) => void;
}

export interface MapLineFeature {
  type: 'Feature';
  properties: {
    id: string;
    journeyId: string;
    legIndex: number;
    mode: string;
    color: string;
    width: number;
    isSelectedJourney: boolean;
    isActiveLeg: boolean;
    isWalk: boolean;
    isDashed: boolean;
    geometrySource: GeometrySource;
    routeName: string;
  };
  geometry: {
    type: 'LineString';
    coordinates: [number, number][]; // GeoJSON [lng, lat]
  };
}

export interface MapMarkerItem {
  id: string;
  kind: 'origin' | 'transfer' | 'destination';
  stepNumber: number; // Sequential 1-based stop order synchronized with journey cards
  lngLat: [number, number]; // [lng, lat]
  label: string;
  roleLabel: string;
  subtitle?: string;
  transferNumber?: number;
  modeColor?: string;
  isActive?: boolean;
}

export interface MapGeometrySummary {
  hasRoadAligned: boolean;
  hasVerifiedTransit: boolean;
  hasCorridorDirect: boolean;
  hasMixed: boolean;
  hasRoutedWalkingPath: boolean;
}

export interface MapScenePayload {
  selectedJourneyId: string | null;
  alternativeLines: {
    type: 'FeatureCollection';
    features: MapLineFeature[];
  };
  selectedSolidLines: {
    type: 'FeatureCollection';
    features: MapLineFeature[];
  };
  selectedDashedLines: {
    type: 'FeatureCollection';
    features: MapLineFeature[];
  };
  selectedWalkLines: {
    type: 'FeatureCollection';
    features: MapLineFeature[];
  };
  markers: MapMarkerItem[];
  userLocation: {
    lngLat: [number, number];
    accuracy?: number;
    accuracyPolygon?: {
      type: 'FeatureCollection';
      features: Array<{
        type: 'Feature';
        properties: Record<string, any>;
        geometry: { type: 'Polygon'; coordinates: [number, number][][] };
      }>;
    };
  } | null;
  bounds: [[number, number], [number, number]] | null; // [[minLng, minLat], [maxLng, maxLat]]
  modesUsed: string[];
  geometrySummary: MapGeometrySummary;
}

export function isValidLatLng(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    !(lat === 0 && lng === 0)
  );
}

/**
 * Decode a Google Encoded Polyline (precision 5 by default) into `[lat, lng][]`.
 */
export function decodePolyline(encoded: string | null | undefined, precision = 5): [number, number][] {
  if (!encoded || typeof encoded !== 'string') {
    return [];
  }
  const factor = Math.pow(10, precision);
  const coords: [number, number][] = [];
  let index = 0;
  const len = encoded.length;
  let lat = 0;
  let lng = 0;

  while (index < len) {
    let shift = 0;
    let result = 0;
    let byte = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < len);
    const dlat = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lat += dlat;

    if (index >= len) break;

    shift = 0;
    result = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < len);
    const dlng = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lng += dlng;

    const ptLat = Number((lat / factor).toFixed(precision));
    const ptLng = Number((lng / factor).toFixed(precision));
    if (isValidLatLng(ptLat, ptLng)) {
      coords.push([ptLat, ptLng]);
    }
  }

  return coords;
}

function encodeSignedValue(value: number): string {
  let shifted = value < 0 ? ~(value << 1) : value << 1;
  let out = '';
  while (shifted >= 0x20) {
    out += String.fromCharCode((0x20 | (shifted & 0x1f)) + 63);
    shifted >>= 5;
  }
  out += String.fromCharCode(shifted + 63);
  return out;
}

/**
 * Encode `[lat, lng][]` into a Google Encoded Polyline (precision 5 by default).
 */
export function encodePolyline(
  coords: ReadonlyArray<readonly [number, number]>,
  precision = 5
): string {
  if (!coords.length) return '';
  const factor = Math.pow(10, precision);
  let out = '';
  let prevLat = 0;
  let prevLng = 0;
  for (const [rawLat, rawLng] of coords) {
    const lat = Math.round(rawLat * factor);
    const lng = Math.round(rawLng * factor);
    out += encodeSignedValue(lat - prevLat);
    out += encodeSignedValue(lng - prevLng);
    prevLat = lat;
    prevLng = lng;
  }
  return out;
}

/**
 * Explicitly convert API `[lat, lng]` coordinates to GeoJSON / MapLibre `[lng, lat]`.
 */
export function latLngToLngLat(
  coords: ReadonlyArray<readonly [number, number]>
): [number, number][] {
  return coords
    .filter(([lat, lng]) => isValidLatLng(lat, lng))
    .map(([lat, lng]) => [lng, lat]);
}

export function getLegGeometrySource(leg: JourneyLeg): GeometrySource {
  const raw = (leg.geometry_source || '').trim().toLowerCase();
  if (raw === 'verified_transit_path') return 'verified_transit_path';
  if (raw === 'osm_road_approx' || raw === 'osm_road_routed') return 'osm_road_approx';
  if (raw === 'mixed') return 'mixed';
  if (raw === 'corridor_direct') return 'corridor_direct';
  if (leg.polyline && leg.polyline.trim().length > 0) {
    return 'osm_road_approx';
  }
  return 'corridor_direct';
}

/**
 * Resolve `[lat, lng][]` coordinates for a journey leg.
 * Prefers encoded `leg.polyline` when present, falls back to `leg.coordinates`,
 * then `[start, end]`. Never invents intermediate road coordinates.
 */
export function getLegLatLngCoordinates(leg: JourneyLeg): [number, number][] {
  if (leg.polyline) {
    const decoded = decodePolyline(leg.polyline);
    if (decoded.length >= 2) {
      return decoded;
    }
  }

  if (Array.isArray(leg.coordinates) && leg.coordinates.length >= 2) {
    const valid = leg.coordinates
      .filter((pt) => Array.isArray(pt) && pt.length >= 2 && isValidLatLng(Number(pt[0]), Number(pt[1])))
      .map((pt) => [Number(pt[0]), Number(pt[1])] as [number, number]);
    if (valid.length >= 2) {
      return valid;
    }
  }

  const fallback: [number, number][] = [];
  if (isValidLatLng(leg.start_lat, leg.start_lng)) {
    fallback.push([leg.start_lat, leg.start_lng]);
  }
  if (isValidLatLng(leg.end_lat, leg.end_lng)) {
    fallback.push([leg.end_lat, leg.end_lng]);
  }
  return fallback;
}

export function computeBounds(
  lngLatPoints: ReadonlyArray<readonly [number, number]>
): [[number, number], [number, number]] | null {
  if (!lngLatPoints.length) return null;

  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;

  for (const [lng, lat] of lngLatPoints) {
    if (!isValidLatLng(lat, lng)) continue;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }

  if (!Number.isFinite(minLng) || !Number.isFinite(minLat)) {
    return null;
  }

  // Enforce a minimum viewport span (~700m) when all coordinates coincide
  const minSpan = 0.006;
  if (maxLng - minLng < minSpan) {
    const mid = (minLng + maxLng) / 2;
    minLng = mid - minSpan / 2;
    maxLng = mid + minSpan / 2;
  }
  if (maxLat - minLat < minSpan) {
    const mid = (minLat + maxLat) / 2;
    minLat = mid - minSpan / 2;
    maxLat = mid + minSpan / 2;
  }

  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ];
}

/**
 * Assign sequential 1-based transfer numbers for every leg transition (`idx > 0`)
 * so RouteCard step numbers and map transfer pins stay strictly synchronized.
 */
export function getTransferNumberForLeg(legs: JourneyLeg[], legIndex: number): number | null {
  if (legIndex <= 0 || legIndex >= legs.length) return null;
  return legIndex;
}

/**
 * Generates an approximate circle GeoJSON Polygon in `[lng, lat]` for displaying the
 * passenger's GPS accuracy radius on MapLibre.
 */
export function buildAccuracyCirclePolygon(
  lat: number,
  lng: number,
  radiusMeters: number,
  steps: number = 36
): [number, number][][] {
  const clamped = Math.max(8, Math.min(radiusMeters, 500));
  const earthRadius = 6378137;
  const latRad = (lat * Math.PI) / 180;
  const ring: [number, number][] = [];

  for (let i = 0; i <= steps; i++) {
    const angle = (i / steps) * 2 * Math.PI;
    const dLat = (clamped * Math.cos(angle)) / earthRadius;
    const dLng = (clamped * Math.sin(angle)) / (earthRadius * Math.max(0.01, Math.cos(latRad)));
    ring.push([
      lng + (dLng * 180) / Math.PI,
      lat + (dLat * 180) / Math.PI,
    ]);
  }
  return [ring];
}

export function buildJourneyMapScene(
  journeys: JourneyObject[],
  selectedJourneyId: string | null | undefined,
  activeLegIndex?: number,
  currentLocation?: LocationData | null,
  walkingOverlay?: WalkingPathOverlay | null
): MapScenePayload {
  const safeJourneys = Array.isArray(journeys) ? journeys : [];
  const selectedJourney =
    safeJourneys.find((j) => j.id === selectedJourneyId) || safeJourneys[0] || null;
  const resolvedSelectedId = selectedJourney?.id ?? null;

  const alternativeFeatures: MapLineFeature[] = [];
  const selectedSolidFeatures: MapLineFeature[] = [];
  const selectedDashedFeatures: MapLineFeature[] = [];
  const selectedWalkFeatures: MapLineFeature[] = [];
  const markers: MapMarkerItem[] = [];
  const selectedBoundsPoints: [number, number][] = [];
  const modesSet = new Set<string>();

  const geometrySummary: MapGeometrySummary = {
    hasRoadAligned: false,
    hasVerifiedTransit: false,
    hasCorridorDirect: false,
    hasMixed: false,
    hasRoutedWalkingPath: false,
  };

  for (const journey of safeJourneys) {
    const isSelected = journey.id === resolvedSelectedId;
    const legs = journey.legs || [];

    legs.forEach((leg, legIdx) => {
      const mode = (leg.mode || 'bus').toLowerCase();
      const modeStyle = getModeMapStyle(mode);
      const latLngPts = getLegLatLngCoordinates(leg);
      const lngLatPts = latLngToLngLat(latLngPts);
      if (lngLatPts.length < 2) return;

      const geomSource = getLegGeometrySource(leg);
      const isWalk = mode === 'walk';
      const isCorridorDirect = geomSource === 'corridor_direct';
      const hasRoadGeometry = !isCorridorDirect;
      const isActiveLeg =
        isSelected && (activeLegIndex === undefined || activeLegIndex === legIdx);

      const feature: MapLineFeature = {
        type: 'Feature',
        properties: {
          id: `${journey.id}-leg-${legIdx}`,
          journeyId: journey.id,
          legIndex: legIdx,
          mode,
          color: modeStyle.color,
          width: isActiveLeg ? modeStyle.width : Math.max(3.5, modeStyle.width - 1.5),
          isSelectedJourney: isSelected,
          isActiveLeg,
          isWalk,
          isDashed: isWalk || geomSource === 'mixed',
          geometrySource: geomSource,
          routeName: leg.route_name || modeStyle.label,
        },
        geometry: {
          type: 'LineString',
          coordinates: lngLatPts,
        },
      };

      if (!isSelected) {
        // Never draw straight-line spider-webs for unenriched alternative routes
        if (hasRoadGeometry) {
          alternativeFeatures.push(feature);
        }
        return;
      }

      modesSet.add(mode);
      selectedBoundsPoints.push(...lngLatPts);

      if (geomSource === 'verified_transit_path') {
        geometrySummary.hasVerifiedTransit = true;
        geometrySummary.hasRoadAligned = true;
      } else if (geomSource === 'osm_road_approx') {
        geometrySummary.hasRoadAligned = true;
      } else if (geomSource === 'mixed') {
        geometrySummary.hasMixed = true;
        geometrySummary.hasRoadAligned = true;
        geometrySummary.hasCorridorDirect = true;
      } else {
        geometrySummary.hasCorridorDirect = true;
      }

      // Draw paths ONLY when genuine road/footpath-following geometry exists.
      // Never draw arbitrary 2-point straight lines across buildings/water as if they were roads.
      if (isWalk) {
        if (hasRoadGeometry) {
          selectedWalkFeatures.push(feature);
          geometrySummary.hasRoutedWalkingPath = true;
        }
      } else if (hasRoadGeometry) {
        if (geomSource === 'mixed') {
          selectedDashedFeatures.push(feature);
        } else {
          selectedSolidFeatures.push(feature);
        }
      }

      if (legIdx === 0) {
        markers.push({
          id: `origin-${journey.id}`,
          kind: 'origin',
          stepNumber: 1,
          lngLat: lngLatPts[0],
          label: leg.start_name || journey.origin_name || 'Origin',
          roleLabel: isWalk ? 'Start' : `Board ${modeStyle.short}`,
          subtitle: isWalk
            ? `Step 1 · Walk ${leg.duration_minutes} min to ${leg.end_name}`
            : `Step 1 · Board ${modeStyle.label} toward ${leg.end_name}`,
          modeColor: modeStyle.color,
          isActive: activeLegIndex === 0,
        });
      } else {
        const xferNum = getTransferNumberForLeg(legs, legIdx) ?? legIdx;
        markers.push({
          id: `transfer-${journey.id}-${legIdx}`,
          kind: 'transfer',
          stepNumber: legIdx + 1,
          lngLat: lngLatPts[0],
          label: leg.start_name || `Transfer ${xferNum}`,
          roleLabel: isWalk ? `Walk` : `Transfer ${xferNum}`,
          subtitle: isWalk
            ? `Step ${legIdx + 1} · Walk ${leg.duration_minutes} min to ${leg.end_name}`
            : `Step ${legIdx + 1} · Transfer & board ${modeStyle.label} toward ${leg.end_name}`,
          transferNumber: xferNum,
          modeColor: modeStyle.color,
          isActive: activeLegIndex === legIdx,
        });
      }

      if (legIdx === legs.length - 1) {
        markers.push({
          id: `dest-${journey.id}`,
          kind: 'destination',
          stepNumber: legs.length + 1,
          lngLat: lngLatPts[lngLatPts.length - 1],
          label: leg.end_name || journey.destination_name || 'Destination',
          roleLabel: 'Destination',
          subtitle: `Step ${legs.length + 1} · Alight & arrive at destination`,
          isActive: activeLegIndex !== undefined && activeLegIndex >= legs.length - 1,
        });
      }
    });
  }

  // Optional real pedestrian-routed walking overlay (access to first boarding stop, transfer walk, or final walk)
  if (
    walkingOverlay &&
    walkingOverlay.isRoadRouted &&
    Array.isArray(walkingOverlay.coordinates) &&
    walkingOverlay.coordinates.length >= 2
  ) {
    const walkLngLat = latLngToLngLat(walkingOverlay.coordinates);
    if (walkLngLat.length >= 2) {
      selectedWalkFeatures.push({
        type: 'Feature',
        properties: {
          id: 'rydr-active-walking-overlay',
          journeyId: resolvedSelectedId || 'active-walk',
          legIndex: activeLegIndex ?? 0,
          mode: 'walk',
          color: getModeMapStyle('walk').color,
          width: 4.5,
          isSelectedJourney: true,
          isActiveLeg: true,
          isWalk: true,
          isDashed: true,
          geometrySource: 'osm_road_approx',
          routeName: walkingOverlay.label || 'Walking route',
        },
        geometry: {
          type: 'LineString',
          coordinates: walkLngLat,
        },
      });
      geometrySummary.hasRoutedWalkingPath = true;
      selectedBoundsPoints.push(...walkLngLat);
    }
  }

  let userLocation: MapScenePayload['userLocation'] = null;
  if (
    currentLocation &&
    isValidLatLng(currentLocation.latitude, currentLocation.longitude)
  ) {
    const userLngLat: [number, number] = [
      currentLocation.longitude,
      currentLocation.latitude,
    ];
    const accuracyMeters =
      typeof currentLocation.accuracy === 'number' &&
      Number.isFinite(currentLocation.accuracy) &&
      currentLocation.accuracy > 0
        ? currentLocation.accuracy
        : undefined;
    userLocation = {
      lngLat: userLngLat,
      accuracy: accuracyMeters,
      accuracyPolygon:
        accuracyMeters && accuracyMeters >= 8
          ? {
              type: 'FeatureCollection',
              features: [
                {
                  type: 'Feature',
                  properties: { accuracy: accuracyMeters },
                  geometry: {
                    type: 'Polygon',
                    coordinates: buildAccuracyCirclePolygon(
                      currentLocation.latitude,
                      currentLocation.longitude,
                      accuracyMeters
                    ),
                  },
                },
              ],
            }
          : undefined,
    };
    if (selectedBoundsPoints.length === 0) {
      selectedBoundsPoints.push(userLngLat);
    }
  }

  return {
    selectedJourneyId: resolvedSelectedId,
    alternativeLines: { type: 'FeatureCollection', features: alternativeFeatures },
    selectedSolidLines: { type: 'FeatureCollection', features: selectedSolidFeatures },
    selectedDashedLines: { type: 'FeatureCollection', features: selectedDashedFeatures },
    selectedWalkLines: { type: 'FeatureCollection', features: selectedWalkFeatures },
    markers,
    userLocation,
    bounds: computeBounds(selectedBoundsPoints),
    modesUsed: Array.from(modesSet),
    geometrySummary,
  };
}
