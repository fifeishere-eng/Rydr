import { LocationData } from './LocationTrackingProvider';
import { NavigationEventBus, NavigationEventType } from './NavigationEventBus';

interface FilterConfig {
  minAccuracyMeters: number;
  minTimeDeltaMs: number;
  maxSpeedMps: number; // Max realistic speed (e.g. ~45 m/s or 160 km/h)
}

/**
 * Acts as a firewall between raw GPS data and the navigation pipeline.
 * Discards impossible jumps, extremely inaccurate signals, and too-frequent updates.
 */
export class GPSFilterLayer {
  private lastLocation: LocationData | null = null;
  private consecutiveBadSignals = 0;
  
  private config: FilterConfig = {
    minAccuracyMeters: 50,  // Reject fixes worse than 50m accuracy
    minTimeDeltaMs: 1000,   // Rate limit updates to 1 per second
    maxSpeedMps: 45         // Reject impossible speeds (162 km/h)
  };

  /**
   * Processes a raw location. Returns true if valid and should be propagated.
   */
  process(rawLocation: LocationData): boolean {
    if (rawLocation.accuracy > this.config.minAccuracyMeters) {
      this.handleDegradation();
      return false; // Too inaccurate
    }

    if (this.lastLocation) {
      const timeDelta = rawLocation.timestamp - this.lastLocation.timestamp;
      
      if (timeDelta < this.config.minTimeDeltaMs) {
        return false; // Too frequent
      }

      const dist = this.haversine(
        this.lastLocation.latitude, this.lastLocation.longitude,
        rawLocation.latitude, rawLocation.longitude
      );
      
      const speed = (dist / (timeDelta / 1000));
      
      if (speed > this.config.maxSpeedMps) {
        // Impossible jump (e.g. GPS reflection or teleporting)
        return false;
      }
    }

    // Reset bad signal counter on a good fix
    this.consecutiveBadSignals = 0;
    this.lastLocation = rawLocation;
    
    // Publish validated position to the rest of the navigation engine
    NavigationEventBus.publish(NavigationEventType.PositionUpdated, rawLocation);
    
    return true;
  }

  private handleDegradation() {
    this.consecutiveBadSignals++;
    if (this.consecutiveBadSignals > 3) {
      NavigationEventBus.publish(NavigationEventType.GPSDegraded, { 
        accuracy: this.lastLocation?.accuracy 
      });
    }
  }

  private haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371e3; // meters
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
