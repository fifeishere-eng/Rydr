import { create } from 'zustand';
import { SafeStorage as SecureStore } from '../utils/storage';
import { apiClient } from '../api/client';
import { useAuthStore } from './useAuthStore';
import { isDemoFallbackAllowed } from './useSettingsStore';
import { Analytics } from '../utils/analytics';
import { MOCK_TRANSIT_ENV } from '../utils/mock-data';

export interface Location {
  id?: string;
  name?: string;
  address: string;
  latitude: number;
  longitude: number;
  last_visited_at?: string;
}

export interface ActiveJourney {
  id: string;
  origin_address: string;
  destination_address: string;
  status: string;
  started_at: string;
}

interface DashboardState {
  activeJourneys: ActiveJourney[];
  recentDestinations: Location[];
  savedLocations: Location[];
  isLoading: boolean;
  error: string | null;
  isOffline: boolean;
  isDemoData: boolean;

  fetchDashboardData: () => Promise<void>;
  addRecentDestinationLocal: (location: Location) => Promise<void>;
}

export const useDashboardStore = create<DashboardState>((set, get) => ({
  activeJourneys: [],
  recentDestinations: [],
  savedLocations: [],
  isLoading: false,
  error: null,
  isOffline: false,
  isDemoData: false,

  fetchDashboardData: async () => {
    try {
      set({ isLoading: true, error: null });
      const { user } = useAuthStore.getState();

      if (!user) {
        set({ isLoading: false });
        return;
      }

      if (user.is_guest) {
        const localRecentStr = await SecureStore.getItemAsync('local_recent_destinations');
        const localSavedStr = await SecureStore.getItemAsync('local_saved_locations');
        const allowDemo = isDemoFallbackAllowed();

        const saved = localSavedStr
          ? JSON.parse(localSavedStr)
          : allowDemo
            ? [
                {
                  id: 'lag-oshodi',
                  name: 'Oshodi',
                  address: 'Oshodi Transport Interchange',
                  latitude: 6.5568,
                  longitude: 3.3488,
                },
                {
                  id: 'lag-cms',
                  name: 'CMS',
                  address: 'CMS Bus Terminal, Marina',
                  latitude: 6.4531,
                  longitude: 3.3889,
                },
                {
                  id: 'lag-vi',
                  name: 'Work (VI)',
                  address: 'Victoria Island (Adeola Odeku)',
                  latitude: 6.4281,
                  longitude: 3.4219,
                },
              ]
            : [];

        const recents = localRecentStr
          ? JSON.parse(localRecentStr)
          : allowDemo
            ? [
                {
                  id: 'lag-yaba',
                  name: 'Yaba Bus Terminal',
                  address: 'Yaba, Lagos Mainland',
                  latitude: 6.5095,
                  longitude: 3.3711,
                },
                {
                  id: 'lag-lekki1',
                  name: 'Lekki Phase 1',
                  address: 'Admiralty Way, Eti-Osa',
                  latitude: 6.4474,
                  longitude: 3.4723,
                },
              ]
            : [];

        set({
          activeJourneys: [],
          recentDestinations: recents,
          savedLocations: saved,
          isLoading: false,
          isOffline: false,
          isDemoData: !localSavedStr && !localRecentStr && allowDemo,
        });

        Analytics.logEvent('Dashboard_Viewed', { mode: 'guest' });
        return;
      }

      try {
        const response = await apiClient.get('/dashboard/summary');
        const data = response.data.data;

        await SecureStore.setItemAsync('cached_dashboard', JSON.stringify(data));

        set({
          activeJourneys: data.active_journeys || [],
          recentDestinations: data.recent_destinations || [],
          savedLocations: data.saved_locations || [],
          isLoading: false,
          isOffline: false,
          isDemoData: false,
        });

        Analytics.logEvent('Dashboard_Viewed', { mode: 'authenticated' });
      } catch (err: any) {
        const statusCode = err?.response?.status;
        if (statusCode === 401 || statusCode === 403 || statusCode === 503) {
          set({
            activeJourneys: [],
            recentDestinations: [],
            savedLocations: [],
            isLoading: false,
            isOffline: false,
            isDemoData: false,
            error:
              statusCode === 503
                ? 'Account sync is temporarily unavailable. You can still search routes or continue as a guest.'
                : 'Your session needs authentication to sync saved stops and history.',
          });
          return;
        }
        const cachedStr = await SecureStore.getItemAsync('cached_dashboard');
        if (cachedStr) {
          const data = JSON.parse(cachedStr);
          set({
            activeJourneys: data.active_journeys || [],
            recentDestinations: data.recent_destinations || [],
            savedLocations: data.saved_locations || [],
            isLoading: false,
            isOffline: true,
            isDemoData: false,
          });
          Analytics.logEvent('Dashboard_Viewed', { mode: 'offline_cache' });
        } else {
          const allowDemo = isDemoFallbackAllowed();
          if (allowDemo) {
            set({
              activeJourneys: [],
              recentDestinations: [
                {
                  id: MOCK_TRANSIT_ENV.stops[1].id,
                  name: MOCK_TRANSIT_ENV.stops[1].name,
                  address: `${MOCK_TRANSIT_ENV.stops[1].name} · ${MOCK_TRANSIT_ENV.stops[1].zone}`,
                  latitude: MOCK_TRANSIT_ENV.stops[1].lat,
                  longitude: MOCK_TRANSIT_ENV.stops[1].lng,
                },
                {
                  id: MOCK_TRANSIT_ENV.stops[3].id,
                  name: MOCK_TRANSIT_ENV.stops[3].name,
                  address: `${MOCK_TRANSIT_ENV.stops[3].name} · ${MOCK_TRANSIT_ENV.stops[3].zone}`,
                  latitude: MOCK_TRANSIT_ENV.stops[3].lat,
                  longitude: MOCK_TRANSIT_ENV.stops[3].lng,
                },
              ],
              savedLocations: [
                {
                  id: MOCK_TRANSIT_ENV.stops[0].id,
                  name: 'Home',
                  address: MOCK_TRANSIT_ENV.stops[0].name,
                  latitude: MOCK_TRANSIT_ENV.stops[0].lat,
                  longitude: MOCK_TRANSIT_ENV.stops[0].lng,
                },
                {
                  id: MOCK_TRANSIT_ENV.stops[2].id,
                  name: 'Work',
                  address: MOCK_TRANSIT_ENV.stops[2].name,
                  latitude: MOCK_TRANSIT_ENV.stops[2].lat,
                  longitude: MOCK_TRANSIT_ENV.stops[2].lng,
                },
              ],
              isLoading: false,
              isOffline: true,
              isDemoData: true,
              error: null,
            });
          } else {
            set({
              activeJourneys: [],
              recentDestinations: [],
              savedLocations: [],
              isLoading: false,
              isOffline: true,
              isDemoData: false,
              error: 'Unable to reach Rydr servers. Pull to refresh when back online.',
            });
          }
        }
      }
    } catch (e: any) {
      set({ error: e.message || 'An error occurred', isLoading: false });
    }
  },

  addRecentDestinationLocal: async (location: Location) => {
    const { recentDestinations } = get();
    const filtered = recentDestinations.filter((r) => r.id !== location.id && r.address !== location.address);
    const newRecent = [location, ...filtered].slice(0, 5);
    set({ recentDestinations: newRecent });
    await SecureStore.setItemAsync('local_recent_destinations', JSON.stringify(newRecent));
  },
}));
