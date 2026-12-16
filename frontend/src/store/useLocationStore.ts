import { create } from 'zustand';
import { Platform } from 'react-native';
import * as Location from 'expo-location';
import { SafeStorage as SecureStore } from '../utils/storage';
import { apiClient } from '../api/client';
import { isDemoFallbackAllowed } from './useSettingsStore';
import { Analytics } from '../utils/analytics';
import { LocationQualityEvaluator } from '../utils/LocationQualityEvaluator';
import { isAbortOrCancelError } from '../utils/departureTime';
import { classifyApiRequestError } from '../utils/locationSearch';

export interface OriginObject {
  id: string | null;
  name: string;
  latitude: number;
  longitude: number;
  type: string;
  accuracy_meters: number;
  snapped: boolean;
  distance_to_bus_stop: number | null;
  bus_stop_id: string | null;
  confidence_score: number;
  resolved_address: string | null;
  isDemoData?: boolean;
}

export type LocationStatus =
  | 'IDLE'
  | 'ACQUIRING'
  | 'RESOLVING'
  | 'SUCCESS'
  | 'DENIED'
  | 'UNAVAILABLE'
  | 'TIMEOUT'
  | 'ERROR';

export type OriginSource = 'gps' | 'manual' | 'cached' | null;

export type WebGeoFailureReason =
  | 'insecure_context'
  | 'permissions_policy'
  | 'os_location_blocked'
  | 'browser_permission_denied'
  | 'position_unavailable'
  | 'timeout'
  | 'unsupported'
  | 'unexpected';

export interface WebGeoDiagnostics {
  isSecureContext: boolean | null;
  geolocationSupported: boolean;
  permissionState: 'granted' | 'prompt' | 'denied' | 'unsupported';
  errorCode: number | null;
  reason: WebGeoFailureReason | null;
}

export interface GeoAcquireError {
  kind: 'DENIED' | 'UNAVAILABLE' | 'TIMEOUT' | 'ERROR';
  reason: WebGeoFailureReason;
  message: string;
  rawCode?: number;
}

export interface LocationState {
  status: LocationStatus;
  errorMessage: string | null;
  failureReason: WebGeoFailureReason | null;
  diagnostics: WebGeoDiagnostics | null;
  originObject: OriginObject | null;
  originSource: OriginSource;
  lastAcquiredCoords: { latitude: number; longitude: number; accuracy: number; timestamp: number } | null;
  isRetrying: boolean;

  requestLocation: () => Promise<void>;
  cancelRequest: () => void;
  setManualOrigin: (origin: OriginObject) => Promise<void>;
  loadCachedOrigin: () => Promise<void>;
}

let activeRequestSeq = 0;
let activeResolveAbortController: AbortController | null = null;
let permissionChangeCleanup: (() => void) | null = null;

function isGeoAcquireError(err: any): err is GeoAcquireError {
  return Boolean(
    err &&
      (err.kind === 'DENIED' ||
        err.kind === 'UNAVAILABLE' ||
        err.kind === 'TIMEOUT' ||
        err.kind === 'ERROR') &&
      typeof err.message === 'string'
  );
}

function logDevGeoDiagnostic(event: string, info: Record<string, any>) {
  if (typeof __DEV__ !== 'undefined' && __DEV__) {
    // Log strictly non-PII diagnostic metadata (never coordinates or user secrets)
    console.info(`[Rydr:GPS] ${event}`, info);
  }
}

export interface WebGeoClassificationContext {
  isSecureContext?: boolean | null;
  permissionState?: 'granted' | 'prompt' | 'denied' | 'unsupported';
}

/**
 * Classifies browser GeolocationPositionError codes and messages cleanly.
 *
 * Critical Chrome / macOS fix:
 * Chrome emits `error.code === 1` (`PERMISSION_DENIED`) for FOUR distinct causes:
 *  1. Non-secure origin (`window.isSecureContext === false`, e.g. LAN HTTP IP)
 *  2. Document Permissions-Policy blocking geolocation
 *  3. OS-level Location Services disabled for Chrome (even when Chrome's own site
 *     setting is Allow and `navigator.permissions.query()` returns `granted`!)
 *  4. Actual user/site denial in Chrome
 *
 * We inspect `isSecureContext`, `permissionState`, and `error.message` so Rydr
 * never misleads the user with "Permission Denied in your browser" when the site
 * permission is actually granted or blocked by OS/context rules.
 */
export function classifyWebGeolocationError(
  error: { code?: number; message?: string } | null | undefined,
  context: WebGeoClassificationContext = {}
): GeoAcquireError {
  const rawMsg = String(error?.message || '');
  const code = typeof error?.code === 'number' ? error.code : undefined;

  if (
    context.isSecureContext === false ||
    /only secure origins|secure context|https/i.test(rawMsg)
  ) {
    return {
      kind: 'UNAVAILABLE',
      reason: 'insecure_context',
      rawCode: code,
      message:
        'Browser GPS requires a secure HTTPS connection (or localhost). Open Rydr securely or select your starting stop manually.',
    };
  }

  if (/permissions[- ]policy|feature[- ]policy|disabled in this document/i.test(rawMsg)) {
    return {
      kind: 'UNAVAILABLE',
      reason: 'permissions_policy',
      rawCode: code,
      message:
        'Location access is disabled by this browser page policy. Select your starting stop manually.',
    };
  }

  if (code === 1) {
    // Site permission is already `granted` in Chrome, yet OS Location Services
    // (e.g. macOS Privacy & Security -> Location Services -> Google Chrome) rejected it.
    if (
      context.permissionState === 'granted' ||
      /operating system|system settings|corelocation|kclerror/i.test(rawMsg)
    ) {
      return {
        kind: 'UNAVAILABLE',
        reason: 'os_location_blocked',
        rawCode: code,
        message:
          'Your browser allows location access for Rydr, but your operating system blocked the GPS request (check macOS/Windows System Location Services for your browser) — or select your starting stop manually.',
      };
    }

    return {
      kind: 'DENIED',
      reason: 'browser_permission_denied',
      rawCode: code,
      message:
        'Location permission was denied in your browser. Allow location access in site settings and tap Try GPS Again, or select your starting stop manually.',
    };
  }

  if (code === 3) {
    return {
      kind: 'TIMEOUT',
      reason: 'timeout',
      rawCode: code,
      message:
        'Location detection timed out before a GPS fix arrived. Try again or pick your starting stop manually.',
    };
  }

  if (code === 2) {
    return {
      kind: 'UNAVAILABLE',
      reason: 'position_unavailable',
      rawCode: code,
      message:
        'Your browser or device could not determine a GPS position right now. Try again or choose your starting stop manually.',
    };
  }

  return {
    kind: 'ERROR',
    reason: 'unexpected',
    rawCode: code,
    message:
      'An unexpected error occurred while reading your location. Try again or choose your starting stop manually.',
  };
}

function acquireWebPositionOnce(
  enableHighAccuracy: boolean,
  timeoutMs: number,
  context: WebGeoClassificationContext
): Promise<Location.LocationObject> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject({
        kind: 'UNAVAILABLE',
        reason: 'unsupported',
        message:
          'Geolocation is not supported in this browser. Choose your starting stop manually instead.',
      } as GeoAcquireError);
      return;
    }

    let settled = false;
    const hardTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject({
        kind: 'TIMEOUT',
        reason: 'timeout',
        rawCode: 3,
        message:
          'Location detection timed out before a GPS fix arrived. Try again or pick your starting stop manually.',
      } as GeoAcquireError);
    }, timeoutMs + 500);

    try {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (settled) return;
          settled = true;
          clearTimeout(hardTimer);
          resolve({
            coords: {
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              accuracy: pos.coords.accuracy ?? 0,
              altitude: pos.coords.altitude,
              altitudeAccuracy: pos.coords.altitudeAccuracy,
              heading: pos.coords.heading,
              speed: pos.coords.speed,
            },
            timestamp: pos.timestamp || Date.now(),
          });
        },
        (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(hardTimer);
          reject(classifyWebGeolocationError(err, context));
        },
        {
          enableHighAccuracy,
          timeout: timeoutMs,
          maximumAge: 15000,
        }
      );
    } catch (err: any) {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      reject(classifyWebGeolocationError(err, context));
    }
  });
}

function acquireNativePositionOnce(
  accuracy: Location.Accuracy,
  timeoutMs: number
): Promise<Location.LocationObject> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject({
        kind: 'TIMEOUT',
        reason: 'timeout',
        message:
          'GPS timed out while locking onto your position. Move to an open area, try again, or pick your starting stop manually.',
      } as GeoAcquireError);
    }, timeoutMs);

    Location.getCurrentPositionAsync({ accuracy })
      .then((loc) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(loc);
      })
      .catch((err: any) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const rawMsg = String(err?.message || '');
        if (/denied|permission/i.test(rawMsg)) {
          reject({
            kind: 'DENIED',
            reason: 'browser_permission_denied',
            message:
              'Location permission was denied. Enable location access or select your starting stop manually.',
          } as GeoAcquireError);
        } else if (/timeout/i.test(rawMsg)) {
          reject({
            kind: 'TIMEOUT',
            reason: 'timeout',
            message:
              'GPS timed out while locking onto your position. Try again or pick your starting stop manually.',
          } as GeoAcquireError);
        } else {
          reject({
            kind: 'UNAVAILABLE',
            reason: 'position_unavailable',
            message:
              'Could not acquire a GPS signal from your device. Try again or choose your starting stop manually.',
          } as GeoAcquireError);
        }
      });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clearPermissionListener() {
  if (permissionChangeCleanup) {
    try {
      permissionChangeCleanup();
    } catch {
      // ignore
    }
    permissionChangeCleanup = null;
  }
}

export const useLocationStore = create<LocationState>((set, get) => ({
  status: 'IDLE',
  errorMessage: null,
  failureReason: null,
  diagnostics: null,
  originObject: null,
  originSource: null,
  lastAcquiredCoords: null,
  isRetrying: false,

  requestLocation: async () => {
    // Cancel any previous in-flight GPS acquisition or backend resolution so stale responses can never overwrite newer attempts
    const reqSeq = ++activeRequestSeq;
    if (activeResolveAbortController) {
      activeResolveAbortController.abort();
      activeResolveAbortController = null;
    }
    clearPermissionListener();

    set({
      status: 'ACQUIRING',
      errorMessage: null,
      failureReason: null,
      isRetrying: false,
    });
    Analytics.logEvent('Current_Location_Requested');
    const startTime = Date.now();
    const isWeb = Platform.OS === 'web';

    try {
      let finalLocation: Location.LocationObject | null = null;
      let lastFailure: GeoAcquireError | null = null;

      if (isWeb) {
        const isSecure = typeof window !== 'undefined' ? Boolean(window.isSecureContext) : null;
        const geoSupported = typeof navigator !== 'undefined' && Boolean(navigator.geolocation);

        if (isSecure === false) {
          if (reqSeq !== activeRequestSeq) return;
          const err = classifyWebGeolocationError(null, { isSecureContext: false });
          const diag: WebGeoDiagnostics = {
            isSecureContext: false,
            geolocationSupported: geoSupported,
            permissionState: 'unsupported',
            errorCode: null,
            reason: err.reason,
          };
          logDevGeoDiagnostic('blocked_insecure_context', diag);
          set({
            status: err.kind,
            failureReason: err.reason,
            diagnostics: diag,
            isRetrying: false,
            errorMessage: err.message,
            ...(err.kind === 'DENIED' ? { lastAcquiredCoords: null } : {}),
          });
          return;
        }

        if (!geoSupported) {
          if (reqSeq !== activeRequestSeq) return;
          const diag: WebGeoDiagnostics = {
            isSecureContext: isSecure,
            geolocationSupported: false,
            permissionState: 'unsupported',
            errorCode: null,
            reason: 'unsupported',
          };
          logDevGeoDiagnostic('geolocation_unsupported', diag);
          set({
            status: 'UNAVAILABLE',
            failureReason: 'unsupported',
            diagnostics: diag,
            isRetrying: false,
            errorMessage:
              'Geolocation is unavailable in this browser. Please select your starting stop manually.',
          });
          return;
        }

        // Inspect Permissions API for accurate diagnostics & live permission-grant reactivity,
        // WITHOUT short-circuiting getCurrentPosition() so Chrome always re-evaluates/prompts on retry.
        let permissionState: 'granted' | 'prompt' | 'denied' | 'unsupported' = 'unsupported';
        if (navigator.permissions && typeof navigator.permissions.query === 'function') {
          try {
            const permStatus = await navigator.permissions.query({
              name: 'geolocation' as PermissionName,
            });
            if (reqSeq !== activeRequestSeq) return;
            if (
              permStatus.state === 'granted' ||
              permStatus.state === 'prompt' ||
              permStatus.state === 'denied'
            ) {
              permissionState = permStatus.state;
            }
            const onPermChange = () => {
              const nextState = permStatus.state;
              logDevGeoDiagnostic('permission_state_changed', { nextState });
              if (nextState === 'granted') {
                const current = get().status;
                if (current === 'DENIED' || current === 'UNAVAILABLE' || current === 'ERROR') {
                  get().requestLocation();
                }
              }
            };
            if (typeof permStatus.addEventListener === 'function') {
              permStatus.addEventListener('change', onPermChange);
              permissionChangeCleanup = () =>
                permStatus.removeEventListener('change', onPermChange);
            }
          } catch {
            permissionState = 'unsupported';
          }
        }

        logDevGeoDiagnostic('web_acquire_start', {
          isSecureContext: isSecure,
          permissionState,
        });

        // Attempt 1: high accuracy (immediately honors Chrome DevTools Sensors overrides)
        // Attempt 2: standard network/Wi-Fi geolocation fallback if high-accuracy times out or is unavailable
        const webPlans: Array<{ highAccuracy: boolean; timeoutMs: number }> = [
          { highAccuracy: true, timeoutMs: 8000 },
          { highAccuracy: false, timeoutMs: 8000 },
        ];

        for (let i = 0; i < webPlans.length; i++) {
          if (reqSeq !== activeRequestSeq) return;
          const attemptNumber = i + 1;
          if (attemptNumber > 1) {
            set({ isRetrying: true });
            Analytics.logEvent('Location_Retry', { attemptCount: attemptNumber });
          }

          // Re-check Permissions API after attempt 1 if prompt just resolved
          if (
            attemptNumber > 1 &&
            navigator.permissions &&
            typeof navigator.permissions.query === 'function'
          ) {
            try {
              const refreshed = await navigator.permissions.query({
                name: 'geolocation' as PermissionName,
              });
              if (
                refreshed.state === 'granted' ||
                refreshed.state === 'prompt' ||
                refreshed.state === 'denied'
              ) {
                permissionState = refreshed.state;
              }
            } catch {
              // keep previous state
            }
          }

          try {
            const loc = await acquireWebPositionOnce(
              webPlans[i].highAccuracy,
              webPlans[i].timeoutMs,
              { isSecureContext: isSecure, permissionState }
            );
            if (reqSeq !== activeRequestSeq) return;

            const evaluation = LocationQualityEvaluator.evaluate(
              loc,
              attemptNumber === webPlans.length ? 3 : attemptNumber,
              { isWeb: true }
            );
            if (evaluation === 'ACCEPT') {
              finalLocation = loc;
              set({
                diagnostics: {
                  isSecureContext: isSecure,
                  geolocationSupported: true,
                  permissionState: permissionState === 'unsupported' ? 'granted' : permissionState,
                  errorCode: null,
                  reason: null,
                },
              });
              break;
            }
            lastFailure = {
              kind: 'UNAVAILABLE',
              reason: 'position_unavailable',
              message:
                'Browser location accuracy was too coarse to pinpoint a Lagos stop. Try again or select your starting stop manually.',
            };
          } catch (err: any) {
            if (reqSeq !== activeRequestSeq) return;

            // Re-query Permissions API right after rejection so we see the exact post-prompt state
            let postErrPermState = permissionState;
            if (navigator.permissions && typeof navigator.permissions.query === 'function') {
              try {
                const postPerm = await navigator.permissions.query({
                  name: 'geolocation' as PermissionName,
                });
                if (
                  postPerm.state === 'granted' ||
                  postPerm.state === 'prompt' ||
                  postPerm.state === 'denied'
                ) {
                  postErrPermState = postPerm.state;
                }
              } catch {
                // ignore
              }
            }

            const geoErr: GeoAcquireError = isGeoAcquireError(err)
              ? err.rawCode === 1 && postErrPermState === 'granted' && err.reason === 'browser_permission_denied'
                ? classifyWebGeolocationError(
                    { code: 1, message: err.message },
                    { isSecureContext: isSecure, permissionState: 'granted' }
                  )
                : err
              : classifyWebGeolocationError(err, {
                  isSecureContext: isSecure,
                  permissionState: postErrPermState,
                });

            lastFailure = geoErr;

            const diag: WebGeoDiagnostics = {
              isSecureContext: isSecure,
              geolocationSupported: true,
              permissionState: postErrPermState,
              errorCode: geoErr.rawCode ?? null,
              reason: geoErr.reason,
            };
            logDevGeoDiagnostic('web_acquire_error', {
              attemptNumber,
              ...diag,
            });

            // Do not keep retrying hard permission/policy/OS blocks
            if (
              geoErr.kind === 'DENIED' ||
              geoErr.reason === 'os_location_blocked' ||
              geoErr.reason === 'insecure_context' ||
              geoErr.reason === 'permissions_policy'
            ) {
              if (geoErr.kind === 'DENIED') {
                Analytics.logEvent('Permission_Denied');
              }
              set({
                status: geoErr.kind,
                failureReason: geoErr.reason,
                diagnostics: diag,
                isRetrying: false,
                errorMessage: geoErr.message,
                ...(geoErr.kind === 'DENIED' ? { lastAcquiredCoords: null } : {}),
              });
              return;
            }
            if (geoErr.kind === 'TIMEOUT') {
              Analytics.logEvent('GPS_Timeout', { attemptCount: attemptNumber });
            }
          }
        }
      } else {
        // Native iOS & Android acquisition via expo-location
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (reqSeq !== activeRequestSeq) return;

        if (status !== 'granted') {
          Analytics.logEvent('Permission_Denied');
          set({
            status: 'DENIED',
            failureReason: 'browser_permission_denied',
            lastAcquiredCoords: null,
            isRetrying: false,
            errorMessage:
              'Location permission was denied. Grant permission in settings or select your starting stop manually.',
          });
          return;
        }

        if (typeof Location.hasServicesEnabledAsync === 'function') {
          const servicesEnabled = await Location.hasServicesEnabledAsync();
          if (reqSeq !== activeRequestSeq) return;
          if (!servicesEnabled) {
            set({
              status: 'UNAVAILABLE',
              failureReason: 'os_location_blocked',
              isRetrying: false,
              errorMessage:
                'Location services are turned off on your device. Enable GPS in system settings or pick your starting stop manually.',
            });
            return;
          }
        }

        let attemptCount = 0;
        let evaluation = 'RETRY';

        while (evaluation === 'RETRY' && attemptCount < 3) {
          if (reqSeq !== activeRequestSeq) return;
          attemptCount++;
          if (attemptCount > 1) {
            set({ isRetrying: true });
            Analytics.logEvent('Location_Retry', { attemptCount });
            await sleep(attemptCount * 600);
            if (reqSeq !== activeRequestSeq) return;
          }

          try {
            const accuracy =
              attemptCount === 1 ? Location.Accuracy.High : Location.Accuracy.Balanced;
            const location = await acquireNativePositionOnce(accuracy, 8000);
            if (reqSeq !== activeRequestSeq) return;

            evaluation = LocationQualityEvaluator.evaluate(location, attemptCount, {
              isWeb: false,
            });
            if (evaluation === 'ACCEPT') {
              finalLocation = location;
              break;
            }
            lastFailure = {
              kind: 'UNAVAILABLE',
              reason: 'position_unavailable',
              message:
                'GPS accuracy is currently too weak to snap to a Lagos stop. Try again or pick your starting stop manually.',
            };
          } catch (err: any) {
            if (reqSeq !== activeRequestSeq) return;
            const geoErr: GeoAcquireError = isGeoAcquireError(err)
              ? err
              : {
                  kind: 'UNAVAILABLE',
                  reason: 'position_unavailable',
                  message:
                    'Could not acquire a reliable GPS lock. Try again or pick your starting stop manually.',
                };
            lastFailure = geoErr;

            if (geoErr.kind === 'DENIED') {
              Analytics.logEvent('Permission_Denied');
              set({
                status: 'DENIED',
                failureReason: geoErr.reason,
                lastAcquiredCoords: null,
                isRetrying: false,
                errorMessage: geoErr.message,
              });
              return;
            }
            if (geoErr.kind === 'TIMEOUT') {
              Analytics.logEvent('GPS_Timeout', { attemptCount });
            }
          }
        }
      }

      if (reqSeq !== activeRequestSeq) return;

      const allowDemo = isDemoFallbackAllowed();

      if (!finalLocation) {
        if (!allowDemo) {
          const failureStatus: LocationStatus = lastFailure?.kind ?? 'UNAVAILABLE';
          set({
            status: failureStatus,
            failureReason: lastFailure?.reason ?? 'position_unavailable',
            isRetrying: false,
            errorMessage:
              lastFailure?.message ||
              'Could not acquire a reliable GPS lock. Try again or pick your starting stop manually.',
          });
          return;
        }
        finalLocation = {
          coords: {
            latitude: 6.5095,
            longitude: 3.3711,
            accuracy: 15,
            altitude: 0,
            altitudeAccuracy: 0,
            heading: 0,
            speed: 0,
          },
          timestamp: Date.now(),
        } as Location.LocationObject;
      }

      const safeAccuracy =
        typeof finalLocation.coords.accuracy === 'number' &&
        Number.isFinite(finalLocation.coords.accuracy) &&
        finalLocation.coords.accuracy > 0
          ? Math.round(finalLocation.coords.accuracy)
          : 10;

      Analytics.logEvent('Time_To_First_Fix', { duration_ms: Date.now() - startTime });
      set({
        status: 'RESOLVING',
        isRetrying: false,
        errorMessage: null,
        failureReason: null,
        lastAcquiredCoords: {
          latitude: finalLocation.coords.latitude,
          longitude: finalLocation.coords.longitude,
          accuracy: safeAccuracy,
          timestamp: finalLocation.timestamp || Date.now(),
        },
      });

      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      activeResolveAbortController = controller;

      try {
        const response = await apiClient.get('/location/resolve-origin', {
          params: {
            lat: finalLocation.coords.latitude,
            lng: finalLocation.coords.longitude,
            accuracy: safeAccuracy,
          },
          signal: controller?.signal,
        });

        if (reqSeq !== activeRequestSeq) return;
        activeResolveAbortController = null;

        // Backend is authoritative for Lagos service-area eligibility (no polygon logic client-side).
        if (response.data?.data?.in_service_area === false) {
          set({
            status: 'ERROR',
            failureReason: 'unexpected',
            isRetrying: false,
            errorMessage:
              response.data?.data?.service_area_message ||
              'Your current location is outside Lagos State. Rydr supports journeys within Lagos State only — search for a starting point in Lagos instead.',
          });
          return;
        }

        const originObj: OriginObject = { ...response.data.data, isDemoData: false };
        await SecureStore.setItemAsync('cached_origin_object', JSON.stringify(originObj));
        if (reqSeq !== activeRequestSeq) return;

        set({
          status: 'SUCCESS',
          originObject: originObj,
          originSource: 'gps',
          errorMessage: null,
          failureReason: null,
          isRetrying: false,
        });
      } catch (error: any) {
        if (reqSeq !== activeRequestSeq || isAbortOrCancelError(error)) {
          return;
        }
        activeResolveAbortController = null;

        if (!allowDemo) {
          const classified = classifyApiRequestError(error);
          let resolveErrMsg =
            error?.response?.data?.message ||
            'Unable to resolve your location with the Rydr server. Please retry or choose a starting stop manually.';
          if (classified.isOffline) {
            resolveErrMsg =
              'GPS coordinates were acquired, but you appear to be offline. Reconnect or pick a starting stop manually.';
          } else if (classified.kind === 'request_timeout') {
            resolveErrMsg =
              'GPS coordinates were acquired, but matching your nearest stop timed out. Retry or pick a starting stop manually.';
          } else if (classified.kind === 'server_error' || classified.kind === 'gateway_unavailable') {
            resolveErrMsg =
              'GPS coordinates were acquired, but Rydr hit a temporary server error matching your nearest stop. Retry or pick a stop manually.';
          } else if (classified.kind === 'service_unreachable') {
            resolveErrMsg =
              'GPS coordinates were acquired, but Rydr could not reach the server right now. Retry or pick a starting stop manually.';
          }
          set({
            status: 'ERROR',
            failureReason: 'unexpected',
            isRetrying: false,
            errorMessage: resolveErrMsg,
          });
          return;
        }
        const fallbackOrigin: OriginObject = {
          id: 'lag-yaba',
          name: 'Yaba Bus Terminal (Preview Origin)',
          latitude: finalLocation.coords.latitude,
          longitude: finalLocation.coords.longitude,
          type: 'Bus Stop',
          accuracy_meters: safeAccuracy,
          snapped: true,
          distance_to_bus_stop: 0,
          bus_stop_id: 'lag-yaba',
          confidence_score: 0.85,
          resolved_address: 'Yaba, Lagos Mainland',
          isDemoData: true,
        };
        await SecureStore.setItemAsync('cached_origin_object', JSON.stringify(fallbackOrigin));
        if (reqSeq !== activeRequestSeq) return;

        set({
          status: 'SUCCESS',
          originObject: fallbackOrigin,
          originSource: 'gps',
          errorMessage: null,
          failureReason: null,
          isRetrying: false,
        });
      }
    } catch {
      if (reqSeq !== activeRequestSeq) return;
      set({
        status: 'ERROR',
        failureReason: 'unexpected',
        isRetrying: false,
        errorMessage:
          'An unexpected error occurred while determining your location. Try again or pick a starting stop manually.',
      });
    }
  },

  cancelRequest: () => {
    activeRequestSeq++;
    clearPermissionListener();
    if (activeResolveAbortController) {
      activeResolveAbortController.abort();
      activeResolveAbortController = null;
    }
    set({ status: 'IDLE', isRetrying: false });
  },

  setManualOrigin: async (origin: OriginObject) => {
    activeRequestSeq++;
    clearPermissionListener();
    if (activeResolveAbortController) {
      activeResolveAbortController.abort();
      activeResolveAbortController = null;
    }
    Analytics.logEvent('Manual_Location_Selected', { name: origin.name });
    await SecureStore.setItemAsync('cached_origin_object', JSON.stringify(origin));
    set({
      status: 'SUCCESS',
      originObject: origin,
      originSource: 'manual',
      lastAcquiredCoords: null,
      errorMessage: null,
      failureReason: null,
      isRetrying: false,
    });
  },

  loadCachedOrigin: async () => {
    try {
      const cached = await SecureStore.getItemAsync('cached_origin_object');
      if (cached) {
        set({ originObject: JSON.parse(cached), originSource: 'cached' });
      }
    } catch {
      // ignore
    }
  },
}));
