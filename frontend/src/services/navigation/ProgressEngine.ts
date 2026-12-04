import { JourneyObject, JourneyLeg } from '../../types/routing';
import { LocationData } from './LocationTrackingProvider';
import { NavigationEventBus, NavigationEventType } from './NavigationEventBus';

export interface ProgressMetrics {
  currentLegIndex: number;
  distanceRemainingMeters: number;
  etaRemainingMinutes: number;
  percentageComplete: number;
}

export class ProgressEngine {
  private journey: JourneyObject;
  private currentLegIndex: number = 0;

  constructor(journey: JourneyObject) {
    this.journey = journey;
  }

  processPosition(location: LocationData): ProgressMetrics {
    // In a real application, this would snap the GPS to the polyline 
    // and calculate exact distances along the graph.
    // For the MVP, we simulate progress based on proximity to the end of the current leg.
    
    let leg = this.journey.legs[this.currentLegIndex];
    if (!leg) {
      return this.getCompletedMetrics();
    }

    const distToEnd = this.haversine(
      location.latitude, location.longitude,
      leg.end_lat, leg.end_lng
    );

    if (distToEnd < 50) { // Within 50m of leg end
      NavigationEventBus.publish(NavigationEventType.LegCompleted, { legIndex: this.currentLegIndex });
      this.currentLegIndex++;
      if (this.currentLegIndex >= this.journey.legs.length) {
        NavigationEventBus.publish(NavigationEventType.JourneyCompleted);
        return this.getCompletedMetrics();
      }
      leg = this.journey.legs[this.currentLegIndex];
    }

    // Simplified ETA based on raw distance
    const totalRemainingDistance = distToEnd + this.getRemainingDistanceAfterCurrentLeg();
    const estSpeed = 5; // roughly 5 m/s
    const etaRemainingMinutes = Math.ceil((totalRemainingDistance / estSpeed) / 60);

    return {
      currentLegIndex: this.currentLegIndex,
      distanceRemainingMeters: Math.floor(totalRemainingDistance),
      etaRemainingMinutes,
      percentageComplete: Math.min(100, (this.currentLegIndex / this.journey.legs.length) * 100)
    };
  }

  private getRemainingDistanceAfterCurrentLeg(): number {
    let dist = 0;
    for (let i = this.currentLegIndex + 1; i < this.journey.legs.length; i++) {
      dist += this.journey.legs[i].distance_meters;
    }
    return dist;
  }

  private getCompletedMetrics(): ProgressMetrics {
    return {
      currentLegIndex: this.journey.legs.length - 1,
      distanceRemainingMeters: 0,
      etaRemainingMinutes: 0,
      percentageComplete: 100
    };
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
