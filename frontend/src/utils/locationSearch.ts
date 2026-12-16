import { apiClient } from '../api/client';
import type {
  AddressComponents,
  LocationCategory,
  LocationConfidence,
  LocationPrecision,
  SearchResult,
} from '../store/useSearchStore';

export interface PlannerLocation {
  id: string;
  name: string;
  subtitle: string;
  latitude: number;
  longitude: number;
  category: LocationCategory;
  categoryLabel: string;
  precision: LocationPrecision;
  precisionNote?: string | null;
  isExact?: boolean;
  confidence?: LocationConfidence;
  needsPinConfirmation?: boolean;
  spellingCorrected?: boolean;
  provider?: string | null;
  providerId?: string | null;
  attribution?: string | null;
  addressComponents?: AddressComponents | null;
  isTransitStop: boolean;
  busStopId: string | null;
  source: 'gps' | 'search' | 'map_pin' | 'saved' | 'recent' | 'nearby_stop';
}

export const CATEGORY_LABELS: Record<LocationCategory, string> = {
  entrance: 'Entrance / Gate',
  address: 'Address',
  street: 'Street',
  neighbourhood: 'Neighbourhood',
  landmark: 'Landmark',
  place: 'Place',
  bus_stop: 'Bus stop',
  bus_terminal: 'Bus terminal',
  saved: 'Saved place',
  manual_pin: 'Map pin',
};

export interface CategoryBadgeMeta {
  code: string;
  label: string;
  tone: 'primary' | 'secondary' | 'info' | 'neutral';
}

export function normalizeCategory(rawCategory?: string | null, rawType?: string | null): LocationCategory {
  const c = (rawCategory || '').trim().toLowerCase();
  if (
    c === 'entrance' ||
    c === 'address' ||
    c === 'street' ||
    c === 'neighbourhood' ||
    c === 'landmark' ||
    c === 'place' ||
    c === 'bus_stop' ||
    c === 'bus_terminal' ||
    c === 'saved' ||
    c === 'manual_pin'
  ) {
    return c;
  }

  const t = (rawType || '').trim().toLowerCase();
  if (t.includes('map pin') || t.includes('manual pin')) return 'manual_pin';
  if (t.includes('entrance') || t.includes('gate')) return 'entrance';
  if (t.includes('terminal')) return 'bus_terminal';
  if (t.includes('bus stop') || t === 'stop') return 'bus_stop';
  if (t.includes('saved')) return 'saved';
  if (t.includes('street') || t.includes('road')) return 'street';
  if (t.includes('neighbour') || t.includes('neighbor') || t.includes('area')) return 'neighbourhood';
  if (t.includes('landmark')) return 'landmark';
  if (t.includes('address')) return 'address';
  return 'place';
}

export function normalizePrecision(
  rawPrecision?: string | null,
  category?: LocationCategory
): LocationPrecision {
  const p = (rawPrecision || '').trim().toLowerCase();
  if (
    p === 'entrance' ||
    p === 'building' ||
    p === 'street' ||
    p === 'neighbourhood' ||
    p === 'area_centroid' ||
    p === 'bus_stop' ||
    p === 'manual_pin'
  ) {
    return p;
  }
  if (category === 'manual_pin') return 'manual_pin';
  if (category === 'entrance') return 'entrance';
  if (category === 'bus_stop' || category === 'bus_terminal') return 'bus_stop';
  if (category === 'street') return 'street';
  if (category === 'neighbourhood') return 'neighbourhood';
  // Never invent building-level exactness for unknown or unverified precision (e.g. legacy "poi")
  return 'area_centroid';
}

export function isApproximatePrecision(precision?: string | null): boolean {
  return (
    precision !== 'entrance' &&
    precision !== 'building' &&
    precision !== 'bus_stop' &&
    precision !== 'manual_pin'
  );
}

/**
 * True ONLY for a mapped, verified entrance/gate, building, or transit stop.
 * Returns false for manual_pin (passenger-placed), street, neighbourhood, and area_centroid.
 */
export function isExactLocation(
  loc?: {
    precision?: string | null;
    is_exact?: boolean;
    isExact?: boolean;
    needs_pin_confirmation?: boolean;
    needsPinConfirmation?: boolean;
    spelling_corrected?: boolean;
    spellingCorrected?: boolean;
  } | null
): boolean {
  if (!loc) return false;
  if (loc.precision === 'manual_pin') return false;
  if (loc.is_exact === false || loc.isExact === false) return false;
  if (loc.needs_pin_confirmation === true || loc.needsPinConfirmation === true) return false;
  if (loc.spelling_corrected === true || loc.spellingCorrected === true) return false;
  if (isApproximatePrecision(loc.precision)) return false;
  if (loc.is_exact === true || loc.isExact === true) return true;
  return loc.precision === 'entrance' || loc.precision === 'building' || loc.precision === 'bus_stop';
}

export function needsPinConfirmation(
  loc?: {
    precision?: string | null;
    is_exact?: boolean;
    isExact?: boolean;
    needs_pin_confirmation?: boolean;
    needsPinConfirmation?: boolean;
    spelling_corrected?: boolean;
    spellingCorrected?: boolean;
  } | null
): boolean {
  if (!loc) return true;
  // A passenger-placed manual_pin has already been explicitly positioned on the map
  if (loc.precision === 'manual_pin') return false;
  if (loc.needs_pin_confirmation === true || loc.needsPinConfirmation === true) return true;
  return !isExactLocation(loc);
}

export function getPrecisionLabel(precision?: string | null, isExact?: boolean): string {
  switch (precision) {
    case 'entrance':
      return isExact === false ? 'Approximate entrance' : 'Mapped entrance / gate';
    case 'manual_pin':
      return 'Manual map pin';
    case 'building':
      return isExact === false ? 'Approximate building' : 'Building match';
    case 'bus_stop':
      return 'Transit stop';
    case 'street':
      return 'Street-level match';
    case 'neighbourhood':
      return 'Estate / Neighbourhood area';
    case 'area_centroid':
      return 'Approximate area';
    default:
      return 'Approximate location';
  }
}

export function getCategoryBadgeMeta(
  category: LocationCategory | string | undefined,
  isRecent: boolean = false
): CategoryBadgeMeta {
  if (isRecent) {
    return { code: 'REC', label: 'Recent', tone: 'neutral' };
  }
  const cat = normalizeCategory(category);
  switch (cat) {
    case 'entrance':
      return { code: 'GATE', label: 'Mapped entrance', tone: 'primary' };
    case 'manual_pin':
      return { code: 'PIN', label: 'Map pin', tone: 'info' };
    case 'address':
      return { code: 'BLDG', label: 'Building', tone: 'primary' };
    case 'street':
      return { code: 'RD', label: 'Street', tone: 'info' };
    case 'neighbourhood':
      return { code: 'AREA', label: 'Neighbourhood', tone: 'neutral' };
    case 'landmark':
      return { code: 'LMK', label: 'Landmark', tone: 'secondary' };
    case 'bus_terminal':
      return { code: 'TERM', label: 'Bus terminal', tone: 'primary' };
    case 'bus_stop':
      return { code: 'STOP', label: 'Bus stop', tone: 'primary' };
    case 'saved':
      return { code: 'SAV', label: 'Saved place', tone: 'secondary' };
    default:
      return { code: 'PLC', label: 'Place', tone: 'info' };
  }
}

/**
 * Normalizes both enriched backend SearchResult payloads and legacy staging payloads
 * so the search UI always renders structured categories, subtitles, and stop flags cleanly.
 */
export function normalizeSearchResult(raw: any): SearchResult {
  const category = normalizeCategory(raw?.category, raw?.type);
  const categoryLabel = raw?.category_label || CATEGORY_LABELS[category];
  const isTransitStop =
    typeof raw?.is_transit_stop === 'boolean'
      ? raw.is_transit_stop
      : (category === 'bus_stop' || category === 'bus_terminal') &&
        typeof raw?.id === 'string' &&
        !raw.id.startsWith('photon:') &&
        !raw.id.startsWith('ors:') &&
        !raw.id.startsWith('pin:');
  const busStopId = raw?.bus_stop_id ?? (isTransitStop ? raw?.id || null : null);
  const precision = normalizePrecision(raw?.precision, category);
  const spellingCorrected = Boolean(raw?.spelling_corrected);
  const derivedExact =
    precision === 'manual_pin'
      ? false
      : typeof raw?.is_exact === 'boolean'
        ? raw.is_exact && !isApproximatePrecision(precision) && !spellingCorrected
        : !isApproximatePrecision(precision) && !spellingCorrected;
  const derivedNeedsPin =
    precision === 'manual_pin'
      ? false
      : typeof raw?.needs_pin_confirmation === 'boolean'
        ? raw.needs_pin_confirmation || !derivedExact
        : !derivedExact;
  const rawConf = String(raw?.confidence || '').toLowerCase();
  const confidence: LocationConfidence =
    rawConf === 'high' || rawConf === 'medium' || rawConf === 'low'
      ? (rawConf as LocationConfidence)
      : derivedExact
        ? 'high'
        : precision === 'manual_pin' || precision === 'street'
          ? 'medium'
          : 'low';

  return {
    id: String(raw?.id || `${raw?.latitude ?? 0},${raw?.longitude ?? 0}`),
    name: String(raw?.name || 'Unknown location'),
    type: String(raw?.type || categoryLabel),
    latitude: Number(raw?.latitude ?? 0),
    longitude: Number(raw?.longitude ?? 0),
    relevance_score: typeof raw?.relevance_score === 'number' ? raw.relevance_score : 0,
    subtitle: raw?.subtitle ?? null,
    category,
    category_label: categoryLabel,
    precision,
    precision_note: raw?.precision_note ?? null,
    is_exact: derivedExact,
    confidence,
    needs_pin_confirmation: derivedNeedsPin,
    spelling_corrected: spellingCorrected,
    provider: raw?.provider ?? (isTransitStop ? 'rydr_transit' : 'photon_osm'),
    provider_id: raw?.provider_id ?? raw?.id ?? null,
    attribution: raw?.attribution ?? null,
    address_components: raw?.address_components ?? null,
    is_transit_stop: isTransitStop,
    bus_stop_id: busStopId,
    isDemoData: Boolean(raw?.isDemoData),
    service_area_status:
      typeof raw?.service_area_status === 'string' ? raw.service_area_status : 'valid',
  };
}

export function formatResultSecondaryLine(result: SearchResult): string {
  const catLabel = result.category_label || CATEGORY_LABELS[normalizeCategory(result.category, result.type)];
  const sub = (result.subtitle || '').trim();
  if (!sub) {
    return `${catLabel} · Lagos`;
  }
  if (sub.toLowerCase().startsWith(catLabel.toLowerCase())) {
    return sub;
  }
  return `${catLabel} · ${sub}`;
}

export function searchResultToPlannerLocation(
  result: SearchResult,
  source: PlannerLocation['source'] = 'search'
): PlannerLocation {
  const normalized = normalizeSearchResult(result);
  const category = normalizeCategory(normalized.category, normalized.type);
  const precision = normalizePrecision(normalized.precision, category);
  const isTransit = Boolean(normalized.is_transit_stop && normalized.bus_stop_id);

  return {
    id: normalized.id,
    name: normalized.name,
    subtitle: normalized.subtitle || formatResultSecondaryLine(normalized),
    latitude: normalized.latitude,
    longitude: normalized.longitude,
    category,
    categoryLabel: normalized.category_label || CATEGORY_LABELS[category],
    precision,
    precisionNote: normalized.precision_note ?? null,
    isExact: normalized.is_exact,
    confidence: normalized.confidence as LocationConfidence | undefined,
    needsPinConfirmation: normalized.needs_pin_confirmation,
    spellingCorrected: normalized.spelling_corrected,
    provider: normalized.provider ?? null,
    providerId: normalized.provider_id ?? normalized.id,
    attribution: normalized.attribution ?? null,
    addressComponents: normalized.address_components ?? null,
    isTransitStop: isTransit,
    busStopId: isTransit ? normalized.bus_stop_id ?? null : null,
    source,
  };
}

export function formatDistanceMeters(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '';
  if (meters < 1000) {
    return `${Math.max(10, Math.round(meters / 10) * 10)} m`;
  }
  return `${(meters / 1000).toFixed(1)} km`;
}

export type ApiErrorKind =
  | 'canceled'
  | 'device_offline'
  | 'request_timeout'
  | 'service_unreachable'
  | 'gateway_unavailable'
  | 'server_error'
  | 'rate_limited'
  | 'auth_required'
  | 'client_error';

export interface ClassifiedApiError {
  kind: ApiErrorKind;
  isOffline: boolean;
  httpStatus?: number;
  retryable: boolean;
}

/**
 * Classifies Axios / HTTP / transport failures without automatically blaming the
 * passenger's internet connection when a backend, gateway, timeout, or CORS error occurs.
 * Only reports `isOffline: true` when offline state is positively indicated (e.g.
 * `navigator.onLine === false`) and no HTTP response was received.
 */
export function classifyApiRequestError(error: any): ClassifiedApiError {
  if (!error) {
    return { kind: 'service_unreachable', isOffline: false, retryable: true };
  }
  if (
    error.code === 'ERR_CANCELED' ||
    error.name === 'CanceledError' ||
    error.name === 'AbortError' ||
    Boolean(error.__CANCEL__)
  ) {
    return { kind: 'canceled', isOffline: false, retryable: false };
  }

  const status = error?.response?.status;
  if (typeof status === 'number') {
    if (status === 401 || status === 403) {
      return { kind: 'auth_required', isOffline: false, httpStatus: status, retryable: false };
    }
    if (status === 429) {
      return { kind: 'rate_limited', isOffline: false, httpStatus: status, retryable: true };
    }
    if (status === 502 || status === 503 || status === 504) {
      return { kind: 'gateway_unavailable', isOffline: false, httpStatus: status, retryable: true };
    }
    if (status >= 500) {
      return { kind: 'server_error', isOffline: false, httpStatus: status, retryable: true };
    }
    return { kind: 'client_error', isOffline: false, httpStatus: status, retryable: false };
  }

  const code = String(error.code || '');
  const msg = String(error.message || '');
  if (code === 'ECONNABORTED' || code === 'ETIMEDOUT' || /timeout/i.test(msg)) {
    return { kind: 'request_timeout', isOffline: false, retryable: true };
  }

  if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
    if (navigator.onLine === false) {
      return { kind: 'device_offline', isOffline: true, retryable: true };
    }
    // Browser reports online: ERR_NETWORK without HTTP response typically indicates
    // a backend/CORS/gateway failure or DNS/TLS issue, not an offline device.
    return { kind: 'service_unreachable', isOffline: false, retryable: true };
  }

  // Native or environments without navigator.onLine: do NOT automatically label an
  // unconfirmed transport failure as "No internet connection" when the server may be down.
  return { kind: 'service_unreachable', isOffline: false, retryable: true };
}

export function isLikelyNetworkOfflineError(error: any): boolean {
  return classifyApiRequestError(error).isOffline;
}

export const GPS_ORIGIN_MAX_SNAP_METERS = 150;

function haversineDistanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

export interface ResolvedRoutingOrigin {
  stopId: string | null;
  name: string;
  lat: number;
  lng: number;
}

/**
 * Resolves the initial routing origin while preserving real passenger GPS coordinates
 * whenever the passenger is farther than GPS_ORIGIN_MAX_SNAP_METERS (150m) from a stop,
 * preventing legacy or coarse stop-snapping from hiding first-mile walking legs.
 */
export function resolveInitialOriginForRouting(input: {
  rawOrigin?: any;
  originSource?: 'gps' | 'manual' | 'cached' | null;
  passengerStartCoords?: { latitude: number; longitude: number } | null;
}): ResolvedRoutingOrigin {
  const { rawOrigin, originSource, passengerStartCoords } = input;
  const hasRawCoords =
    Boolean(rawOrigin) &&
    typeof rawOrigin?.latitude === 'number' &&
    Number.isFinite(rawOrigin.latitude) &&
    typeof rawOrigin?.longitude === 'number' &&
    Number.isFinite(rawOrigin.longitude);
  const hasGpsCoords =
    Boolean(passengerStartCoords) &&
    typeof passengerStartCoords?.latitude === 'number' &&
    Number.isFinite(passengerStartCoords.latitude) &&
    typeof passengerStartCoords?.longitude === 'number' &&
    Number.isFinite(passengerStartCoords.longitude);

  if (originSource === 'gps' && hasGpsCoords && passengerStartCoords) {
    const reportedDist =
      typeof rawOrigin?.distance_to_bus_stop === 'number' &&
      Number.isFinite(rawOrigin.distance_to_bus_stop)
        ? rawOrigin.distance_to_bus_stop
        : hasRawCoords
          ? haversineDistanceMeters(
              passengerStartCoords.latitude,
              passengerStartCoords.longitude,
              rawOrigin.latitude,
              rawOrigin.longitude
            )
          : Infinity;
    const isGenuineAtStopSnap =
      Boolean(rawOrigin?.snapped || rawOrigin?.type === 'Bus Stop') &&
      Boolean(rawOrigin?.bus_stop_id || rawOrigin?.id) &&
      reportedDist <= GPS_ORIGIN_MAX_SNAP_METERS;

    if (!isGenuineAtStopSnap) {
      const displayName =
        rawOrigin?.snapped && rawOrigin?.name
          ? `Current location (near ${rawOrigin.name})`
          : rawOrigin?.name && !/^Location near /i.test(String(rawOrigin.name))
            ? String(rawOrigin.name)
            : 'Current location';
      return {
        stopId: null,
        name: displayName,
        lat: passengerStartCoords.latitude,
        lng: passengerStartCoords.longitude,
      };
    }
  }

  if (!hasRawCoords) {
    return {
      stopId: 'lag-ikeja',
      name: rawOrigin?.name || 'Ikeja Bus Terminal',
      lat: 6.6018,
      lng: 3.3515,
    };
  }

  const isStop = Boolean(rawOrigin.snapped || rawOrigin.type === 'Bus Stop');
  return {
    stopId: isStop ? rawOrigin.bus_stop_id || rawOrigin.id || null : null,
    name: rawOrigin.name || 'Starting location',
    lat: rawOrigin.latitude,
    lng: rawOrigin.longitude,
  };
}

export interface ReverseGeocodeResult {
  location: SearchResult;
  providerStatus: string;
  attribution: string | null;
  /** Backend-authoritative Lagos service-area verdict (false => cannot be confirmed as a journey endpoint). */
  inServiceArea: boolean;
  serviceAreaMessage: string | null;
}

export async function reverseGeocodeCoordinate(
  lat: number,
  lng: number,
  signal?: AbortSignal
): Promise<ReverseGeocodeResult> {
  try {
    const resp = await apiClient.get('/search/reverse', {
      params: { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) },
      signal,
    });
    const payload = resp.data?.data;
    if (payload?.location) {
      return {
        location: normalizeSearchResult({
          ...payload.location,
          latitude: lat,
          longitude: lng,
        }),
        providerStatus: payload.provider_status || 'ok',
        attribution: payload.attribution || payload.location.attribution || null,
        inServiceArea: payload.in_service_area !== false,
        serviceAreaMessage: payload.service_area_message || null,
      };
    }
  } catch (err: any) {
    if (err?.name === 'AbortError' || err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') {
      throw err;
    }
  }

  return {
    location: normalizeSearchResult({
      id: `pin:${lat.toFixed(5)},${lng.toFixed(5)}`,
      name: 'Pinned location',
      type: 'Location',
      subtitle: `${lat.toFixed(5)}, ${lng.toFixed(5)} · Lagos`,
      latitude: lat,
      longitude: lng,
      category: 'place',
      category_label: 'Map pin',
      precision: 'area_centroid',
      precision_note: 'Address details unavailable for this point — confirm the pin visually on the map.',
      is_exact: false,
      confidence: 'low',
      needs_pin_confirmation: true,
      provider: 'map_pin',
      is_transit_stop: false,
      bus_stop_id: null,
    }),
    providerStatus: 'unavailable',
    attribution: null,
    inServiceArea: true,
    serviceAreaMessage: null,
  };
}

export interface NearbyTransitStopOption {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  distanceMeters: number;
  walkTimeMinutes: number;
  isTerminal: boolean;
  hasTransitRoutes: boolean;
  modes: string[];
}

export interface ResolveAddressOutcome {
  resolved: SearchResult | null;
  alternatives: SearchResult[];
  nearbyStops: NearbyTransitStopOption[];
  provider: string;
  providerStatus: string;
  providerMessage: string | null;
  resolutionNote: string | null;
  matchedQuery: string | null;
  housenumberRequested: string | null;
  housenumberMatched: boolean | null;
  spellingCorrected: boolean | null;
  attribution: string | null;
  offline: boolean;
  errorKind?: ApiErrorKind;
  /** Backend-authoritative: valid | outside_service_area | unresolved | invalid_coordinates */
  serviceAreaStatus: string;
  serviceAreaMessage: string | null;
}

export async function resolveTypedAddressQuery(
  query: string,
  biasCoords?: { latitude: number; longitude: number } | null,
  signal?: AbortSignal
): Promise<ResolveAddressOutcome> {
  const cleaned = (query || '').trim();
  if (!cleaned) {
    return {
      resolved: null,
      alternatives: [],
      nearbyStops: [],
      provider: 'local_only',
      providerStatus: 'ok',
      providerMessage: null,
      resolutionNote: 'Enter an address, street, estate, landmark, or bus stop.',
      matchedQuery: null,
      housenumberRequested: null,
      housenumberMatched: null,
      spellingCorrected: null,
      attribution: null,
      offline: false,
      serviceAreaStatus: 'unresolved',
      serviceAreaMessage: null,
    };
  }

  try {
    const params: Record<string, string | number> = { q: cleaned };
    if (biasCoords && Number.isFinite(biasCoords.latitude) && Number.isFinite(biasCoords.longitude)) {
      params.lat = Number(biasCoords.latitude.toFixed(5));
      params.lng = Number(biasCoords.longitude.toFixed(5));
    }
    const resp = await apiClient.get('/search/resolve', { params, signal });
    const data = resp.data?.data || {};
    const resolved = data.resolved ? normalizeSearchResult(data.resolved) : null;
    if (resolved && data.resolution_note && !resolved.precision_note) {
      resolved.precision_note = data.resolution_note;
    }
    const alternatives = Array.isArray(data.alternatives)
      ? data.alternatives.map(normalizeSearchResult)
      : [];
    const nearbyStops: NearbyTransitStopOption[] = Array.isArray(data.nearby_stops)
      ? data.nearby_stops.map((s: any) => ({
          id: String(s.id),
          name: String(s.name || 'Nearby stop'),
          latitude: Number(s.latitude),
          longitude: Number(s.longitude),
          distanceMeters: Number(s.distance_meters || 0),
          walkTimeMinutes: Number(s.walk_time_minutes || 0),
          isTerminal: Boolean(s.is_terminal),
          hasTransitRoutes: s.has_transit_routes !== false,
          modes: Array.isArray(s.modes) ? s.modes.map(String) : [],
        }))
      : [];
    return {
      resolved,
      alternatives,
      nearbyStops,
      provider: String(data.provider || 'photon_osm'),
      providerStatus: String(data.provider_status || 'ok'),
      providerMessage: data.provider_message || null,
      resolutionNote: data.resolution_note || null,
      matchedQuery: data.matched_query || null,
      housenumberRequested: data.housenumber_requested || null,
      housenumberMatched:
        typeof data.housenumber_matched === 'boolean' ? data.housenumber_matched : null,
      spellingCorrected:
        typeof data.spelling_corrected === 'boolean' ? data.spelling_corrected : null,
      attribution: data.attribution || resolved?.attribution || null,
      offline: false,
      serviceAreaStatus: String(data.service_area_status || (resolved ? 'valid' : 'unresolved')),
      serviceAreaMessage: data.service_area_message || null,
    };
  } catch (err: any) {
    const classified = classifyApiRequestError(err);
    if (classified.kind === 'canceled') {
      throw err;
    }
    let providerStatus = 'unavailable';
    let resolutionNote =
      'Address resolution service is temporarily unavailable. Try again or pick a location on the map.';
    if (classified.kind === 'device_offline') {
      providerStatus = 'offline';
      resolutionNote =
        'No internet connection. Connect to resolve this address or drop a pin on the map.';
    } else if (classified.kind === 'rate_limited') {
      providerStatus = 'rate_limited';
      resolutionNote =
        'Too many address lookups right now. Wait a moment and try again, or pick a location on the map.';
    } else if (classified.kind === 'request_timeout') {
      resolutionNote =
        'Address resolution timed out before the server responded. Try again or drop a pin on the map.';
    } else if (classified.kind === 'server_error' || classified.kind === 'gateway_unavailable') {
      resolutionNote =
        'Rydr hit a temporary server error while resolving this address. Try again or pick a location on the map.';
    } else if (classified.kind === 'service_unreachable') {
      resolutionNote =
        'Could not reach the Rydr address service right now. Try again shortly or pick a location on the map.';
    } else if (classified.kind === 'client_error') {
      resolutionNote =
        'Could not process that address query. Try entering the street and area, or pick a location on the map.';
    }
    return {
      resolved: null,
      alternatives: [],
      nearbyStops: [],
      provider: 'unavailable',
      providerStatus,
      providerMessage: null,
      resolutionNote,
      matchedQuery: null,
      housenumberRequested: null,
      housenumberMatched: null,
      spellingCorrected: null,
      attribution: null,
      offline: classified.isOffline,
      errorKind: classified.kind,
      serviceAreaStatus: 'unresolved',
      serviceAreaMessage: null,
    };
  }
}

export type GpsPermissionUiState = 'checking' | 'granted' | 'prompt' | 'denied' | 'unavailable';

export type GpsBannerStateKind =
  | 'granted_acquired'
  | 'approximate_acquired'
  | 'acquiring'
  | 'granted_unavailable'
  | 'denied';

export interface GpsBannerState {
  kind: GpsBannerStateKind;
  originPlaceholder: string;
  showPermissionWarning: boolean;
  permissionWarningText: string | null;
  statusWarningText: string | null;
  nearbyEmptyText: string;
}

export interface ResolveGpsBannerInput {
  permissionState: GpsPermissionUiState;
  gpsStatus: string;
  coords: { latitude: number; longitude: number; accuracy?: number | null } | null;
  originName?: string | null;
  errorMessage?: string | null;
}

/**
 * Single source of truth for dashboard GPS UI state. Guarantees we NEVER render
 * "Current location (GPS ready)" at the same time as "Location permission isn't enabled."
 */
export function resolveGpsBannerState(input: ResolveGpsBannerInput): GpsBannerState {
  const { permissionState, gpsStatus, coords, originName, errorMessage } = input;
  const hasValidCoords =
    coords !== null &&
    coords !== undefined &&
    Number.isFinite(coords.latitude) &&
    Number.isFinite(coords.longitude);

  const isPermissionError = Boolean(errorMessage && /permission|denied/i.test(errorMessage));
  const isExplicitlyDenied = gpsStatus === 'DENIED' || (!hasValidCoords && permissionState === 'denied');
  const isFreshSignalFailure = gpsStatus === 'UNAVAILABLE' || gpsStatus === 'TIMEOUT';

  if (isExplicitlyDenied) {
    return {
      kind: 'denied',
      originPlaceholder: 'Enter starting address or stop',
      showPermissionWarning: true,
      permissionWarningText:
        "Location permission isn't enabled. Type any starting address above or pick one on the map.",
      statusWarningText: errorMessage && !isPermissionError ? errorMessage : null,
      nearbyEmptyText:
        'Location access is off. Enable location in your browser or device settings to see nearby transit stops, or enter any starting address above.',
    };
  }

  if (isFreshSignalFailure) {
    return {
      kind: 'granted_unavailable',
      originPlaceholder: 'Current location or address',
      showPermissionWarning: false,
      permissionWarningText: null,
      statusWarningText:
        errorMessage && !isPermissionError
          ? errorMessage
          : 'GPS signal is temporarily unavailable. Type any starting address above or pick one on the map.',
      nearbyEmptyText: 'Share your location to see nearby Lagos transit stops and connected routes.',
    };
  }

  if (hasValidCoords && coords) {
    const accuracy =
      typeof coords.accuracy === 'number' && Number.isFinite(coords.accuracy) && coords.accuracy > 0
        ? Math.round(coords.accuracy)
        : null;
    const isApproximate = accuracy !== null && accuracy > 100;
    const snapNotice =
      gpsStatus === 'ERROR' && errorMessage && !isPermissionError ? errorMessage : null;

    if (isApproximate) {
      return {
        kind: 'approximate_acquired',
        originPlaceholder: originName
          ? `Current location (${originName})`
          : 'Current location (approximate GPS)',
        showPermissionWarning: false,
        permissionWarningText: null,
        statusWarningText:
          snapNotice ||
          `Approximate GPS accuracy (±${accuracy} m). Confirm or adjust your starting pin on the map if needed.`,
        nearbyEmptyText: 'Share your location to see nearby Lagos transit stops and connected routes.',
      };
    }

    return {
      kind: 'granted_acquired',
      originPlaceholder: originName
        ? `Current location (${originName})`
        : 'Current location (GPS ready)',
      showPermissionWarning: false,
      permissionWarningText: null,
      statusWarningText: snapNotice,
      nearbyEmptyText: 'Share your location to see nearby Lagos transit stops and connected routes.',
    };
  }

  if (gpsStatus === 'ACQUIRING' || gpsStatus === 'RESOLVING' || permissionState === 'checking') {
    return {
      kind: 'acquiring',
      originPlaceholder: 'Checking current location...',
      showPermissionWarning: false,
      permissionWarningText: null,
      statusWarningText: null,
      nearbyEmptyText: 'Checking your location for nearby Lagos transit stops...',
    };
  }

  return {
    kind: 'granted_unavailable',
    originPlaceholder: 'Current location or address',
    showPermissionWarning: false,
    permissionWarningText: null,
    statusWarningText:
      errorMessage && !isPermissionError
        ? errorMessage
        : permissionState === 'unavailable'
          ? 'GPS signal is temporarily unavailable. Type any starting address above or pick one on the map.'
          : null,
    nearbyEmptyText: 'Share your location to see nearby Lagos transit stops and connected routes.',
  };
}
