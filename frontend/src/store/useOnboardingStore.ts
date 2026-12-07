import { create } from 'zustand';
import { SafeStorage as SecureStore } from '../utils/storage';
import { apiClient } from '../api/client';
import { useAuthStore } from './useAuthStore';
import { isDemoFallbackAllowed } from './useSettingsStore';

interface OnboardingState {
  hasCompletedOnboarding: boolean;
  isLoading: boolean;

  // Actions
  completeOnboarding: () => Promise<void>;
  checkOnboardingStatus: () => Promise<void>;
}

export const useOnboardingStore = create<OnboardingState>((set) => ({
  hasCompletedOnboarding: false,
  isLoading: true,

  completeOnboarding: async () => {
    try {
      set({ isLoading: true });

      const { user, token } = useAuthStore.getState();

      // Only authenticated non-guest accounts carry a Bearer token for PATCH /auth/me.
      // Guest sessions created via POST /auth/guest persist onboarding state locally.
      if (user && !user.is_guest && token) {
        await apiClient.patch('/auth/me', {
          onboarding_completed: true,
        });
      }

      await SecureStore.setItemAsync('onboarding_completed', 'true');

      if (user) {
        const updatedUser = { ...user, onboarding_completed: true };
        await SecureStore.setItemAsync('userData', JSON.stringify(updatedUser));
        useAuthStore.setState({ user: updatedUser });
      }

      set({ hasCompletedOnboarding: true, isLoading: false });
    } catch (error) {
      if (!isDemoFallbackAllowed()) {
        set({ isLoading: false });
        throw error;
      }

      console.warn('API failed, using offline mock onboarding (dev demo fallback)');
      await SecureStore.setItemAsync('onboarding_completed', 'true');

      const { user } = useAuthStore.getState();
      if (user) {
        const updatedUser = { ...user, onboarding_completed: true };
        await SecureStore.setItemAsync('userData', JSON.stringify(updatedUser));
        useAuthStore.setState({ user: updatedUser });
      }

      set({ hasCompletedOnboarding: true, isLoading: false });
    }
  },

  checkOnboardingStatus: async () => {
    try {
      set({ isLoading: true });

      const localFlag = await SecureStore.getItemAsync('onboarding_completed');

      if (localFlag === 'true') {
        set({ hasCompletedOnboarding: true, isLoading: false });
        return;
      }

      const { user } = useAuthStore.getState();
      if (user && user.onboarding_completed) {
        await SecureStore.setItemAsync('onboarding_completed', 'true');
        set({ hasCompletedOnboarding: true, isLoading: false });
        return;
      }

      set({ hasCompletedOnboarding: false, isLoading: false });
    } catch {
      set({ hasCompletedOnboarding: false, isLoading: false });
    }
  },
}));
