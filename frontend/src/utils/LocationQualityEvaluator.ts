import { LocationObject } from 'expo-location';
import { Analytics } from './analytics';

export type EvaluationResult = 'ACCEPT' | 'RETRY' | 'REJECT';

export interface EvaluateLocationOptions {
  isWeb?: boolean;
  nowMs?: number;
}

export class LocationQualityEvaluator {
  private static readonly MAX_ACCEPTABLE_ACCURACY_METERS = 150;
  private static readonly MAX_WEB_BORDERLINE_ACCURACY_METERS = 1000;
  private static readonly MAX_NATIVE_BORDERLINE_ACCURACY_METERS = 500;
  private static readonly FRESHNESS_THRESHOLD_MS = 60000; // 1 minute

  static evaluate(
    location: LocationObject,
    attemptCount: number,
    options: EvaluateLocationOptions = {}
  ): EvaluationResult {
    const { accuracy, latitude, longitude } = location.coords;
    const { timestamp } = location;

    if (
      typeof latitude !== 'number' ||
      typeof longitude !== 'number' ||
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude)
    ) {
      return attemptCount < 3 ? 'RETRY' : 'REJECT';
    }

    // 1. Freshness check (guard against invalid/zero timestamps from emulated browsers)
    const now = options.nowMs ?? Date.now();
    if (typeof timestamp === 'number' && Number.isFinite(timestamp) && timestamp > 0) {
      const age = now - timestamp;
      if (age > this.FRESHNESS_THRESHOLD_MS) {
        if (attemptCount < 3) return 'RETRY';
        return 'REJECT';
      }
    }

    // 2. Accuracy check — explicitly allow accuracy === 0 (emulated / DevTools overrides)
    const hasNumericAccuracy =
      typeof accuracy === 'number' && Number.isFinite(accuracy) && accuracy >= 0;

    if (hasNumericAccuracy && accuracy <= this.MAX_ACCEPTABLE_ACCURACY_METERS) {
      Analytics.logEvent('Location_Accuracy_Level', { level: 'High', accuracy });
      return 'ACCEPT';
    }

    // 3. Low Accuracy Handling
    Analytics.logEvent('Location_Accuracy_Level', { level: 'Low', accuracy });

    // Allow retries on native/web to acquire a sharper fix before accepting borderline Wi-Fi fixes
    if (attemptCount < 3) {
      return 'RETRY';
    }

    const borderlineCeiling = options.isWeb
      ? this.MAX_WEB_BORDERLINE_ACCURACY_METERS
      : this.MAX_NATIVE_BORDERLINE_ACCURACY_METERS;

    if (hasNumericAccuracy && accuracy <= borderlineCeiling) {
      return 'ACCEPT';
    }

    return 'REJECT';
  }
}
