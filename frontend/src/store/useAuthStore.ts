import { create } from 'zustand';
import { SafeStorage } from '../utils/storage';
import { apiClient } from '../api/client';
import { APP_CONFIG } from '../config/appConfig';
import {
  USER_TOKEN_STORAGE_KEY,
  clearStaleDevToken,
  isDevAuthToken,
  shouldBlockDevTokens,
} from '../utils/authToken';
import { isDemoFallbackAllowed } from './useSettingsStore';

export interface User {
  id: string;
  email: string | null;
  full_name: string | null;
  is_guest: boolean;
  firebase_uid: string;
  onboarding_completed?: boolean;
}

interface AuthState {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;

  // Actions
  syncUser: (firebaseToken: string, uid: string, email?: string, fullName?: string, provider?: string) => Promise<void>;
  createGuestSession: () => Promise<void>;
  upgradeGuest: (firebaseToken: string, uid: string, email?: string, fullName?: string, provider?: string) => Promise<void>;
  logout: () => Promise<void>;
  restoreSession: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  token: null,
  isAuthenticated: false,
  isLoading: true,

  syncUser: async (firebaseToken, uid, email, fullName, provider) => {
    try {
      set({ isLoading: true });
      await SafeStorage.setItemAsync(USER_TOKEN_STORAGE_KEY, firebaseToken);

      const response = await apiClient.post('/auth/sync', {
        firebase_uid: uid,
        email: email,
        full_name: fullName,
        auth_provider: provider,
        is_guest: false,
      });

      const user = response.data.data;
      await SafeStorage.setItemAsync('userData', JSON.stringify(user));

      set({ user, token: firebaseToken, isAuthenticated: true, isLoading: false });
    } catch (error) {
      set({ isLoading: false });
      throw error;
    }
  },

  createGuestSession: async () => {
    try {
      set({ isLoading: true });
      // Remove any stale dev: token from SafeStorage before issuing guest/subsequent requests
      await clearStaleDevToken(SafeStorage);

      const response = await apiClient.post('/auth/guest');
      const guestUser = response.data.data;

      // Guest sessions do not carry a Bearer token; clear userToken without touching settings/onboarding
      await SafeStorage.deleteItemAsync(USER_TOKEN_STORAGE_KEY);
      await SafeStorage.setItemAsync('userData', JSON.stringify(guestUser));
      set({ user: guestUser, token: null, isAuthenticated: false, isLoading: false });
    } catch (error) {
      if (!isDemoFallbackAllowed()) {
        set({ isLoading: false });
        throw error;
      }
      console.warn('API failed, using Mock Guest Session (dev demo fallback)');
      const mockGuest: User = {
        id: `mock-guest-${Date.now()}`,
        email: null,
        full_name: 'Mock Guest User',
        is_guest: true,
        firebase_uid: 'mock-uid',
        onboarding_completed: false,
      };
      await SafeStorage.deleteItemAsync(USER_TOKEN_STORAGE_KEY);
      await SafeStorage.setItemAsync('userData', JSON.stringify(mockGuest));
      set({ user: mockGuest, token: null, isAuthenticated: false, isLoading: false });
    }
  },

  upgradeGuest: async (firebaseToken, uid, email, fullName, provider) => {
    try {
      const { user } = get();
      if (!user || !user.is_guest) throw new Error('No active guest session to upgrade.');

      set({ isLoading: true });
      await SafeStorage.setItemAsync(USER_TOKEN_STORAGE_KEY, firebaseToken);

      const response = await apiClient.post('/auth/upgrade', {
        new_firebase_uid: uid,
        old_guest_id: user.id,
        email: email,
        full_name: fullName,
        auth_provider: provider,
      });

      const upgradedUser = response.data.data;
      await SafeStorage.setItemAsync('userData', JSON.stringify(upgradedUser));

      set({ user: upgradedUser, token: firebaseToken, isAuthenticated: true, isLoading: false });
    } catch (error) {
      set({ isLoading: false });
      throw error;
    }
  },

  logout: async () => {
    await SafeStorage.deleteItemAsync(USER_TOKEN_STORAGE_KEY);
    await SafeStorage.deleteItemAsync('userData');
    set({ user: null, token: null, isAuthenticated: false, isLoading: false });
  },

  restoreSession: async () => {
    try {
      let token = await SafeStorage.getItemAsync(USER_TOKEN_STORAGE_KEY);
      const userDataStr = await SafeStorage.getItemAsync('userData');

      if (shouldBlockDevTokens(APP_CONFIG.ENVIRONMENT) && isDevAuthToken(token)) {
        await SafeStorage.deleteItemAsync(USER_TOKEN_STORAGE_KEY);
        token = null;
      }

      if (token && userDataStr) {
        set({ user: JSON.parse(userDataStr), token, isAuthenticated: true, isLoading: false });
      } else if (userDataStr) {
        const user: User = JSON.parse(userDataStr);
        if (user.is_guest) {
          set({ user, token: null, isAuthenticated: false, isLoading: false });
        } else {
          // Stale non-guest session without a valid token — return cleanly to welcome/auth flow
          set({ user: null, token: null, isAuthenticated: false, isLoading: false });
        }
      } else {
        set({ isLoading: false });
      }
    } catch {
      set({ isLoading: false });
    }
  },
}));
