import { create } from 'zustand';
import { SafeStorage as SecureStore } from '../utils/storage';
import { apiClient } from '../api/client';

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
      await SecureStore.setItemAsync('userToken', firebaseToken); // Store token for apiClient interceptor
      
      const response = await apiClient.post('/auth/sync', {
        firebase_uid: uid,
        email: email,
        full_name: fullName,
        auth_provider: provider,
        is_guest: false
      });
      
      const user = response.data.data;
      await SecureStore.setItemAsync('userData', JSON.stringify(user));
      
      set({ user, token: firebaseToken, isAuthenticated: true, isLoading: false });
    } catch (error) {
      set({ isLoading: false });
      throw error;
    }
  },

  createGuestSession: async () => {
    try {
      set({ isLoading: true });
      const response = await apiClient.post('/auth/guest');
      const guestUser = response.data.data;
      
      await SecureStore.setItemAsync('userData', JSON.stringify(guestUser));
      set({ user: guestUser, token: null, isAuthenticated: false, isLoading: false });
    } catch (error) {
      console.warn("API failed, using Mock Guest Session");
      const mockGuest: User = {
        id: `mock-guest-${Date.now()}`,
        email: null,
        full_name: "Mock Guest User",
        is_guest: true,
        firebase_uid: "mock-uid",
        onboarding_completed: false
      };
      await SecureStore.setItemAsync('userData', JSON.stringify(mockGuest));
      set({ user: mockGuest, token: null, isAuthenticated: false, isLoading: false });
    }
  },

  upgradeGuest: async (firebaseToken, uid, email, fullName, provider) => {
    try {
      const { user } = get();
      if (!user || !user.is_guest) throw new Error("No active guest session to upgrade.");

      set({ isLoading: true });
      await SecureStore.setItemAsync('userToken', firebaseToken);
      
      const response = await apiClient.post('/auth/upgrade', {
        new_firebase_uid: uid,
        old_guest_id: user.id,
        email: email,
        full_name: fullName,
        auth_provider: provider,
      });

      const upgradedUser = response.data.data;
      await SecureStore.setItemAsync('userData', JSON.stringify(upgradedUser));
      
      set({ user: upgradedUser, token: firebaseToken, isAuthenticated: true, isLoading: false });
    } catch (error) {
      set({ isLoading: false });
      throw error;
    }
  },

  logout: async () => {
    await SecureStore.deleteItemAsync('userToken');
    await SecureStore.deleteItemAsync('userData');
    set({ user: null, token: null, isAuthenticated: false, isLoading: false });
  },

  restoreSession: async () => {
    try {
      const token = await SecureStore.getItemAsync('userToken');
      const userDataStr = await SecureStore.getItemAsync('userData');
      
      if (token && userDataStr) {
        set({ user: JSON.parse(userDataStr), token, isAuthenticated: true, isLoading: false });
      } else if (userDataStr) {
        // Might be a guest session
        const user = JSON.parse(userDataStr);
        set({ user, token: null, isAuthenticated: !user.is_guest, isLoading: false });
      } else {
        set({ isLoading: false });
      }
    } catch (e) {
      set({ isLoading: false });
    }
  },
}));
