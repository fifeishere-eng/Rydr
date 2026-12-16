import { create } from 'zustand';
import { SafeStorage as SecureStore } from '../utils/storage';
import { apiClient } from '../api/client';
import { registerPostAuthSyncHook, useAuthStore } from './useAuthStore';
import { Analytics } from '../utils/analytics';
import {
  reconcileRecentDestinations,
  reconcileSavedLocations,
} from '../utils/savedPlacesSync';
import { classifyApiRequestError } from '../utils/locationSearch';

export interface Location {
  id?: string;
  name?: string;
  address: string;
  city?: string;
  latitude: number;
  longitude: number;
  last_visited_at?: string;
  category?: string;
  isTransitStop?: boolean;
  busStopId?: string | null;
  syncPending?: boolean;
}

export interface NearbyStop {
  id: string;
  name: string;
  stop_type: string;
  category: 'bus_stop' | 'bus_terminal' | string;
  category_label: string;
  administrative_area?: string | null;
  city: string;
  latitude: number;
  longitude: number;
  distance_meters: number;
  walk_minutes: number;
  modes: string[];
  route_count: number;
  connected_to_network: boolean;
}

export interface ActiveJourney {
  id: string;
  origin_address: string;
  destination_address: string;
  status: string;
  started_at: string;
}

export interface SavePlaceInput {
  id?: string;
  name: string;
  address: string;
  city?: string;
  latitude: number;
  longitude: number;
  category?: string;
  isTransitStop?: boolean;
  busStopId?: string | null;
}

interface DashboardState {
  activeJourneys: ActiveJourney[];
  recentDestinations: Location[];
  savedLocations: Location[];
  nearbyStops: NearbyStop[];
  nearbyStopsLoading: boolean;
  nearbyStopsError: string | null;
  isLoading: boolean;
  error: string | null;
  isOffline: boolean;
  isDemoData: boolean;

  fetchDashboardData: () => Promise<void>;
  fetchNearbyStops: (lat: number, lng: number) => Promise<void>;
  clearNearbyStops: () => void;
  addRecentDestinationLocal: (location: Location) => Promise<void>;
  clearRecentDestinations: () => Promise<void>;
  savePlace: (input: SavePlaceInput) => Promise<Location>;
  removeSavedPlace: (id: string) => Promise<void>;
}

const LOCAL_SAVED_KEY = 'local_saved_locations';
const LOCAL_RECENTS_KEY = 'local_recent_destinations';
const LOCAL_DELETED_SAVED_IDS_KEY = 'local_deleted_saved_place_ids';

function safeParseArray<T>(raw: string | null): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export const useDashboardStore = create<DashboardState>((set, get) => ({
  activeJourneys: [],
  recentDestinations: [],
  savedLocations: [],
  nearbyStops: [],
  nearbyStopsLoading: false,
  nearbyStopsError: null,
  isLoading: false,
  error: null,
  isOffline: false,
  isDemoData: false,

  fetchDashboardData: async () => {
    try {
      set({ isLoading: true, error: null });
      const { user, token } = useAuthStore.getState();

      if (!user) {
        set({ isLoading: false });
        return;
      }

      // Guest users (or unauthenticated sessions): read strictly real user-saved local records (ZERO fabricated demo data)
      if (user.is_guest || !token) {
        const localRecentStr = await SecureStore.getItemAsync(LOCAL_RECENTS_KEY);
        const localSavedStr = await SecureStore.getItemAsync(LOCAL_SAVED_KEY);
        set({
          activeJourneys: [],
          recentDestinations: safeParseArray<Location>(localRecentStr),
          savedLocations: safeParseArray<Location>(localSavedStr),
          isLoading: false,
          isOffline: false,
          isDemoData: false,
        });
        Analytics.logEvent('Dashboard_Viewed', { mode: 'guest' });
        return;
      }

      try {
        const response = await apiClient.get('/dashboard/summary');
        const data = response.data?.data || {};
        const remoteSaved: Location[] = Array.isArray(data.saved_locations)
          ? data.saved_locations
          : [];
        const remoteRecents: Location[] = Array.isArray(data.recent_destinations)
          ? data.recent_destinations
          : [];

        const existingLocalSaved = safeParseArray<Location>(
          await SecureStore.getItemAsync(LOCAL_SAVED_KEY)
        );
        const pendingDeletedIds = safeParseArray<string>(
          await SecureStore.getItemAsync(LOCAL_DELETED_SAVED_IDS_KEY)
        );
        const existingLocalRecents = safeParseArray<Location>(
          await SecureStore.getItemAsync(LOCAL_RECENTS_KEY)
        );

        const plan = reconcileSavedLocations({
          localSaved: existingLocalSaved,
          remoteSaved,
          pendingDeletedIds,
        });

        let finalSaved: Location[] = [...plan.merged];
        const remainingDeletedIds = new Set(pendingDeletedIds);

        for (const toDeleteId of plan.toDeleteIds) {
          try {
            await apiClient.delete(`/dashboard/saved-places/${encodeURIComponent(toDeleteId)}`);
            remainingDeletedIds.delete(toDeleteId);
          } catch {
            // Keep ID queued for next online sync
          }
        }

        for (const toCreate of plan.toCreate) {
          try {
            const createdResp = await apiClient.post('/dashboard/saved-places', {
              name: toCreate.name || 'Saved Place',
              address: toCreate.address,
              latitude: toCreate.latitude,
              longitude: toCreate.longitude,
              city: toCreate.city || 'Lagos',
            });
            const cloudRecord = createdResp.data?.data;
            if (cloudRecord) {
              const syncedRecord: Location = { ...toCreate, ...cloudRecord, syncPending: false };
              finalSaved = finalSaved.map((loc) =>
                loc.id === toCreate.id ||
                ((loc.name || '').trim().toLowerCase() ===
                  (toCreate.name || '').trim().toLowerCase() &&
                  loc.address === toCreate.address)
                  ? syncedRecord
                  : loc
              );
            }
          } catch {
            // Retain local-only item with syncPending: true
          }
        }

        for (const toUpdate of plan.toUpdate) {
          if (!toUpdate.id) continue;
          try {
            const updatedResp = await apiClient.put(
              `/dashboard/saved-places/${encodeURIComponent(toUpdate.id)}`,
              {
                name: toUpdate.name,
                address: toUpdate.address,
                latitude: toUpdate.latitude,
                longitude: toUpdate.longitude,
                city: toUpdate.city || 'Lagos',
              }
            );
            const cloudRecord = updatedResp.data?.data;
            if (cloudRecord) {
              const syncedRecord: Location = { ...toUpdate, ...cloudRecord, syncPending: false };
              finalSaved = finalSaved.map((loc) => (loc.id === toUpdate.id ? syncedRecord : loc));
            }
          } catch {
            // Retain pending local edit
          }
        }

        const finalRecents = reconcileRecentDestinations(existingLocalRecents, remoteRecents, 6);

        await SecureStore.setItemAsync(
          'cached_dashboard',
          JSON.stringify({
            ...data,
            saved_locations: finalSaved,
            recent_destinations: finalRecents,
          })
        );
        await SecureStore.setItemAsync(LOCAL_SAVED_KEY, JSON.stringify(finalSaved));
        await SecureStore.setItemAsync(LOCAL_RECENTS_KEY, JSON.stringify(finalRecents));
        await SecureStore.setItemAsync(
          LOCAL_DELETED_SAVED_IDS_KEY,
          JSON.stringify([...remainingDeletedIds])
        );

        set({
          activeJourneys: data.active_journeys || [],
          recentDestinations: finalRecents,
          savedLocations: finalSaved,
          isLoading: false,
          isOffline: false,
          isDemoData: false,
        });
        Analytics.logEvent('Dashboard_Viewed', { mode: 'authenticated' });
      } catch (err: any) {
        const classified = classifyApiRequestError(err);
        const localRecentStr = await SecureStore.getItemAsync(LOCAL_RECENTS_KEY);
        const localSavedStr = await SecureStore.getItemAsync(LOCAL_SAVED_KEY);
        const localSaved = safeParseArray<Location>(localSavedStr);
        const localRecents = safeParseArray<Location>(localRecentStr);

        if (classified.kind === 'auth_required') {
          set({
            activeJourneys: [],
            recentDestinations: localRecents,
            savedLocations: localSaved,
            isLoading: false,
            isOffline: false,
            isDemoData: false,
            error: 'Sign in again to sync saved places across devices.',
          });
          return;
        }

        const cachedStr = await SecureStore.getItemAsync('cached_dashboard');
        let cachedData: any = null;
        if (cachedStr) {
          try {
            cachedData = JSON.parse(cachedStr);
          } catch {
            cachedData = null;
          }
        }

        const hydratedJourneys = cachedData?.active_journeys || [];
        const hydratedRecents =
          localRecents.length > 0 ? localRecents : cachedData?.recent_destinations || [];
        const hydratedSaved =
          localSaved.length > 0 ? localSaved : cachedData?.saved_locations || [];

        if (classified.isOffline) {
          set({
            activeJourneys: hydratedJourneys,
            recentDestinations: hydratedRecents,
            savedLocations: hydratedSaved,
            isLoading: false,
            isOffline: true,
            isDemoData: false,
            error: cachedData
              ? null
              : 'No internet connection. Showing saved places stored on this device.',
          });
          if (cachedData) {
            Analytics.logEvent('Dashboard_Viewed', { mode: 'offline_cache' });
          }
          return;
        }

        // Backend 5xx, gateway outage, timeout, or transport failure while online:
        // preserve local saved places WITHOUT falsely claiming "No internet connection".
        set({
          activeJourneys: hydratedJourneys,
          recentDestinations: hydratedRecents,
          savedLocations: hydratedSaved,
          isLoading: false,
          isOffline: false,
          isDemoData: false,
          error:
            classified.kind === 'request_timeout'
              ? 'Account sync timed out. Saved places stored on this device remain available.'
              : 'Account sync is temporarily unavailable due to a server issue. Saved places stored on this device remain available.',
        });
      }
    } catch (e: any) {
      set({ error: e.message || 'Unable to load dashboard right now.', isLoading: false });
    }
  },

  fetchNearbyStops: async (lat: number, lng: number) => {
    set({ nearbyStopsLoading: true, nearbyStopsError: null });
    try {
      const response = await apiClient.get('/location/nearby-stops', {
        params: {
          lat: Number(lat.toFixed(5)),
          lng: Number(lng.toFixed(5)),
          limit: 5,
          radius_meters: 5000,
        },
      });
      const stops: NearbyStop[] = Array.isArray(response.data?.data) ? response.data.data : [];
      set({
        nearbyStops: stops,
        nearbyStopsLoading: false,
        nearbyStopsError: null,
      });
    } catch (err: any) {
      const classified = classifyApiRequestError(err);
      let nearbyStopsError = 'Could not load nearby transit stops right now.';
      if (classified.isOffline) {
        nearbyStopsError = 'Unable to load nearby stops while offline.';
      } else if (classified.kind === 'request_timeout') {
        nearbyStopsError = 'Loading nearby stops timed out. Pull to refresh to try again.';
      } else if (classified.kind === 'server_error' || classified.kind === 'gateway_unavailable') {
        nearbyStopsError =
          'Could not load nearby transit stops due to a temporary server error. Try again shortly.';
      } else if (classified.kind === 'service_unreachable') {
        nearbyStopsError =
          'Could not reach the Rydr server to load nearby stops right now. Try again shortly.';
      }
      set({
        nearbyStops: [],
        nearbyStopsLoading: false,
        nearbyStopsError,
      });
    }
  },

  clearNearbyStops: () => set({ nearbyStops: [], nearbyStopsLoading: false, nearbyStopsError: null }),

  addRecentDestinationLocal: async (location: Location) => {
    const { recentDestinations } = get();
    const filtered = recentDestinations.filter(
      (r) =>
        !(
          (location.id && r.id === location.id) ||
          (r.name && location.name && r.name.toLowerCase() === location.name.toLowerCase()) ||
          r.address === location.address
        )
    );
    const enriched: Location = {
      ...location,
      id: location.id || `recent-${Date.now()}`,
      last_visited_at: new Date().toISOString(),
    };
    const newRecent = [enriched, ...filtered].slice(0, 6);
    set({ recentDestinations: newRecent });
    await SecureStore.setItemAsync(LOCAL_RECENTS_KEY, JSON.stringify(newRecent));

    const { user, token } = useAuthStore.getState();
    if (user && !user.is_guest && token) {
      try {
        await apiClient.post('/dashboard/recent-destinations', {
          address: enriched.name || enriched.address,
          latitude: enriched.latitude,
          longitude: enriched.longitude,
          city: enriched.city || 'Lagos',
        });
      } catch {
        // Local record already persisted
      }
    }
  },

  clearRecentDestinations: async () => {
    set({ recentDestinations: [] });
    await SecureStore.setItemAsync(LOCAL_RECENTS_KEY, JSON.stringify([]));
  },

  savePlace: async (input: SavePlaceInput) => {
    const cleanedName = input.name.trim();
    const cleanedAddress = input.address.trim();
    const { user, token } = useAuthStore.getState();
    const current = get().savedLocations;

    let savedRecord: Location = {
      id: input.id || `saved-${Date.now()}`,
      name: cleanedName,
      address: cleanedAddress,
      city: input.city || 'Lagos',
      latitude: input.latitude,
      longitude: input.longitude,
      category: input.category,
      isTransitStop: input.isTransitStop,
      busStopId: input.busStopId ?? null,
      syncPending: true,
    };

    if (user && !user.is_guest && token) {
      try {
        if (input.id && !input.id.startsWith('saved-')) {
          const resp = await apiClient.put(`/dashboard/saved-places/${encodeURIComponent(input.id)}`, {
            name: cleanedName,
            address: cleanedAddress,
            latitude: input.latitude,
            longitude: input.longitude,
            city: input.city || 'Lagos',
          });
          if (resp.data?.data) {
            savedRecord = { ...savedRecord, ...resp.data.data, syncPending: false };
          }
        } else {
          const resp = await apiClient.post('/dashboard/saved-places', {
            name: cleanedName,
            address: cleanedAddress,
            latitude: input.latitude,
            longitude: input.longitude,
            city: input.city || 'Lagos',
          });
          if (resp.data?.data) {
            savedRecord = { ...savedRecord, ...resp.data.data, syncPending: false };
          }
        }
      } catch {
        // Still save locally with syncPending: true so offline/expired sessions reconcile later
      }
    }

    const updated = [
      savedRecord,
      ...current.filter(
        (loc) =>
          loc.id !== input.id &&
          loc.id !== savedRecord.id &&
          (loc.name || '').toLowerCase() !== cleanedName.toLowerCase()
      ),
    ];

    set({ savedLocations: updated });
    await SecureStore.setItemAsync(LOCAL_SAVED_KEY, JSON.stringify(updated));
    Analytics.logEvent('Saved_Place_Updated', { label_kind: cleanedName.toLowerCase() });
    return savedRecord;
  },

  removeSavedPlace: async (id: string) => {
    const current = get().savedLocations;
    const updated = current.filter((loc) => loc.id !== id);
    set({ savedLocations: updated });
    await SecureStore.setItemAsync(LOCAL_SAVED_KEY, JSON.stringify(updated));

    const { user, token } = useAuthStore.getState();
    if (!id.startsWith('saved-')) {
      let deletedOnServer = false;
      if (user && !user.is_guest && token) {
        try {
          await apiClient.delete(`/dashboard/saved-places/${encodeURIComponent(id)}`);
          deletedOnServer = true;
        } catch {
          deletedOnServer = false;
        }
      }
      if (!deletedOnServer) {
        const queued = safeParseArray<string>(
          await SecureStore.getItemAsync(LOCAL_DELETED_SAVED_IDS_KEY)
        );
        if (!queued.includes(id)) {
          await SecureStore.setItemAsync(
            LOCAL_DELETED_SAVED_IDS_KEY,
            JSON.stringify([...queued, id])
          );
        }
      }
    }
    Analytics.logEvent('Saved_Place_Removed');
  },
}));

if (typeof registerPostAuthSyncHook === 'function') {
  registerPostAuthSyncHook(async () => {
    await useDashboardStore.getState().fetchDashboardData();
  });
}
