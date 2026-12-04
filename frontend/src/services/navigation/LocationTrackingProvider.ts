import * as Location from 'expo-location';
import { Platform } from 'react-native';
import { BackgroundExecutionManager } from '../background/BackgroundExecutionManager';

export interface LocationData {
  latitude: number;
  longitude: number;
  accuracy: number;
  altitude?: number;
  heading?: number;
  speed?: number;
  timestamp: number;
}

export interface LocationTrackingProvider {
  startTracking(
    onLocationUpdate: (location: LocationData) => void,
    onError: (error: Error) => void
  ): Promise<void>;
  stopTracking(): void;
  isTracking(): boolean;
}

/**
 * Real Expo Location tracking provider.
 * Uses native `Location.watchPositionAsync` on iOS/Android and browser Geolocation on Web.
 * Never fabricates synthetic GPS fixes as live vehicle/user tracking.
 */
export class ProfileAwareLocationTracker implements LocationTrackingProvider {
  private tracking = false;
  private nativeSubscription: Location.LocationSubscription | null = null;
  private webWatchId: number | null = null;

  async startTracking(
    onLocationUpdate: (location: LocationData) => void,
    onError: (error: Error) => void
  ): Promise<void> {
    if (this.tracking) return;
    this.tracking = true;

    const executionManager = BackgroundExecutionManager.getInstance();
    executionManager.startExecution();

    if (Platform.OS === 'web') {
      if (typeof navigator !== 'undefined' && navigator.geolocation) {
        this.webWatchId = navigator.geolocation.watchPosition(
          (pos) => {
            if (!this.tracking) return;
            onLocationUpdate({
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              accuracy: pos.coords.accuracy ?? 25,
              altitude: pos.coords.altitude ?? undefined,
              heading: pos.coords.heading ?? undefined,
              speed: pos.coords.speed ?? undefined,
              timestamp: pos.timestamp || Date.now(),
            });
          },
          (err) => {
            onError(new Error(err.message || 'Location unavailable in browser'));
          },
          { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
        );
      } else {
        onError(new Error('Geolocation API is not available in this browser'));
      }
      return;
    }

    try {
      const { status } = await Location.getForegroundPermissionsAsync();
      if (status !== 'granted') {
        const req = await Location.requestForegroundPermissionsAsync();
        if (req.status !== 'granted') {
          this.tracking = false;
          onError(new Error('Location permission was not granted'));
          return;
        }
      }

      this.nativeSubscription = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.High,
          timeInterval: 3000,
          distanceInterval: 10,
        },
        (loc) => {
          if (!this.tracking) return;
          onLocationUpdate({
            latitude: loc.coords.latitude,
            longitude: loc.coords.longitude,
            accuracy: loc.coords.accuracy ?? 25,
            altitude: loc.coords.altitude ?? undefined,
            heading: loc.coords.heading ?? undefined,
            speed: loc.coords.speed ?? undefined,
            timestamp: loc.timestamp || Date.now(),
          });
        }
      );
    } catch (err: any) {
      this.tracking = false;
      onError(err instanceof Error ? err : new Error('Failed to start GPS tracking'));
    }
  }

  stopTracking(): void {
    if (this.nativeSubscription) {
      this.nativeSubscription.remove();
      this.nativeSubscription = null;
    }
    if (this.webWatchId !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.clearWatch(this.webWatchId);
      this.webWatchId = null;
    }
    BackgroundExecutionManager.getInstance().stopExecution();
    this.tracking = false;
  }

  isTracking(): boolean {
    return this.tracking;
  }
}
