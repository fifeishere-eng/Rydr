import { LocationData } from './LocationTrackingProvider';
import { JourneyObject } from '../../types/routing';
import { NavigationEventBus, NavigationEventType } from './NavigationEventBus';
import { getLegLatLngCoordinates } from '../../components/map/mapTypes';

export enum DeviationSeverity {
  NONE = 'NONE',
  MINOR = 'MINOR',
  MODERATE = 'MODERATE',
  MAJOR = 'MAJOR',
}

export interface DeviationAssessment {
  severity: DeviationSeverity;
  distanceMeters: number;
  isMovingAwayFromTarget: boolean;
  awayMovementReason: string | null;
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371e3;
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const dPhi = ((lat2 - lat1) * Math.PI) / 180;
  const dLambda = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dPhi / 2) * Math.sin(dPhi / 2) +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLambda / 2) * Math.sin(dLambda / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Computes approximate perpendicular distance (meters) from point P to segment A->B
 * using equirectangular projection (accurate to < 0.2% across Lagos city scales).
 */
export function pointToSegmentDistanceMeters(
  pLat: number,
  pLng: number,
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number
): number {
  const refLatRad = (((aLat + bLat) / 2) * Math.PI) / 180;
  const mPerDegLat = 111132;
  const mPerDegLng = 111320 * Math.cos(refLatRad);

  const px = (pLng - aLng) * mPerDegLng;
  const py = (pLat - aLat) * mPerDegLat;
  const bx = (bLng - aLng) * mPerDegLng;
  const by = (bLat - aLat) * mPerDegLat;

  const segLenSq = bx * bx + by * by;
  if (segLenSq < 1e-6) {
    return haversineMeters(pLat, pLng, aLat, aLng);
  }
  const t = Math.max(0, Math.min(1, (px * bx + py * by) / segLenSq));
  const projX = t * bx;
  const projY = t * by;
  const dx = px - projX;
  const dy = py - projY;
  return Math.sqrt(dx * dx + dy * dy);
}

function projectOntoPolyline(
  lat: number,
  lng: number,
  points: [number, number][]
): { minDistanceMeters: number; progressRatio: number } {
  if (points.length < 2) {
    return { minDistanceMeters: 0, progressRatio: 0 };
  }
  let totalLength = 0;
  const segLengths: number[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const segLen = haversineMeters(points[i][0], points[i][1], points[i + 1][0], points[i + 1][1]);
    segLengths.push(segLen);
    totalLength += segLen;
  }

  let minD = Infinity;
  let bestAlong = 0;
  let accum = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const aLat = points[i][0];
    const aLng = points[i][1];
    const bLat = points[i + 1][0];
    const bLng = points[i + 1][1];
    const refLatRad = (((aLat + bLat) / 2) * Math.PI) / 180;
    const mPerDegLat = 111132;
    const mPerDegLng = 111320 * Math.cos(refLatRad);
    const px = (lng - aLng) * mPerDegLng;
    const py = (lat - aLat) * mPerDegLat;
    const bx = (bLng - aLng) * mPerDegLng;
    const by = (bLat - aLat) * mPerDegLat;
    const segLenSq = bx * bx + by * by;
    const t = segLenSq < 1e-6 ? 0 : Math.max(0, Math.min(1, (px * bx + py * by) / segLenSq));
    const dx = px - t * bx;
    const dy = py - t * by;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < minD) {
      minD = d;
      bestAlong = accum + t * segLengths[i];
    }
    accum += segLengths[i];
  }

  const progressRatio = totalLength > 0 ? bestAlong / totalLength : 0;
  return { minDistanceMeters: minD, progressRatio };
}

/**
 * Detects genuine passenger deviation from the active journey leg using true
 * point-to-polyline distance, corridor geometry context, and a consecutive-sample
 * confirmation gate so legitimate road bends or GPS drift do not trigger false alerts.
 */
export class RouteDeviationDetector {
  private journey: JourneyObject;
  private consecutiveMajorCount = 0;
  private lastLegIndex: number | null = null;
  private lastSampledCoords: { latitude: number; longitude: number } | null = null;
  private recentTargetDistances: number[] = [];
  private recentProgressRatios: number[] = [];
  private awayAlertEmitted = false;

  constructor(journey: JourneyObject) {
    this.journey = journey;
  }

  evaluatePosition(
    location: LocationData,
    currentLegIndex: number,
    overridePath?: [number, number][] | null,
    targetCoords?: { latitude: number; longitude: number } | null
  ): DeviationAssessment {
    if (this.lastLegIndex !== null && this.lastLegIndex !== currentLegIndex) {
      this.reset();
    }
    this.lastLegIndex = currentLegIndex;

    const leg = this.journey.legs[currentLegIndex];
    const points =
      overridePath && overridePath.length >= 2
        ? overridePath
        : leg
          ? getLegLatLngCoordinates(leg)
          : [];

    if (points.length < 2) {
      return {
        severity: DeviationSeverity.NONE,
        distanceMeters: 0,
        isMovingAwayFromTarget: false,
        awayMovementReason: null,
      };
    }

    const { minDistanceMeters: minD, progressRatio } = projectOntoPolyline(
      location.latitude,
      location.longitude,
      points
    );

    const isWalk = leg?.mode?.toLowerCase() === 'walk';
    // Wider tolerance for corridor_direct legs because stop-to-stop straight chords
    // can legitimately bend 600-900m from real Lagos roads like Third Mainland Bridge.
    const isApproxCorridor =
      !overridePath && (leg?.geometry_source || 'corridor_direct') === 'corridor_direct';

    const majorThreshold = isWalk ? 600 : isApproxCorridor ? 2500 : 1200;
    const moderateThreshold = isWalk ? 300 : isApproxCorridor ? 1400 : 650;
    const minorThreshold = isWalk ? 140 : isApproxCorridor ? 750 : 300;

    let severity = DeviationSeverity.NONE;
    if (minD > majorThreshold) {
      severity = DeviationSeverity.MAJOR;
    } else if (minD > moderateThreshold) {
      severity = DeviationSeverity.MODERATE;
    } else if (minD > minorThreshold) {
      severity = DeviationSeverity.MINOR;
    }

    // Track sustained movement away from the planned leg & target stop without false-alarming
    // on road bends/curves while the passenger remains on the expected corridor.
    let isMovingAwayFromTarget = false;
    let awayMovementReason: string | null = null;
    const effectiveTarget =
      targetCoords ||
      (points.length >= 1
        ? { latitude: points[points.length - 1][0], longitude: points[points.length - 1][1] }
        : null);

    const hasUsableAccuracy =
      typeof location.accuracy !== 'number' ||
      !Number.isFinite(location.accuracy) ||
      location.accuracy <= 150;

    if (effectiveTarget && hasUsableAccuracy) {
      const movedEnough =
        !this.lastSampledCoords ||
        haversineMeters(
          this.lastSampledCoords.latitude,
          this.lastSampledCoords.longitude,
          location.latitude,
          location.longitude
        ) >= 25;

      if (movedEnough) {
        const distToTarget = haversineMeters(
          location.latitude,
          location.longitude,
          effectiveTarget.latitude,
          effectiveTarget.longitude
        );
        this.lastSampledCoords = { latitude: location.latitude, longitude: location.longitude };

        const prevDist =
          this.recentTargetDistances.length > 0
            ? this.recentTargetDistances[this.recentTargetDistances.length - 1]
            : null;
        if (prevDist !== null && distToTarget < prevDist - 50) {
          // Moving closer again — clear prior away streak immediately
          this.recentTargetDistances = [distToTarget];
          this.recentProgressRatios = [progressRatio];
          this.awayAlertEmitted = false;
        } else {
          this.recentTargetDistances.push(distToTarget);
          this.recentProgressRatios.push(progressRatio);
          if (this.recentTargetDistances.length > 6) {
            this.recentTargetDistances.shift();
          }
          if (this.recentProgressRatios.length > 6) {
            this.recentProgressRatios.shift();
          }
        }
      }

      if (this.recentTargetDistances.length >= 4) {
        const tail = this.recentTargetDistances.slice(-4);
        const strictlyIncreasing =
          tail[1] > tail[0] + 25 &&
          tail[2] > tail[1] + 25 &&
          tail[3] > tail[2] + 25;
        const netIncrease = tail[3] - tail[0];
        const minAwayDelta = isWalk ? 120 : isApproxCorridor ? 800 : 450;

        // Check geometry context: do not flag a passenger advancing forward along the
        // expected corridor or remaining well inside an unenriched corridor curve.
        const progressTail = this.recentProgressRatios.slice(-4);
        const advancingAlongPolyline =
          progressTail.length >= 4 && progressTail[3] > progressTail[0] + 0.04;
        const onExpectedCorridor = isWalk
          ? minD <= 55
          : isApproxCorridor
            ? minD <= minorThreshold
            : minD <= 180;

        const confirmsOffCorridorAway =
          !onExpectedCorridor && !(advancingAlongPolyline && minD <= 180);

        if (strictlyIncreasing && netIncrease >= minAwayDelta && confirmsOffCorridorAway) {
          isMovingAwayFromTarget = true;
          awayMovementReason = isApproxCorridor
            ? 'Your location has moved substantially away from both the corridor line and your alighting stop. Bridges and highway detours can bend — confirm with the conductor or tap Reroute.'
            : 'Your last several location updates appear off the planned path and farther from your next stop. Check your direction, or tap Reroute.';
        }
      }
    }

    if (severity === DeviationSeverity.MAJOR) {
      this.consecutiveMajorCount++;
      if (this.consecutiveMajorCount >= 2) {
        NavigationEventBus.publish(NavigationEventType.OffRouteDetected, {
          severity,
          minD: Math.round(minD),
          isMovingAwayFromTarget,
          reason: awayMovementReason,
        });
      }
    } else {
      this.consecutiveMajorCount = 0;
      if (severity === DeviationSeverity.MODERATE) {
        NavigationEventBus.publish(NavigationEventType.OffRouteDetected, {
          severity,
          minD: Math.round(minD),
          isMovingAwayFromTarget,
          reason: awayMovementReason,
        });
      }
    }

    if (isMovingAwayFromTarget && !this.awayAlertEmitted) {
      this.awayAlertEmitted = true;
      NavigationEventBus.publish(NavigationEventType.OffRouteDetected, {
        severity: severity === DeviationSeverity.NONE ? DeviationSeverity.MINOR : severity,
        minD: Math.round(minD),
        isMovingAwayFromTarget: true,
        reason: awayMovementReason,
      });
    }

    return {
      severity,
      distanceMeters: Math.round(minD),
      isMovingAwayFromTarget,
      awayMovementReason,
    };
  }

  reset(): void {
    this.consecutiveMajorCount = 0;
    this.lastSampledCoords = null;
    this.recentTargetDistances = [];
    this.recentProgressRatios = [];
    this.awayAlertEmitted = false;
  }
}
