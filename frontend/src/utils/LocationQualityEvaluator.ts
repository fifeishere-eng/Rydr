import { LocationObject } from 'expo-location';
import { Analytics } from './analytics';

export type EvaluationResult = 'ACCEPT' | 'RETRY' | 'REJECT';

export class LocationQualityEvaluator {
  private static readonly MAX_ACCEPTABLE_ACCURACY_METERS = 100;
  private static readonly FRESHNESS_THRESHOLD_MS = 60000; // 1 minute

  static evaluate(location: LocationObject, attemptCount: number): EvaluationResult {
    const { accuracy } = location.coords;
    const { timestamp } = location;

    // 1. Freshness check
    const age = Date.now() - timestamp;
    if (age > this.FRESHNESS_THRESHOLD_MS) {
      // Too old, try again if possible
      if (attemptCount < 3) return 'RETRY';
      return 'REJECT'; // Degrade to manual if we can't get a fresh fix
    }

    // 2. Accuracy check
    if (accuracy && accuracy <= this.MAX_ACCEPTABLE_ACCURACY_METERS) {
      Analytics.logEvent('Location_Accuracy_Level', { level: 'High', accuracy });
      return 'ACCEPT';
    }

    // 3. Low Accuracy Handling
    Analytics.logEvent('Location_Accuracy_Level', { level: 'Low', accuracy });
    
    // We allow a few retries to get a better fix
    if (attemptCount < 3) {
      return 'RETRY';
    }

    // After 3 attempts, if it's still > 100m but < 500m we might accept it with a warning
    // For MVP, let's reject it to force manual if it's really bad, or accept if it's borderline.
    if (accuracy && accuracy <= 500) {
      return 'ACCEPT'; // Borderline acceptable after retries
    }

    return 'REJECT'; // Too inaccurate, force manual
  }
}
