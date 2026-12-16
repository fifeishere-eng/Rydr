import { create } from 'zustand';
import { SafeStorage as SecureStore } from '../utils/storage';
import { apiClient } from '../api/client';
import { useAuthStore } from './useAuthStore';
import { isDemoFallbackAllowed } from './useSettingsStore';
import { Analytics } from '../utils/analytics';
import { MOCK_TRANSIT_ENV } from '../utils/mock-data';
import {
  classifyApiRequestError,
  normalizeSearchResult,
  ResolveAddressOutcome,
  resolveTypedAddressQuery,
} from '../utils/locationSearch';

export type LocationCategory =
  | 'entrance'
  | 'address'
  | 'street'
  | 'neighbourhood'
  | 'landmark'
  | 'place'
  | 'bus_stop'
  | 'bus_terminal'
  | 'saved'
  | 'manual_pin';

export type LocationPrecision =
  | 'entrance'
  | 'building'
  | 'street'
  | 'neighbourhood'
  | 'area_centroid'
  | 'bus_stop'
  | 'manual_pin';

export type LocationConfidence = 'high' | 'medium' | 'low';

export interface AddressComponents {
  housenumber?: string | null;
  street?: string | null;
  neighbourhood?: string | null;
  district?: string | null;
  city?: string | null;
  lga?: string | null;
  state?: string | null;
  country?: string | null;
}

export interface SearchResult {
  id: string;
  name: string;
  type: string;
  latitude: number;
  longitude: number;
  relevance_score?: number;
  subtitle?: string | null;
  category?: LocationCategory | string;
  category_label?: string | null;
  precision?: LocationPrecision | string;
  precision_note?: string | null;
  is_exact?: boolean;
  confidence?: LocationConfidence | string;
  needs_pin_confirmation?: boolean;
  spelling_corrected?: boolean;
  provider?: string | null;
  provider_id?: string | null;
  attribution?: string | null;
  address_components?: AddressComponents | null;
  is_transit_stop?: boolean;
  bus_stop_id?: string | null;
  isDemoData?: boolean;
  service_area_status?: 'valid' | 'outside_service_area' | 'invalid_coordinates' | string;
}

export type SearchProviderStatus =
  | 'idle'
  | 'ok'
  | 'local_only'
  | 'unavailable'
  | 'rate_limited'
  | 'disabled'
  | 'offline';

export type SearchServiceAreaStatus =
  | 'valid'
  | 'outside_service_area'
  | 'unresolved'
  | 'invalid_coordinates';

interface CachedSearchEntry {
  suggestions: SearchResult[];
  savedLocations: SearchResult[];
  providerStatus: SearchProviderStatus;
  providerMessage: string | null;
  resolutionNote: string | null;
  matchedQuery: string | null;
  housenumberMatched: boolean | null;
  spellingCorrected: boolean | null;
  attribution: string | null;
  serviceAreaStatus: SearchServiceAreaStatus;
  serviceAreaMessage: string | null;
  cachedAt: number;
}

interface SearchState {
  query: string;
  isSearching: boolean;
  hasCompletedQuery: boolean;
  suggestions: SearchResult[];
  savedLocations: SearchResult[];
  recentSearches: SearchResult[];
  popularDestinations: SearchResult[];
  isDemoFallback: boolean;
  isOffline: boolean;
  providerStatus: SearchProviderStatus;
  providerMessage: string | null;
  resolutionNote: string | null;
  matchedQuery: string | null;
  housenumberMatched: boolean | null;
  spellingCorrected: boolean | null;
  attribution: string | null;
  serviceAreaStatus: SearchServiceAreaStatus;
  serviceAreaMessage: string | null;
  errorMessage: string | null;

  setQuery: (query: string, biasCoords?: { latitude: number; longitude: number } | null) => void;
  retrySearch: (biasCoords?: { latitude: number; longitude: number } | null) => void;
  resolveAddressNow: (
    rawQuery: string,
    biasCoords?: { latitude: number; longitude: number } | null
  ) => Promise<ResolveAddressOutcome>;
  clearSearch: () => void;
  fetchPopularDestinations: () => Promise<void>;
  fetchHistory: () => Promise<void>;
  saveToHistory: (result: SearchResult, source: string) => Promise<void>;
  clearHistory: () => Promise<void>;
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const DEBOUNCE_MS = 320;

let searchTimeout: ReturnType<typeof setTimeout> | null = null;
let abortController: AbortController | null = null;
let requestSequence = 0;
const searchCache: Record<string, CachedSearchEntry> = {};

function buildCacheKey(
  normalizedQuery: string,
  biasCoords?: { latitude: number; longitude: number } | null
): string {
  const biasPart = biasCoords
    ? `${biasCoords.latitude.toFixed(2)},${biasCoords.longitude.toFixed(2)}`
    : 'lagos';
  return `${normalizedQuery}|${biasPart}`;
}

export function clearSearchMemoryCache(): void {
  for (const key of Object.keys(searchCache)) {
    delete searchCache[key];
  }
}

export const useSearchStore = create<SearchState>((set, get) => {
  const executeSearch = async (
    rawQuery: string,
    biasCoords?: { latitude: number; longitude: number } | null,
    bypassCache: boolean = false
  ) => {
    const normalizedQuery = rawQuery.toLowerCase().trim().replace(/\s+/g, ' ');
    if (!normalizedQuery) {
      set({
        suggestions: [],
        isSearching: false,
        hasCompletedQuery: false,
        providerStatus: 'idle',
        providerMessage: null,
        resolutionNote: null,
        matchedQuery: null,
        housenumberMatched: null,
        spellingCorrected: null,
        attribution: null,
        serviceAreaStatus: 'valid',
        serviceAreaMessage: null,
        errorMessage: null,
        isOffline: false,
      });
      return;
    }

    const cacheKey = buildCacheKey(normalizedQuery, biasCoords);
    const cached = !bypassCache ? searchCache[cacheKey] : undefined;
    if (cached && Date.now() - cached.cachedAt < CACHE_TTL_MS) {
      set({
        suggestions: cached.suggestions,
        savedLocations: cached.savedLocations,
        isSearching: false,
        hasCompletedQuery: true,
        isDemoFallback: false,
        isOffline: false,
        providerStatus: cached.providerStatus,
        providerMessage: cached.providerMessage,
        resolutionNote: cached.resolutionNote,
        matchedQuery: cached.matchedQuery,
        housenumberMatched: cached.housenumberMatched,
        spellingCorrected: cached.spellingCorrected,
        attribution: cached.attribution,
        serviceAreaStatus: cached.serviceAreaStatus,
        serviceAreaMessage: cached.serviceAreaMessage,
        errorMessage: null,
      });
      Analytics.logEvent('Autocomplete_Displayed', {
        cached: true,
        count: cached.suggestions.length,
      });
      return;
    }

    if (abortController) {
      abortController.abort();
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    abortController = controller;
    const seq = ++requestSequence;

    try {
      // Never log raw residential address text in telemetry
      Analytics.logEvent('Search_Query_Submitted', {
        query_length: normalizedQuery.length,
      });

      const params: Record<string, string | number> = { q: rawQuery.trim() };
      if (biasCoords) {
        params.lat = Number(biasCoords.latitude.toFixed(5));
        params.lng = Number(biasCoords.longitude.toFixed(5));
      }

      const response = await apiClient.get('/search', {
        params,
        signal: controller?.signal,
      });

      if (seq !== requestSequence) return;

      const data = response.data?.data || {};
      const suggestions: SearchResult[] = (data.suggestions || []).map(normalizeSearchResult);
      const savedLocations: SearchResult[] = (data.saved_locations || []).map(normalizeSearchResult);
      const providerStatus: SearchProviderStatus = (data.provider_status || 'ok') as SearchProviderStatus;
      const providerMessage: string | null = data.provider_message || null;
      const resolutionNote: string | null = data.resolution_note || null;
      const matchedQuery: string | null = data.matched_query || null;
      const housenumberMatched: boolean | null =
        typeof data.housenumber_matched === 'boolean' ? data.housenumber_matched : null;
      const spellingCorrected: boolean | null =
        typeof data.spelling_corrected === 'boolean' ? data.spelling_corrected : null;
      const attribution: string | null =
        data.attribution || suggestions.find((s) => s.attribution)?.attribution || null;
      const serviceAreaStatus: SearchServiceAreaStatus = (data.service_area_status ||
        (suggestions.length > 0 ? 'valid' : 'unresolved')) as SearchServiceAreaStatus;
      const serviceAreaMessage: string | null = data.service_area_message || null;

      if (providerStatus === 'ok' || providerStatus === 'local_only') {
        searchCache[cacheKey] = {
          suggestions,
          savedLocations,
          providerStatus,
          providerMessage,
          resolutionNote,
          matchedQuery,
          housenumberMatched,
          spellingCorrected,
          attribution,
          serviceAreaStatus,
          serviceAreaMessage,
          cachedAt: Date.now(),
        };
      }

      set({
        suggestions,
        savedLocations,
        isSearching: false,
        hasCompletedQuery: true,
        isDemoFallback: false,
        isOffline: false,
        providerStatus,
        providerMessage,
        resolutionNote,
        matchedQuery,
        housenumberMatched,
        spellingCorrected,
        attribution,
        serviceAreaStatus,
        serviceAreaMessage,
        errorMessage: null,
      });
    } catch (error: any) {
      const classified = classifyApiRequestError(error);
      if (seq !== requestSequence || classified.kind === 'canceled') {
        return;
      }

      const offline = classified.isOffline;
      const allowDemo = isDemoFallbackAllowed();

      if (allowDemo && offline) {
        const mockSuggestions: SearchResult[] = MOCK_TRANSIT_ENV.stops
          .filter(
            (s) =>
              s.name.toLowerCase().includes(normalizedQuery) ||
              s.zone.toLowerCase().includes(normalizedQuery)
          )
          .map((s) =>
            normalizeSearchResult({
              id: s.id,
              name: s.name,
              type: 'Bus Stop',
              subtitle: `${s.zone}, Lagos`,
              category: 'bus_stop',
              precision: 'bus_stop',
              latitude: s.lat,
              longitude: s.lng,
              relevance_score: 0.9,
              is_transit_stop: true,
              bus_stop_id: s.id,
              isDemoData: true,
            })
          );
        set({
          suggestions: mockSuggestions,
          isSearching: false,
          hasCompletedQuery: true,
          isDemoFallback: true,
          isOffline: true,
          providerStatus: 'offline',
          providerMessage: 'Offline · Showing preview Lagos bus stops only.',
          resolutionNote: null,
          matchedQuery: null,
          housenumberMatched: null,
          spellingCorrected: null,
          attribution: null,
          serviceAreaStatus: 'valid',
          serviceAreaMessage: null,
          errorMessage: null,
        });
      } else {
        const nextStatus: SearchProviderStatus =
          classified.kind === 'device_offline'
            ? 'offline'
            : classified.kind === 'rate_limited'
              ? 'rate_limited'
              : 'unavailable';
        let nextMessage =
          'Address search is temporarily unavailable. Please try again or pick a location on the map.';
        if (classified.kind === 'device_offline') {
          nextMessage =
            'No internet connection. Connect to search addresses or choose a point on the map.';
        } else if (classified.kind === 'rate_limited') {
          nextMessage =
            'Too many address searches in a short time. Wait a moment and try again, or pick on the map.';
        } else if (classified.kind === 'request_timeout') {
          nextMessage =
            'Address search timed out before the server responded. Try again or pick a location on the map.';
        } else if (classified.kind === 'server_error' || classified.kind === 'gateway_unavailable') {
          nextMessage =
            'Rydr hit a temporary server error while searching. Please try again or pick a location on the map.';
        } else if (classified.kind === 'service_unreachable') {
          nextMessage =
            'Could not reach the Rydr address service right now. Please try again or pick a location on the map.';
        }
        set({
          suggestions: [],
          isSearching: false,
          hasCompletedQuery: true,
          isDemoFallback: false,
          isOffline: offline,
          providerStatus: nextStatus,
          providerMessage: null,
          resolutionNote: null,
          matchedQuery: null,
          housenumberMatched: null,
          spellingCorrected: null,
          attribution: null,
          serviceAreaStatus: 'unresolved',
          serviceAreaMessage: null,
          errorMessage: nextMessage,
        });
      }
    }
  };

  return {
    query: '',
    isSearching: false,
    hasCompletedQuery: false,
    suggestions: [],
    savedLocations: [],
    recentSearches: [],
    popularDestinations: [],
    isDemoFallback: false,
    isOffline: false,
    providerStatus: 'idle',
    providerMessage: null,
    resolutionNote: null,
    matchedQuery: null,
    housenumberMatched: null,
    spellingCorrected: null,
    attribution: null,
    serviceAreaStatus: 'valid',
    serviceAreaMessage: null,
    errorMessage: null,

    setQuery: (newQuery: string, biasCoords = null) => {
      set({ query: newQuery, errorMessage: null });

      if (searchTimeout) {
        clearTimeout(searchTimeout);
        searchTimeout = null;
      }

      if (newQuery.trim() === '') {
        requestSequence++;
        if (abortController) {
          abortController.abort();
          abortController = null;
        }
        set({
          suggestions: [],
          isSearching: false,
          hasCompletedQuery: false,
          providerStatus: 'idle',
          providerMessage: null,
          resolutionNote: null,
          matchedQuery: null,
          housenumberMatched: null,
          spellingCorrected: null,
          attribution: null,
          serviceAreaStatus: 'valid',
          serviceAreaMessage: null,
          errorMessage: null,
          isOffline: false,
        });
        return;
      }

      set({ isSearching: true, hasCompletedQuery: false });
      searchTimeout = setTimeout(() => {
        executeSearch(newQuery, biasCoords, false);
      }, DEBOUNCE_MS);
    },

    resolveAddressNow: async (rawQuery: string, biasCoords = null) => {
      return resolveTypedAddressQuery(rawQuery, biasCoords);
    },

    retrySearch: (biasCoords = null) => {
      const currentQuery = get().query;
      if (!currentQuery.trim()) return;
      if (searchTimeout) {
        clearTimeout(searchTimeout);
        searchTimeout = null;
      }
      set({ isSearching: true, errorMessage: null });
      executeSearch(currentQuery, biasCoords, true);
    },

    clearSearch: () => {
      requestSequence++;
      if (searchTimeout) {
        clearTimeout(searchTimeout);
        searchTimeout = null;
      }
      if (abortController) {
        abortController.abort();
        abortController = null;
      }
      set({
        query: '',
        suggestions: [],
        isSearching: false,
        hasCompletedQuery: false,
        providerStatus: 'idle',
        providerMessage: null,
        resolutionNote: null,
        matchedQuery: null,
        housenumberMatched: null,
        spellingCorrected: null,
        attribution: null,
        serviceAreaStatus: 'valid',
        serviceAreaMessage: null,
        errorMessage: null,
        isOffline: false,
      });
      Analytics.logEvent('Search_Cleared');
    },

    fetchPopularDestinations: async () => {
      try {
        const response = await apiClient.get('/search/popular');
        const items: SearchResult[] = (response.data?.data || []).map(normalizeSearchResult);
        set({ popularDestinations: items, isDemoFallback: false });
      } catch (error: any) {
        const allowDemo = isDemoFallbackAllowed();
        if (allowDemo) {
          set({
            popularDestinations: MOCK_TRANSIT_ENV.stops.slice(0, 6).map((s) =>
              normalizeSearchResult({
                id: s.id,
                name: s.name,
                type: 'Bus Stop',
                subtitle: `${s.zone}, Lagos`,
                category: 'bus_stop',
                precision: 'bus_stop',
                latitude: s.lat,
                longitude: s.lng,
                is_transit_stop: true,
                bus_stop_id: s.id,
                isDemoData: true,
              })
            ),
            isDemoFallback: true,
          });
        } else {
          set({
            popularDestinations: [],
            isDemoFallback: false,
          });
        }
      }
    },

    fetchHistory: async () => {
      const { user, token } = useAuthStore.getState();
      if (!user) return;

      const loadLocal = async () => {
        const localStr = await SecureStore.getItemAsync('local_search_history');
        if (!localStr) return [];
        try {
          const parsed = JSON.parse(localStr);
          return Array.isArray(parsed) ? parsed.map(normalizeSearchResult) : [];
        } catch {
          return [];
        }
      };

      if (user.is_guest || !token) {
        set({ recentSearches: await loadLocal() });
      } else {
        try {
          const response = await apiClient.get('/search/history');
          const remote: SearchResult[] = (response.data?.data || [])
            .filter((item: any) => Number(item?.latitude) !== 0 || Number(item?.longitude) !== 0)
            .map(normalizeSearchResult);
          const local = await loadLocal();
          // Prefer local items that carry full address coordinates + merge remote
          const merged = [...local];
          for (const r of remote) {
            if (!merged.some((m) => m.id === r.id || m.name === r.name)) {
              merged.push(r);
            }
          }
          set({ recentSearches: merged.slice(0, 8) });
        } catch {
          set({ recentSearches: await loadLocal() });
        }
      }
    },

    saveToHistory: async (result: SearchResult, source: string) => {
      const normalized = normalizeSearchResult(result);
      const { user, token } = useAuthStore.getState();
      const { recentSearches } = get();
      const newRecent = [
        normalized,
        ...recentSearches.filter((r) => r.id !== normalized.id && r.name !== normalized.name),
      ].slice(0, 8);
      set({ recentSearches: newRecent });
      await SecureStore.setItemAsync('local_search_history', JSON.stringify(newRecent));

      if (user && !user.is_guest && token) {
        try {
          await apiClient.post('/search/history', {
            query_text: normalized.name,
            selected_location_id: normalized.is_transit_stop ? normalized.bus_stop_id : null,
            result_source: source,
            search_duration_ms: 0,
          });
        } catch {
          // Local cache already persisted
        }
      }
    },

    clearHistory: async () => {
      set({ recentSearches: [] });
      await SecureStore.setItemAsync('local_search_history', JSON.stringify([]));
    },
  };
});
