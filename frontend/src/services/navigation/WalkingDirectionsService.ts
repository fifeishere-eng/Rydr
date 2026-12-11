import { Platform } from 'react-native';
import { apiClient } from '../../api/client';
import { decodePolyline, isValidLatLng } from '../../components/map/mapTypes';

export interface WalkingTurnStep {
  instruction: string;
  distanceMeters: number;
  durationSeconds: number;
  lat?: number | null;
  lng?: number | null;
  streetName?: string | null;
  maneuverType?: string | null;
}

export interface WalkingStepProgress {
  activeStepIndex: number;
  activeStep: WalkingTurnStep | null;
  nextTurnStep: WalkingTurnStep | null;
  distanceToNextTurnMeters: number | null;
  turnSpokenAnnouncement: string | null;
}

/**
 * Tracks a walking passenger's live progress along pedestrian turn-by-turn steps.
 * Returns the active step index and a calm spoken turn cue when approaching a turn (<= 65m).
 */
export function evaluateWalkingStepProgress(
  steps: WalkingTurnStep[],
  passengerLocation: { latitude: number; longitude: number } | null,
  previousStepIndex: number = 0
): WalkingStepProgress {
  if (!Array.isArray(steps) || steps.length === 0) {
    return {
      activeStepIndex: 0,
      activeStep: null,
      nextTurnStep: null,
      distanceToNextTurnMeters: null,
      turnSpokenAnnouncement: null,
    };
  }

  const safePrev = Math.max(0, Math.min(previousStepIndex, steps.length - 1));
  if (
    !passengerLocation ||
    !isValidLatLng(passengerLocation.latitude, passengerLocation.longitude)
  ) {
    return {
      activeStepIndex: safePrev,
      activeStep: steps[safePrev],
      nextTurnStep: steps[safePrev + 1] ?? null,
      distanceToNextTurnMeters: null,
      turnSpokenAnnouncement: null,
    };
  }

  let activeIdx = safePrev;
  // Advance when the passenger reaches the next maneuver coordinate within 28m
  for (let i = safePrev + 1; i < steps.length; i++) {
    const st = steps[i];
    if (typeof st.lat === 'number' && typeof st.lng === 'number' && isValidLatLng(st.lat, st.lng)) {
      const d = haversineDistanceMeters(
        passengerLocation.latitude,
        passengerLocation.longitude,
        st.lat,
        st.lng
      );
      if (d <= 28) {
        activeIdx = i;
      }
    }
  }

  const activeStep = steps[activeIdx] ?? null;
  const nextTurnStep = activeIdx + 1 < steps.length ? steps[activeIdx + 1] : null;
  let distanceToNextTurnMeters: number | null = null;
  let turnSpokenAnnouncement: string | null = null;

  if (
    nextTurnStep &&
    typeof nextTurnStep.lat === 'number' &&
    typeof nextTurnStep.lng === 'number' &&
    isValidLatLng(nextTurnStep.lat, nextTurnStep.lng)
  ) {
    distanceToNextTurnMeters = haversineDistanceMeters(
      passengerLocation.latitude,
      passengerLocation.longitude,
      nextTurnStep.lat,
      nextTurnStep.lng
    );

    if (distanceToNextTurnMeters <= 65 && nextTurnStep.maneuverType !== 'arrive') {
      const distPhrase =
        distanceToNextTurnMeters <= 25
          ? 'Now'
          : `In about ${Math.round(distanceToNextTurnMeters / 10) * 10} metres`;
      const instr = nextTurnStep.instruction.charAt(0).toLowerCase() + nextTurnStep.instruction.slice(1);
      turnSpokenAnnouncement = `${distPhrase}, ${instr}.`;
    }
  }

  return {
    activeStepIndex: activeIdx,
    activeStep,
    nextTurnStep,
    distanceToNextTurnMeters,
    turnSpokenAnnouncement,
  };
}

export interface WalkingDirectionsResult {
  available: boolean;
  isRoadRouted: boolean;
  provider: string | null;
  providerLabel: string | null;
  fallbackUsed: boolean;
  cached: boolean;
  /** Explicitly separates genuine pedestrian footpath routes from straight-line fallback estimates. */
  routeOriginLabel: 'pedestrian_route' | 'estimated_fallback';
  /** Real pedestrian road-following `[lat, lng][]` coordinates ONLY when `isRoadRouted === true`. */
  coordinates: [number, number][];
  distanceMeters: number;
  estimatedMinutes: number;
  steps: WalkingTurnStep[];
  attribution: string | null;
  fallbackNotice: string | null;
  externalDirectionsUrl: string;
}

export const WALKING_RECALC_COOLDOWN_MS = 25_000;
export const WALKING_DEVIATION_THRESHOLD_METERS = 45;
export const WALKING_MIN_ORIGIN_SHIFT_METERS = 30;
export const WALKING_ARRIVAL_SUPPRESS_METERS = 35;

/**
 * Computes minimum distance (in meters) from a GPS point to a `[lat, lng][]` polyline
 * using local equirectangular tangent projection (accurate at urban walking scale).
 */
export function distanceFromPointToPolylineMeters(
  lat: number,
  lng: number,
  polylineCoords: [number, number][]
): number {
  if (!Array.isArray(polylineCoords) || polylineCoords.length === 0) {
    return Number.POSITIVE_INFINITY;
  }
  if (polylineCoords.length === 1) {
    return haversineDistanceMeters(lat, lng, polylineCoords[0][0], polylineCoords[0][1]);
  }

  const cosLat = Math.cos((lat * Math.PI) / 180);
  const metersPerDegLat = 111_320;
  const metersPerDegLng = 111_320 * cosLat;

  const px = lng * metersPerDegLng;
  const py = lat * metersPerDegLat;

  let minSq = Number.POSITIVE_INFINITY;
  for (let i = 0; i < polylineCoords.length - 1; i++) {
    const [aLat, aLng] = polylineCoords[i];
    const [bLat, bLng] = polylineCoords[i + 1];
    const ax = aLng * metersPerDegLng;
    const ay = aLat * metersPerDegLat;
    const bx = bLng * metersPerDegLng;
    const by = bLat * metersPerDegLat;

    const abx = bx - ax;
    const aby = by - ay;
    const abLenSq = abx * abx + aby * aby;

    let t = 0;
    if (abLenSq > 0) {
      t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / abLenSq));
    }
    const cx = ax + t * abx;
    const cy = ay + t * aby;
    const dx = px - cx;
    const dy = py - cy;
    const distSq = dx * dx + dy * dy;
    if (distSq < minSq) {
      minSq = distSq;
    }
  }

  return Math.round(Math.sqrt(minSq));
}

export interface WalkingRecalcDecision {
  shouldRecalculate: boolean;
  reason: 'path_deviation' | 'gps_origin_acquired' | null;
  offPathDistanceMeters: number | null;
}

/**
 * Decides whether a live passenger GPS update warrants recalculating the in-app walking route.
 *
 * Guarantees:
 * - NEVER triggers a new API request on routine GPS ticks along the existing footpath.
 * - Enforces a minimum cooldown (`WALKING_RECALC_COOLDOWN_MS`, default 25s) to protect
 *   OpenRouteService Standard API quota (40 req/min, 2,000 req/day).
 * - Recalculates ONLY when the passenger deviates meaningfully (>= 45m) off the active path,
 *   or acquires an initial GPS fix meaningfully displaced from a static stage start.
 */
export function shouldRecalculateWalkingRoute(params: {
  currentLocation: { latitude: number; longitude: number } | null;
  activeRouteCoords: [number, number][] | null;
  destinationLat: number;
  destinationLng: number;
  lastFetchTimestampMs: number;
  lastFetchOrigin: { latitude: number; longitude: number } | null;
  nowMs?: number;
}): WalkingRecalcDecision {
  const {
    currentLocation,
    activeRouteCoords,
    destinationLat,
    destinationLng,
    lastFetchTimestampMs,
    lastFetchOrigin,
    nowMs = Date.now(),
  } = params;

  if (
    !currentLocation ||
    !isValidLatLng(currentLocation.latitude, currentLocation.longitude) ||
    !isValidLatLng(destinationLat, destinationLng)
  ) {
    return { shouldRecalculate: false, reason: null, offPathDistanceMeters: null };
  }

  // Already at or adjacent to target stop/destination -> no recalculation needed
  const distToDest = haversineDistanceMeters(
    currentLocation.latitude,
    currentLocation.longitude,
    destinationLat,
    destinationLng
  );
  if (distToDest < WALKING_ARRIVAL_SUPPRESS_METERS) {
    return { shouldRecalculate: false, reason: null, offPathDistanceMeters: null };
  }

  // Respect cooldown window to prevent GPS jitter or quota exhaustion
  if (lastFetchTimestampMs > 0 && nowMs - lastFetchTimestampMs < WALKING_RECALC_COOLDOWN_MS) {
    return { shouldRecalculate: false, reason: null, offPathDistanceMeters: null };
  }

  // Ignore minor GPS drift around the previous fetch origin
  if (lastFetchOrigin) {
    const originShift = haversineDistanceMeters(
      currentLocation.latitude,
      currentLocation.longitude,
      lastFetchOrigin.latitude,
      lastFetchOrigin.longitude
    );
    if (originShift < WALKING_MIN_ORIGIN_SHIFT_METERS) {
      return { shouldRecalculate: false, reason: null, offPathDistanceMeters: 0 };
    }
  }

  // Active footpath exists -> recalculate ONLY on meaningful off-path deviation
  if (Array.isArray(activeRouteCoords) && activeRouteCoords.length >= 2) {
    const offPathMeters = distanceFromPointToPolylineMeters(
      currentLocation.latitude,
      currentLocation.longitude,
      activeRouteCoords
    );
    if (offPathMeters >= WALKING_DEVIATION_THRESHOLD_METERS) {
      return {
        shouldRecalculate: true,
        reason: 'path_deviation',
        offPathDistanceMeters: offPathMeters,
      };
    }
    return {
      shouldRecalculate: false,
      reason: null,
      offPathDistanceMeters: offPathMeters,
    };
  }

  // No routed path yet, but passenger moved significantly from initial static coordinate
  if (lastFetchOrigin) {
    const shiftFromStatic = haversineDistanceMeters(
      currentLocation.latitude,
      currentLocation.longitude,
      lastFetchOrigin.latitude,
      lastFetchOrigin.longitude
    );
    if (shiftFromStatic >= WALKING_DEVIATION_THRESHOLD_METERS) {
      return {
        shouldRecalculate: true,
        reason: 'gps_origin_acquired',
        offPathDistanceMeters: shiftFromStatic,
      };
    }
  }

  return { shouldRecalculate: false, reason: null, offPathDistanceMeters: null };
}

export function haversineDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371e3;
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const dPhi = ((lat2 - lat1) * Math.PI) / 180;
  const dLambda = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dPhi / 2) * Math.sin(dPhi / 2) +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLambda / 2) * Math.sin(dLambda / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return Math.round(R * c);
}

/**
 * Estimates Lagos pedestrian walk duration from straight-line distance using a
 * 1.25x urban street detour factor at ~75 m/min (4.5 km/h). Always clearly labeled as an estimate.
 */
export function estimateWalkingMinutesFromMeters(
  distanceMeters: number,
  alreadyStreetDistance: boolean = false
): number {
  if (!Number.isFinite(distanceMeters) || distanceMeters <= 0) return 1;
  const effectiveMeters = alreadyStreetDistance ? distanceMeters : distanceMeters * 1.25;
  return Math.max(1, Math.round(effectiveMeters / 75));
}

export function buildExternalWalkingUrl(
  originLat: number | null | undefined,
  originLng: number | null | undefined,
  destLat: number,
  destLng: number,
  platformOS: string = Platform.OS
): string {
  const hasOrigin =
    typeof originLat === 'number' &&
    typeof originLng === 'number' &&
    isValidLatLng(originLat, originLng);

  if (platformOS === 'ios') {
    if (hasOrigin) {
      return `http://maps.apple.com/?saddr=${originLat},${originLng}&daddr=${destLat},${destLng}&dirflg=w`;
    }
    return `http://maps.apple.com/?daddr=${destLat},${destLng}&dirflg=w`;
  }

  if (platformOS === 'android') {
    if (hasOrigin) {
      return `https://www.google.com/maps/dir/?api=1&origin=${originLat},${originLng}&destination=${destLat},${destLng}&travelmode=walking`;
    }
    return `https://www.google.com/maps/dir/?api=1&destination=${destLat},${destLng}&travelmode=walking`;
  }

  // Web: OpenStreetMap OSRM pedestrian directions (zero API keys, open data)
  if (hasOrigin) {
    return `https://www.openstreetmap.org/directions?engine=fossgis_osrm_foot&route=${originLat}%2C${originLng}%3B${destLat}%2C${destLng}`;
  }
  return `https://www.openstreetmap.org/?mlat=${destLat}&mlon=${destLng}#map=17/${destLat}/${destLng}`;
}

export interface FetchWalkingOptions {
  signal?: AbortSignal;
  client?: { get: typeof apiClient.get };
  platformOS?: string;
}

/**
 * Fetches real road-following pedestrian directions from Rydr's `/routing/walking-path`
 * endpoint (backed by HeiGIT OpenRouteService when configured).
 *
 * Guarantee: If pedestrian routing is unavailable, returns `isRoadRouted: false` with
 * `coordinates: []` (NEVER draws a straight line as walking directions), alongside
 * honest distance/time estimates and a working external walking-directions link.
 */
export async function fetchWalkingDirections(
  originLat: number,
  originLng: number,
  destLat: number,
  destLng: number,
  options: FetchWalkingOptions = {}
): Promise<WalkingDirectionsResult> {
  const straightMeters = haversineDistanceMeters(originLat, originLng, destLat, destLng);
  const estMinutes = estimateWalkingMinutesFromMeters(straightMeters, false);
  const externalUrl = buildExternalWalkingUrl(
    originLat,
    originLng,
    destLat,
    destLng,
    options.platformOS ?? Platform.OS
  );

  const fallbackResult = (notice: string): WalkingDirectionsResult => ({
    available: false,
    isRoadRouted: false,
    provider: null,
    providerLabel: null,
    fallbackUsed: false,
    cached: false,
    routeOriginLabel: 'estimated_fallback',
    coordinates: [],
    distanceMeters: straightMeters,
    estimatedMinutes: estMinutes,
    steps: [],
    attribution: null,
    fallbackNotice: notice,
    externalDirectionsUrl: externalUrl,
  });

  if (!isValidLatLng(originLat, originLng) || !isValidLatLng(destLat, destLng)) {
    return fallbackResult(
      'Current coordinates are unavailable for turn-by-turn walking directions.'
    );
  }

  // No need to call a remote router if passenger is already at the stop (< 35m)
  if (straightMeters < 35) {
    return {
      available: true,
      isRoadRouted: false,
      provider: null,
      providerLabel: null,
      fallbackUsed: false,
      cached: false,
      routeOriginLabel: 'estimated_fallback',
      coordinates: [],
      distanceMeters: straightMeters,
      estimatedMinutes: 1,
      steps: [],
      attribution: null,
      fallbackNotice: null,
      externalDirectionsUrl: externalUrl,
    };
  }

  const client = options.client ?? apiClient;
  try {
    const response = await client.get('/routing/walking-path', {
      params: {
        origin_lat: originLat,
        origin_lng: originLng,
        dest_lat: destLat,
        dest_lng: destLng,
      },
      timeout: 12000,
      ...(options.signal ? { signal: options.signal } : {}),
    });

    const payload = response.data?.data ?? response.data;
    if (!payload?.available) {
      return fallbackResult(
        'Detailed footpath routing is unavailable right now. Showing estimated walking distance — follow your live location marker or use external maps as a fallback.'
      );
    }

    let coords: [number, number][] = [];
    if (payload.polyline) {
      coords = decodePolyline(payload.polyline);
    } else if (Array.isArray(payload.coordinates)) {
      coords = payload.coordinates
        .filter((pt: any) => Array.isArray(pt) && pt.length >= 2 && isValidLatLng(Number(pt[0]), Number(pt[1])))
        .map((pt: any) => [Number(pt[0]), Number(pt[1])] as [number, number]);
    }

    if (coords.length < 2) {
      return fallbackResult(
        'Detailed footpath geometry could not be loaded. Showing estimated walking distance — follow your live GPS marker or open external maps as a fallback.'
      );
    }

    const routedDistance =
      typeof payload.distance_meters === 'number' && payload.distance_meters > 0
        ? Math.round(payload.distance_meters)
        : straightMeters;
    const routedDuration =
      typeof payload.duration_minutes === 'number' && payload.duration_minutes > 0
        ? Math.round(payload.duration_minutes)
        : estimateWalkingMinutesFromMeters(routedDistance, true);

    const steps: WalkingTurnStep[] = Array.isArray(payload.steps)
      ? payload.steps.map((s: any) => ({
          instruction: String(s.instruction || ''),
          distanceMeters: Math.round(Number(s.distance_meters || 0)),
          durationSeconds: Math.round(Number(s.duration_seconds || 0)),
          lat: typeof s.lat === 'number' ? s.lat : null,
          lng: typeof s.lng === 'number' ? s.lng : null,
          streetName: s.street_name ? String(s.street_name) : null,
          maneuverType: s.maneuver_type ? String(s.maneuver_type) : null,
        }))
      : [];

    const providerId = payload.provider || 'openrouteservice_heigit';
    const providerLabel =
      payload.provider_label ||
      (providerId === 'openrouteservice_heigit'
        ? 'OpenRouteService (HeiGIT)'
        : providerId === 'osrm_foot_osm'
          ? payload.fallback_used
            ? 'OSRM Foot (Fallback)'
            : 'OSRM Foot (OSM)'
          : null);

    return {
      available: true,
      isRoadRouted: true,
      provider: providerId,
      providerLabel,
      fallbackUsed: Boolean(payload.fallback_used),
      cached: Boolean(payload.cached),
      routeOriginLabel: 'pedestrian_route',
      coordinates: coords,
      distanceMeters: routedDistance,
      estimatedMinutes: routedDuration,
      steps,
      attribution: payload.attribution || '© OpenStreetMap contributors',
      fallbackNotice: null,
      externalDirectionsUrl: externalUrl,
    };
  } catch {
    return fallbackResult(
      'Detailed footpath routing is unavailable right now. Showing estimated walking distance — follow your live location dot or open external maps as a fallback.'
    );
  }
}
