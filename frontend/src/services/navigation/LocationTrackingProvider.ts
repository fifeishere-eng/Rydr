import * as Location from 'expo-location';
import { Platform } from 'react-native';
import { BackgroundExecutionManager } from '../background/BackgroundExecutionManager';
import { classifyWebGeolocationError, WebGeoFailureReason } from '../../store/useLocationStore';

export interface LocationData {
  latitude: number;
  longitude: number;
  accuracy: number;
  altitude?: number;
  heading?: number;
  speed?: number;
  timestamp: number;
}

export type TrackingErrorKind = 'DENIED' | 'UNAVAILABLE' | 'TIMEOUT' | 'ERROR';

export interface LocationTrackingError {
  kind: TrackingErrorKind;
  reason: WebGeoFailureReason;
  message: string;
  rawCode?: number;
}

export type TrackingCadence = 'walking' | 'transit';

export interface LocationTrackingProvider {
  startTracking(
    onLocationUpdate: (location: LocationData) => void,
    onError: (error: LocationTrackingError) => void,
    cadence?: TrackingCadence
  ): Promise<void>;
  stopTracking(): void;
  isTracking(): boolean;
}

/**
 * Real foreground passenger location tracking provider.
 * Tracks the passenger's own device via `Location.watchPositionAsync` on iOS/Android
 * and `navigator.geolocation.watchPosition` on Web.
 *
 * Guarantees:
 * - Never tracks buses or fabricates coordinates.
 * - Prevents duplicate listeners via monotonic `watchSessionId`.
 * - Classifies permission denial, OS block, insecure origin, unavailable signal, and timeout separately.
 * - Cleans up all listeners deterministically when navigation ends.
 */
export class ProfileAwareLocationTracker implements LocationTrackingProvider {
  private tracking = false;
  private watchSessionId = 0;
  private nativeSubscription: Location.LocationSubscription | null = null;
  private webWatchId: number | null = null;

  async startTracking(
    onLocationUpdate: (location: LocationData) => void,
    onError: (error: LocationTrackingError) => void,
    cadence: TrackingCadence = 'walking'
  ): Promise<void> {
    // Always tear down any prior subscription cleanly to guarantee zero duplicate watchers
    this.stopTracking();

    const sessionId = ++this.watchSessionId;
    this.tracking = true;

    const executionManager = BackgroundExecutionManager.getInstance();
    executionManager.startExecution();

    if (Platform.OS === 'web') {
      const isSecure = typeof window !== 'undefined' ? Boolean(window.isSecureContext) : null;
      if (isSecure === false) {
        this.tracking = false;
        const err = classifyWebGeolocationError(null, { isSecureContext: false });
        onError(err);
        return;
      }

      if (typeof navigator === 'undefined' || !navigator.geolocation) {
        this.tracking = false;
        onError({
          kind: 'UNAVAILABLE',
          reason: 'unsupported',
          message: 'Geolocation API is not available in this browser.',
        });
        return;
      }

      let permissionState: 'granted' | 'prompt' | 'denied' | 'unsupported' = 'unsupported';
      if (navigator.permissions && typeof navigator.permissions.query === 'function') {
        try {
          const perm = await navigator.permissions.query({
            name: 'geolocation' as PermissionName,
          });
          if (sessionId !== this.watchSessionId || !this.tracking) return;
          if (perm.state === 'granted' || perm.state === 'prompt' || perm.state === 'denied') {
            permissionState = perm.state;
          }
        } catch {
          permissionState = 'unsupported';
        }
      }

      if (sessionId !== this.watchSessionId || !this.tracking) return;

      const startWebWatch = (enableHighAccuracy: boolean) => {
        if (sessionId !== this.watchSessionId || !this.tracking) return;
        if (this.webWatchId !== null) {
          try {
            navigator.geolocation.clearWatch(this.webWatchId);
          } catch {
            // ignore
          }
          this.webWatchId = null;
        }

        let consecutiveTimeouts = 0;
        this.webWatchId = navigator.geolocation.watchPosition(
          (pos) => {
            if (sessionId !== this.watchSessionId || !this.tracking) return;
            consecutiveTimeouts = 0;
            onLocationUpdate({
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              accuracy: typeof pos.coords.accuracy === 'number' ? pos.coords.accuracy : 25,
              altitude: pos.coords.altitude ?? undefined,
              heading: pos.coords.heading ?? undefined,
              speed: pos.coords.speed ?? undefined,
              timestamp: pos.timestamp || Date.now(),
            });
          },
          (err) => {
            if (sessionId !== this.watchSessionId || !this.tracking) return;
            const classified = classifyWebGeolocationError(err, {
              isSecureContext: isSecure,
              permissionState,
            });

            // On high-accuracy timeout in browser, degrade smoothly to standard accuracy
            // while keeping the live watch alive instead of killing tracking permanently.
            if (classified.kind === 'TIMEOUT' && enableHighAccuracy && consecutiveTimeouts === 0) {
              consecutiveTimeouts++;
              startWebWatch(false);
              onError(classified);
              return;
            }

            if (
              classified.kind === 'DENIED' ||
              classified.reason === 'os_location_blocked' ||
              classified.reason === 'permissions_policy'
            ) {
              this.stopTracking();
            }
            onError(classified);
          },
          {
            enableHighAccuracy,
            maximumAge: cadence === 'walking' ? 4000 : 8000,
            timeout: 12000,
          }
        );
      };

      startWebWatch(true);
      return;
    }

    // Native iOS / Android foreground tracking via expo-location
    try {
      const existing = await Location.getForegroundPermissionsAsync();
      if (sessionId !== this.watchSessionId || !this.tracking) return;

      let granted = existing.status === 'granted';
      if (!granted) {
        const req = await Location.requestForegroundPermissionsAsync();
        if (sessionId !== this.watchSessionId || !this.tracking) return;
        granted = req.status === 'granted';
      }

      if (!granted) {
        this.tracking = false;
        onError({
          kind: 'DENIED',
          reason: 'browser_permission_denied',
          message: 'Location permission was not granted. You can still follow every step manually.',
        });
        return;
      }

      if (typeof Location.hasServicesEnabledAsync === 'function') {
        const enabled = await Location.hasServicesEnabledAsync();
        if (sessionId !== this.watchSessionId || !this.tracking) return;
        if (!enabled) {
          this.tracking = false;
          onError({
            kind: 'UNAVAILABLE',
            reason: 'os_location_blocked',
            message: 'Device location services are off. Enable GPS to track your live movement.',
          });
          return;
        }
      }

      const sub = await Location.watchPositionAsync(
        {
          accuracy:
            cadence === 'walking' ? Location.Accuracy.High : Location.Accuracy.Balanced,
          timeInterval: cadence === 'walking' ? 3000 : 5000,
          distanceInterval: cadence === 'walking' ? 8 : 15,
        },
        (loc) => {
          if (sessionId !== this.watchSessionId || !this.tracking) return;
          onLocationUpdate({
            latitude: loc.coords.latitude,
            longitude: loc.coords.longitude,
            accuracy: typeof loc.coords.accuracy === 'number' ? loc.coords.accuracy : 25,
            altitude: loc.coords.altitude ?? undefined,
            heading: loc.coords.heading ?? undefined,
            speed: loc.coords.speed ?? undefined,
            timestamp: loc.timestamp || Date.now(),
          });
        }
      );

      // Guard against stopTracking() having been called while watchPositionAsync was resolving
      if (sessionId !== this.watchSessionId || !this.tracking) {
        sub.remove();
        return;
      }
      this.nativeSubscription = sub;
    } catch (err: any) {
      if (sessionId !== this.watchSessionId) return;
      this.tracking = false;
      const msg = String(err?.message || 'Failed to start GPS tracking');
      onError({
        kind: /denied|permission/i.test(msg) ? 'DENIED' : 'UNAVAILABLE',
        reason: /denied|permission/i.test(msg)
          ? 'browser_permission_denied'
          : 'position_unavailable',
        message: msg,
      });
    }
  }

  stopTracking(): void {
    this.watchSessionId++;
    if (this.nativeSubscription) {
      try {
        this.nativeSubscription.remove();
      } catch {
        // ignore
      }
      this.nativeSubscription = null;
    }
    if (this.webWatchId !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      try {
        navigator.geolocation.clearWatch(this.webWatchId);
      } catch {
        // ignore
      }
      this.webWatchId = null;
    }
    BackgroundExecutionManager.getInstance().stopExecution();
    this.tracking = false;
  }

  isTracking(): boolean {
    return this.tracking;
  }
}
