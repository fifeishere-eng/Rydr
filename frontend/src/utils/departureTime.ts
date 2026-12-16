import { DepartureTimeMode, RouteFailureReason } from '../types/routing';

export const LAGOS_UTC_OFFSET_MINUTES = 60; // Africa/Lagos is UTC+1 (no DST)

export interface LagosClockParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number; // 0-59
  totalMinutes: number;
}

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

/**
 * Extracts wall-clock date/time components in Africa/Lagos (WAT, UTC+1) regardless of the
 * user's browser or device timezone.
 */
export function getLagosClockParts(date: Date): LagosClockParts {
  const shifted = new Date(date.getTime() + LAGOS_UTC_OFFSET_MINUTES * 60000);
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour,
    minute,
    totalMinutes: hour * 60 + minute,
  };
}

/**
 * Formats a Date as an explicit Africa/Lagos (+01:00) ISO-8601 string so both current and
 * updated Rydr backend deployments evaluate operating hours in Lagos local time.
 */
export function formatLagosIsoTimestamp(date: Date): string {
  const p = getLagosClockParts(date);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}T${pad2(p.hour)}:${pad2(p.minute)}:00+01:00`;
}

/**
 * Constructs a Date corresponding to a specific Lagos (UTC+1) calendar date & wall-clock time.
 */
export function buildLagosDate(
  year: number,
  month: number,
  day: number,
  hour24: number,
  minute: number
): Date {
  const utcMs =
    Date.UTC(year, month - 1, day, hour24, minute, 0, 0) - LAGOS_UTC_OFFSET_MINUTES * 60000;
  return new Date(utcMs);
}

/**
 * Constructs a Date at `hour24:minute` (Lagos WAT) on the same Lagos calendar day as `baseDate`
 * (optionally shifted by `dayOffset`).
 */
export function createLagosDateAtTime(
  hour24: number,
  minute: number,
  dayOffset: number = 0,
  baseDate: Date = new Date()
): Date {
  const base = getLagosClockParts(baseDate);
  const shiftedDay = new Date(Date.UTC(base.year, base.month - 1, base.day + dayOffset));
  return buildLagosDate(
    shiftedDay.getUTCFullYear(),
    shiftedDay.getUTCMonth() + 1,
    shiftedDay.getUTCDate(),
    hour24,
    minute
  );
}

/**
 * Returns true if the requested Lagos wall-clock time is within the core curated Lagos
 * transit window (05:30 - 21:30 WAT, when all corridors operate). Outside 05:00 - 22:00 WAT,
 * multiple major Lagos corridors (BRT, Danfo, Keke, Ferry) are closed for the night.
 */
export function isOutsidePrimaryLagosServiceHours(date: Date): boolean {
  const { totalMinutes } = getLagosClockParts(date);
  // Curated corridors close between 21:30 and 23:30 and reopen between 05:00 and 06:00 WAT.
  return totalMinutes < 5 * 60 + 30 || totalMinutes >= 21 * 60 + 30;
}

export function formatClock12h(hour24: number, minute: number): string {
  const period = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour12}:${pad2(minute)} ${period}`;
}

const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

export function formatLagosDateLabel(date: Date, referenceNow: Date = new Date()): string {
  const target = getLagosClockParts(date);
  const now = getLagosClockParts(referenceNow);

  const targetMid = Date.UTC(target.year, target.month - 1, target.day);
  const nowMid = Date.UTC(now.year, now.month - 1, now.day);
  const diffDays = Math.round((targetMid - nowMid) / 86400000);

  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Tomorrow';
  const weekday = SHORT_DAYS[new Date(targetMid).getUTCDay()];
  const monthLabel = SHORT_MONTHS[target.month - 1];
  return `${weekday}, ${target.day} ${monthLabel}`;
}

export function formatDepartureSummary(
  mode: DepartureTimeMode,
  date: Date,
  referenceNow: Date = new Date()
): string {
  const p = getLagosClockParts(date);
  const timeStr = formatClock12h(p.hour, p.minute);
  if (mode === 'now') {
    return `Depart Now · ${timeStr}`;
  }
  const dayLabel = formatLagosDateLabel(date, referenceNow);
  return `Depart ${dayLabel} · ${timeStr}`;
}

export function formatDepartureChipLabel(
  mode: DepartureTimeMode,
  date: Date,
  referenceNow: Date = new Date()
): string {
  const p = getLagosClockParts(date);
  const timeStr = formatClock12h(p.hour, p.minute);
  if (mode === 'now') {
    return 'Depart Now';
  }
  const dayLabel = formatLagosDateLabel(date, referenceNow);
  if (dayLabel === 'Today') {
    return timeStr;
  }
  return `${dayLabel}, ${timeStr}`;
}

export function buildRouteRequestKey(params: {
  originStopId?: string | null;
  originLat: number;
  originLng: number;
  destinationId?: string | null;
  destLat?: number | null;
  destLng?: number | null;
  departureTimeIso: string;
  filter: string;
}): string {
  // Normalize timestamp to minute precision so identical requests don't miss deduplication
  const minuteIso = params.departureTimeIso.slice(0, 16);
  const originPart = params.originStopId || `${params.originLat.toFixed(4)},${params.originLng.toFixed(4)}`;
  const destPart =
    params.destinationId ||
    `${params.destLat != null ? params.destLat.toFixed(4) : 'none'},${params.destLng != null ? params.destLng.toFixed(4) : 'none'}`;
  return `${originPart}|${destPart}|${minuteIso}|${params.filter}`;
}

export interface NextServiceWindow {
  date: Date;
  isTomorrow: boolean;
  buttonLabel: string;
  timeLabel: string;
}

/**
 * Computes the next available scheduled departure time using the route's actual
 * schedule metadata (`backendNextIso` or `serviceWindowHint`), without imposing any
 * arbitrary universal cutoff.
 */
export function computeNextServiceWindow(
  requestedDate: Date,
  serviceWindowHint?: string | null,
  backendNextIso?: string | null
): NextServiceWindow {
  const reqParts = getLagosClockParts(requestedDate);
  const reqDayMid = Date.UTC(reqParts.year, reqParts.month - 1, reqParts.day);

  if (backendNextIso) {
    const parsed = new Date(backendNextIso);
    if (!Number.isNaN(parsed.getTime())) {
      const nextParts = getLagosClockParts(parsed);
      const nextDayMid = Date.UTC(nextParts.year, nextParts.month - 1, nextParts.day);
      const isTomorrow = nextDayMid > reqDayMid;
      const timeLabel = formatClock12h(nextParts.hour, nextParts.minute);
      return {
        date: parsed,
        isTomorrow,
        buttonLabel: isTomorrow ? 'Try Tomorrow' : `Try ${timeLabel}`,
        timeLabel,
      };
    }
  }

  // Parse opening time from route's `serviceWindowHint` (e.g. "06:00–21:30 WAT"),
  // falling back to 06:00 WAT (when all curated Lagos corridors have opened).
  let openHour = 6;
  let openMinute = 0;
  const match = (serviceWindowHint || '').match(/(\d{1,2}):(\d{2})/);
  if (match) {
    const h = Number(match[1]);
    const m = Number(match[2]);
    if (Number.isFinite(h) && h >= 0 && h <= 23 && Number.isFinite(m) && m >= 0 && m <= 59) {
      // Ensure multi-corridor feeders (latest opening 06:00) are included when talking to older API
      if (h < 6) {
        openHour = 6;
        openMinute = 0;
      } else {
        openHour = h;
        openMinute = m;
      }
    }
  }

  const openMinutes = openHour * 60 + openMinute;
  const isPreDawn = reqParts.totalMinutes < openMinutes;
  const dayOffset = isPreDawn ? 0 : 1;
  const nextDate = createLagosDateAtTime(openHour, openMinute, dayOffset, requestedDate);
  const timeLabel = formatClock12h(openHour, openMinute);

  return {
    date: nextDate,
    isTomorrow: dayOffset === 1,
    buttonLabel: dayOffset === 1 ? 'Try Tomorrow' : `Try ${timeLabel}`,
    timeLabel,
  };
}

export function classifyEmptyRouteResponse(params: {
  dataSource?: string | null;
  emptyReason?: string | null;
  serviceWindowHint?: string | null;
  serverMessage?: string | null;
  departureIso?: string | null;
}): {
  failureReason: Exclude<
    RouteFailureReason,
    'canceled' | 'network_error' | 'timeout_error' | 'service_unreachable'
  >;
  message: string;
  serviceWindowHint: string | null;
} {
  const { dataSource, emptyReason, serviceWindowHint, serverMessage, departureIso } = params;

  if (dataSource === 'unavailable' || emptyReason === 'graph_unavailable') {
    return {
      failureReason: 'graph_unavailable',
      message:
        serverMessage ||
        'Transit routing data is temporarily unavailable. Please try again shortly.',
      serviceWindowHint: null,
    };
  }

  if (emptyReason === 'outside_service_area') {
    return {
      failureReason: 'outside_service_area',
      message:
        serverMessage ||
        'This location is outside Lagos State. Rydr currently supports journeys within Lagos State only.',
      serviceWindowHint: null,
    };
  }

  if (emptyReason === 'transit_data_unverified') {
    return {
      failureReason: 'transit_data_unverified',
      message:
        serverMessage ||
        'Transit data for this corridor is currently unverified or under review, so Rydr cannot safely recommend a route here yet.',
      serviceWindowHint: null,
    };
  }

  if (emptyReason === 'no_scheduled_service') {
    const hint = serviceWindowHint || '06:00–22:00 WAT';
    return {
      failureReason: 'no_scheduled_service',
      message: `Scheduled services for this route have ended for this time (${hint}).`,
      serviceWindowHint: hint,
    };
  }

  if (emptyReason === 'no_nearby_transit_stop') {
    return {
      failureReason: 'no_nearby_transit_stop',
      message:
        serverMessage ||
        "We found your location, but there isn't a supported nearby transit stop in Rydr's current Lagos network yet.",
      serviceWindowHint: null,
    };
  }

  if (emptyReason === 'no_connecting_route') {
    return {
      failureReason: 'no_connecting_route',
      message:
        serverMessage ||
        'No connecting public transit route currently links these two stops. Try selecting a nearby major hub.',
      serviceWindowHint: null,
    };
  }

  // Backward-compatible classification when talking to an earlier backend deployment that
  // does not yet include `empty_reason` in RouteGenerationResponse.
  const depDate = departureIso ? new Date(departureIso) : new Date();
  const validDate = !Number.isNaN(depDate.getTime()) ? depDate : new Date();
  const mentionsTime = /requested time|operating hours|scheduled|closed/i.test(serverMessage || '');

  if (isOutsidePrimaryLagosServiceHours(validDate) && (mentionsTime || !serverMessage)) {
    return {
      failureReason: 'no_scheduled_service',
      message: 'Scheduled services on this corridor have finished for the day.',
      serviceWindowHint: '06:00–22:00 WAT',
    };
  }

  return {
    failureReason: 'no_connecting_route',
    message:
      serverMessage ||
      'No connecting public transit route currently exists between these selected locations.',
    serviceWindowHint: null,
  };
}

export function isAbortOrCancelError(error: any): boolean {
  if (!error) return false;
  return (
    error.code === 'ERR_CANCELED' ||
    error.name === 'CanceledError' ||
    error.name === 'AbortError' ||
    Boolean(error.__CANCEL__)
  );
}

export function classifyRoutingRequestError(error: any): {
  failureReason: RouteFailureReason;
  message: string;
  httpStatus?: number;
  isOffline?: boolean;
} {
  if (isAbortOrCancelError(error)) {
    return {
      failureReason: 'canceled',
      message: '',
      isOffline: false,
    };
  }

  const status: number | undefined = error?.response?.status;
  if (typeof status === 'number') {
    const serverMsg =
      error?.response?.data?.message ||
      error?.response?.data?.detail ||
      (status >= 500
        ? 'The Rydr routing service encountered a temporary server error. Please try again.'
        : 'The routing request could not be processed for these stops.');
    return {
      failureReason: 'backend_error',
      message: String(serverMsg),
      httpStatus: status,
      isOffline: false,
    };
  }

  const code = String(error?.code || '');
  const msg = String(error?.message || '');
  if (code === 'ECONNABORTED' || code === 'ETIMEDOUT' || /timeout/i.test(msg)) {
    return {
      failureReason: 'timeout_error',
      message: 'The routing request timed out before the server responded. Please try again.',
      isOffline: false,
    };
  }

  if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
    if (navigator.onLine === false) {
      return {
        failureReason: 'network_error',
        message: 'No internet connection. Connect to the internet and try again.',
        isOffline: true,
      };
    }
    // Browser reports online: ERR_NETWORK without HTTP response typically indicates a CORS-less
    // gateway error (e.g. 502/504), DNS/TLS failure, or temporary backend outage — not device offline.
    return {
      failureReason: 'service_unreachable',
      message:
        'The Rydr routing service could not be reached right now due to a temporary server or connection issue. Please try again.',
      isOffline: false,
    };
  }

  // Native / environments where navigator.onLine is unavailable: avoid claiming offline
  // unconditionally when the failure may be a backend outage, DNS issue, or TLS error.
  return {
    failureReason: 'service_unreachable',
    message:
      'Unable to reach the Rydr routing service right now. Please try again in a moment.',
    isOffline: false,
  };
}
