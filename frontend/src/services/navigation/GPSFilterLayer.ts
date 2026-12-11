import { LocationData } from './LocationTrackingProvider';
import { NavigationEventBus, NavigationEventType } from './NavigationEventBus';

interface FilterConfig {
  maxAccuracyMeters: number;
  maxAgeMs: number;
  minTimeDeltaMs: number;
  maxSpeedMps: number; // Max realistic speed (~45 m/s or 162 km/h)
}

/**
 * Validates incoming passenger GPS fixes before updating the map and journey stages.
 * - Accepts `accuracy === 0` (emulated / DevTools overrides) and urban GPS up to 150m.
 * - Rejects stale fixes (> 60s old), non-finite coordinates, and impossible teleport jumps.
 * - Emits `GPSDegraded` cleanly after repeated low-accuracy or stale fixes.
 */
export class GPSFilterLayer {
  private lastLocation: LocationData | null = null;
  private consecutiveBadSignals = 0;

  private config: FilterConfig = {
    maxAccuracyMeters: 150,
    maxAgeMs: 60000,
    minTimeDeltaMs: 900,
    maxSpeedMps: 45,
  };

  process(rawLocation: LocationData, nowMs: number = Date.now()): boolean {
    if (
      !Number.isFinite(rawLocation.latitude) ||
      !Number.isFinite(rawLocation.longitude) ||
      (rawLocation.latitude === 0 && rawLocation.longitude === 0)
    ) {
      this.handleDegradation('invalid_coords', rawLocation.accuracy);
      return false;
    }

    // Stale location protection
    if (
      typeof rawLocation.timestamp === 'number' &&
      rawLocation.timestamp > 0 &&
      nowMs - rawLocation.timestamp > this.config.maxAgeMs
    ) {
      this.handleDegradation('stale', rawLocation.accuracy);
      return false;
    }

    // Allow accuracy === 0 (DevTools override) up to 150m urban accuracy
    const hasAccuracy =
      typeof rawLocation.accuracy === 'number' &&
      Number.isFinite(rawLocation.accuracy) &&
      rawLocation.accuracy >= 0;

    if (hasAccuracy && rawLocation.accuracy > this.config.maxAccuracyMeters) {
      this.handleDegradation('low_accuracy', rawLocation.accuracy);
      return false;
    }

    if (this.lastLocation) {
      const timeDelta = rawLocation.timestamp - this.lastLocation.timestamp;
      if (timeDelta >= 0 && timeDelta < this.config.minTimeDeltaMs) {
        return false;
      }

      if (timeDelta > 0) {
        const dist = this.haversine(
          this.lastLocation.latitude,
          this.lastLocation.longitude,
          rawLocation.latitude,
          rawLocation.longitude
        );
        const speed = dist / (timeDelta / 1000);
        if (speed > this.config.maxSpeedMps) {
          return false;
        }
      }
    }

    this.consecutiveBadSignals = 0;
    this.lastLocation = rawLocation;
    NavigationEventBus.publish(NavigationEventType.PositionUpdated, rawLocation);
    return true;
  }

  reset(): void {
    this.lastLocation = null;
    this.consecutiveBadSignals = 0;
  }

  private handleDegradation(reason: string, accuracy?: number) {
    this.consecutiveBadSignals++;
    if (this.consecutiveBadSignals >= 3) {
      NavigationEventBus.publish(NavigationEventType.GPSDegraded, {
        reason,
        accuracy: accuracy ?? this.lastLocation?.accuracy,
      });
    }
  }

  private haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371e3;
    const phi1 = (lat1 * Math.PI) / 180;
    const phi2 = (lat2 * Math.PI) / 180;
    const deltaPhi = ((lat2 - lat1) * Math.PI) / 180;
    const deltaLambda = ((lon2 - lon1) * Math.PI) / 180;

    const a =
      Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2) +
      Math.cos(phi1) * Math.cos(phi2) * Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }
}
