import { LocationData } from './LocationTrackingProvider';
import { JourneyObject } from '../../types/routing';
import { NavigationEventBus, NavigationEventType } from './NavigationEventBus';

export enum DeviationSeverity {
  NONE = 'NONE',
  MINOR = 'MINOR',
  MODERATE = 'MODERATE',
  MAJOR = 'MAJOR'
}

export class RouteDeviationDetector {
  private journey: JourneyObject;

  constructor(journey: JourneyObject) {
    this.journey = journey;
  }

  evaluatePosition(location: LocationData, currentLegIndex: number): void {
    const leg = this.journey.legs[currentLegIndex];
    if (!leg) return;

    // Simplified distance to the line segment of the current leg
    // For MVP, we just measure distance to the start/end points
    const distToStart = this.haversine(location.latitude, location.longitude, leg.start_lat, leg.start_lng);
    const distToEnd = this.haversine(location.latitude, location.longitude, leg.end_lat, leg.end_lng);
    
    // A very crude approximation of deviation
    const minD = Math.min(distToStart, distToEnd);
    
    let severity = DeviationSeverity.NONE;

    if (minD > 2000) {
      severity = DeviationSeverity.MAJOR; // > 2km away
    } else if (minD > 500) {
      severity = DeviationSeverity.MODERATE; // > 500m away
    } else if (minD > 100) {
      severity = DeviationSeverity.MINOR; // > 100m away
    }

    if (severity !== DeviationSeverity.NONE) {
      NavigationEventBus.publish(NavigationEventType.OffRouteDetected, { severity, minD });
    }
  }

  private haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371e3;
    const phi1 = lat1 * Math.PI/180;
    const phi2 = lat2 * Math.PI/180;
    const deltaPhi = (lat2-lat1) * Math.PI/180;
    const deltaLambda = (lon2-lon1) * Math.PI/180;

    const a = Math.sin(deltaPhi/2) * Math.sin(deltaPhi/2) +
              Math.cos(phi1) * Math.cos(phi2) *
              Math.sin(deltaLambda/2) * Math.sin(deltaLambda/2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
    return R * c;
  }
}
