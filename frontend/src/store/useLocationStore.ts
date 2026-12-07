import { create } from 'zustand';
import * as Location from 'expo-location';
import { SafeStorage as SecureStore } from '../utils/storage';
import { apiClient } from '../api/client';
import { isDemoFallbackAllowed } from './useSettingsStore';
import { Analytics } from '../utils/analytics';
import { LocationQualityEvaluator } from '../utils/LocationQualityEvaluator';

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

interface LocationState {
  status: 'IDLE' | 'ACQUIRING' | 'RESOLVING' | 'SUCCESS' | 'ERROR' | 'DENIED';
  errorMessage: string | null;
  originObject: OriginObject | null;
  isRetrying: boolean;

  requestLocation: () => Promise<void>;
  cancelRequest: () => void;
  setManualOrigin: (origin: OriginObject) => Promise<void>;
  loadCachedOrigin: () => Promise<void>;
}

let activeRequest: any = null;

export const useLocationStore = create<LocationState>((set) => ({
  status: 'IDLE',
  errorMessage: null,
  originObject: null,
  isRetrying: false,

  requestLocation: async () => {
    set({ status: 'ACQUIRING', errorMessage: null, isRetrying: false });
    Analytics.logEvent('Current_Location_Requested');
    const startTime = Date.now();

    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        Analytics.logEvent('Permission_Denied');
        set({
          status: 'DENIED',
          errorMessage: 'Location permission was denied. You can grant permission or choose your starting point manually.',
        });
        return;
      }

      let attemptCount = 0;
      let finalLocation: Location.LocationObject | null = null;
      let evaluation = 'RETRY';

      while (evaluation === 'RETRY' && attemptCount < 3) {
        attemptCount++;
        if (attemptCount > 1) {
          set({ isRetrying: true });
          Analytics.logEvent('Location_Retry', { attemptCount });
          await new Promise((resolve) => setTimeout(resolve, attemptCount * 800));
        }

        try {
          activeRequest = Location.getCurrentPositionAsync({
            accuracy: Location.Accuracy.High,
          });
          const timeoutPromise = new Promise((_, reject) =>
            setTimeout(() => reject(new Error('GPS_Timeout')), 8000)
          );
          const location = (await Promise.race([activeRequest, timeoutPromise])) as Location.LocationObject;
          evaluation = LocationQualityEvaluator.evaluate(location, attemptCount);
          if (evaluation === 'ACCEPT') {
            finalLocation = location;
            break;
          }
        } catch (e: any) {
          if (e.message === 'GPS_Timeout') {
            Analytics.logEvent('GPS_Timeout', { attemptCount });
          }
        }
      }

      const allowDemo = isDemoFallbackAllowed();

      if (!finalLocation) {
        if (!allowDemo) {
          set({
            status: 'ERROR',
            isRetrying: false,
            errorMessage: 'Could not acquire a reliable GPS lock. Try again or pick your starting stop manually.',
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

      Analytics.logEvent('Time_To_First_Fix', { duration_ms: Date.now() - startTime });
      set({ status: 'RESOLVING' });

      try {
        const response = await apiClient.get('/location/resolve-origin', {
          params: {
            lat: finalLocation.coords.latitude,
            lng: finalLocation.coords.longitude,
            accuracy: finalLocation.coords.accuracy || 50,
          },
        });
        const originObj: OriginObject = { ...response.data.data, isDemoData: false };
        await SecureStore.setItemAsync('cached_origin_object', JSON.stringify(originObj));
        set({ status: 'SUCCESS', originObject: originObj, isRetrying: false });
      } catch (error: any) {
        if (!allowDemo) {
          set({
            status: 'ERROR',
            isRetrying: false,
            errorMessage:
              error?.response?.data?.message ||
              'Unable to resolve your location with the Rydr server. Please retry or choose a starting stop manually.',
          });
          return;
        }
        const fallbackOrigin: OriginObject = {
          id: 'lag-yaba',
          name: 'Yaba Bus Terminal (Preview Origin)',
          latitude: finalLocation.coords.latitude,
          longitude: finalLocation.coords.longitude,
          type: 'Bus Stop',
          accuracy_meters: finalLocation.coords.accuracy || 25,
          snapped: true,
          distance_to_bus_stop: 0,
          bus_stop_id: 'lag-yaba',
          confidence_score: 0.85,
          resolved_address: 'Yaba, Lagos Mainland',
          isDemoData: true,
        };
        await SecureStore.setItemAsync('cached_origin_object', JSON.stringify(fallbackOrigin));
        set({ status: 'SUCCESS', originObject: fallbackOrigin, isRetrying: false });
      }
    } catch {
      set({
        status: 'ERROR',
        isRetrying: false,
        errorMessage: 'Unable to determine your location. Please try again or pick a stop manually.',
      });
    }
  },

  cancelRequest: () => {
    set({ status: 'IDLE', isRetrying: false });
  },

  setManualOrigin: async (origin: OriginObject) => {
    Analytics.logEvent('Manual_Location_Selected', { name: origin.name });
    await SecureStore.setItemAsync('cached_origin_object', JSON.stringify(origin));
    set({ status: 'SUCCESS', originObject: origin, errorMessage: null });
  },

  loadCachedOrigin: async () => {
    try {
      const cached = await SecureStore.getItemAsync('cached_origin_object');
      if (cached) {
        set({ originObject: JSON.parse(cached) });
      }
    } catch {
      // ignore
    }
  },
}));
