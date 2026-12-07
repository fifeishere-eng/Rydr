import { create } from 'zustand';
import { SafeStorage as SecureStore } from '../utils/storage';
import { apiClient } from '../api/client';
import { useAuthStore } from './useAuthStore';
import { isDemoFallbackAllowed } from './useSettingsStore';
import { Analytics } from '../utils/analytics';
import { MOCK_TRANSIT_ENV } from '../utils/mock-data';

export interface SearchResult {
  id: string;
  name: string;
  type: string;
  latitude: number;
  longitude: number;
  relevance_score?: number;
  isDemoData?: boolean;
}

interface SearchState {
  query: string;
  isSearching: boolean;
  suggestions: SearchResult[];
  savedLocations: SearchResult[];
  recentSearches: SearchResult[];
  popularDestinations: SearchResult[];
  isDemoFallback: boolean;
  errorMessage: string | null;

  setQuery: (query: string) => void;
  clearSearch: () => void;
  fetchPopularDestinations: () => Promise<void>;
  fetchHistory: () => Promise<void>;
  saveToHistory: (result: SearchResult, source: string) => Promise<void>;
}

let searchTimeout: ReturnType<typeof setTimeout> | null = null;
let abortController: AbortController | null = null;
const searchCache: Record<string, SearchResult[]> = {};

export const useSearchStore = create<SearchState>((set, get) => ({
  query: '',
  isSearching: false,
  suggestions: [],
  savedLocations: [],
  recentSearches: [],
  popularDestinations: [],
  isDemoFallback: false,
  errorMessage: null,

  setQuery: (newQuery: string) => {
    set({ query: newQuery, errorMessage: null });

    if (newQuery.trim() === '') {
      set({ suggestions: [], isSearching: false });
      if (abortController) {
        abortController.abort();
      }
      return;
    }

    set({ isSearching: true });

    if (searchTimeout) {
      clearTimeout(searchTimeout);
    }

    searchTimeout = setTimeout(async () => {
      const normalizedQuery = newQuery.toLowerCase().trim();
      if (searchCache[normalizedQuery]) {
        set({ suggestions: searchCache[normalizedQuery], isSearching: false });
        Analytics.logEvent('Autocomplete_Displayed', { cached: true, count: searchCache[normalizedQuery].length });
        return;
      }

      if (abortController) {
        abortController.abort();
      }
      abortController = new AbortController();

      try {
        Analytics.logEvent('Search_Query_Submitted', { query: normalizedQuery });
        const response = await apiClient.get(`/search?q=${encodeURIComponent(normalizedQuery)}`, {
          signal: abortController.signal,
        });

        const data = response.data.data;
        const suggestions: SearchResult[] = data.suggestions || [];
        searchCache[normalizedQuery] = suggestions;

        set({
          suggestions,
          savedLocations: data.saved_locations || [],
          isSearching: false,
          isDemoFallback: false,
          errorMessage: null,
        });
      } catch (error: any) {
        if (error.name === 'AbortError' || error.name === 'CanceledError') {
          return;
        }
        const allowDemo = isDemoFallbackAllowed();

        if (allowDemo) {
          const mockSuggestions: SearchResult[] = MOCK_TRANSIT_ENV.stops
            .filter(
              (s) =>
                s.name.toLowerCase().includes(normalizedQuery) ||
                s.zone.toLowerCase().includes(normalizedQuery)
            )
            .map((s) => ({
              id: s.id,
              name: s.name,
              type: 'Bus Stop',
              latitude: s.lat,
              longitude: s.lng,
              relevance_score: 0.9,
              isDemoData: true,
            }));
          set({ suggestions: mockSuggestions, isSearching: false, isDemoFallback: true, errorMessage: null });
        } else {
          set({
            suggestions: [],
            isSearching: false,
            isDemoFallback: false,
            errorMessage: 'Search service unavailable. Please check your internet connection.',
          });
        }
      }
    }, 280);
  },

  clearSearch: () => {
    set({ query: '', suggestions: [], isSearching: false, errorMessage: null });
    Analytics.logEvent('Search_Cleared');
  },

  fetchPopularDestinations: async () => {
    try {
      const response = await apiClient.get('/search/popular');
      const items: SearchResult[] = response.data.data || [];
      set({ popularDestinations: items, isDemoFallback: false });
    } catch (error: any) {
      const allowDemo = isDemoFallbackAllowed();
      if (allowDemo) {
        set({
          popularDestinations: MOCK_TRANSIT_ENV.stops.slice(0, 6).map((s) => ({
            id: s.id,
            name: s.name,
            type: 'Bus Stop',
            latitude: s.lat,
            longitude: s.lng,
            isDemoData: true,
          })),
          isDemoFallback: true,
        });
      } else {
        set({
          popularDestinations: [],
          isDemoFallback: false,
          errorMessage:
            error?.response?.data?.message ||
            'Unable to load destinations from the Rydr server. Please check your connection.',
        });
      }
    }
  },

  fetchHistory: async () => {
    const { user, token } = useAuthStore.getState();
    if (!user) return;

    if (user.is_guest || !token) {
      const localStr = await SecureStore.getItemAsync('local_search_history');
      set({ recentSearches: localStr ? JSON.parse(localStr) : [] });
    } else {
      try {
        const response = await apiClient.get('/search/history');
        set({ recentSearches: response.data.data || [] });
      } catch {
        const localStr = await SecureStore.getItemAsync('local_search_history');
        set({ recentSearches: localStr ? JSON.parse(localStr) : [] });
      }
    }
  },

  saveToHistory: async (result: SearchResult, source: string) => {
    const { user, token } = useAuthStore.getState();
    const { query, recentSearches } = get();
    const newRecent = [result, ...recentSearches.filter((r) => r.id !== result.id)].slice(0, 8);
    set({ recentSearches: newRecent });
    await SecureStore.setItemAsync('local_search_history', JSON.stringify(newRecent));

    if (user && !user.is_guest && token) {
      try {
        await apiClient.post('/search/history', {
          query_text: query || result.name,
          selected_location_id: result.id,
          result_source: source,
          search_duration_ms: 0,
        });
      } catch {
        // Local cache already persisted
      }
    }
  },
}));
