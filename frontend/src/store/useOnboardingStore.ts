import { create } from 'zustand';
import { SafeStorage as SecureStore } from '../utils/storage';
import { apiClient } from '../api/client';
import { useAuthStore } from './useAuthStore';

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
      
      // Update local storage
      await SecureStore.setItemAsync('onboarding_completed', 'true');
      
      // Attempt to update backend if user is authenticated
      const { user } = useAuthStore.getState();
      if (user) {
        await apiClient.patch('/auth/me', {
          onboarding_completed: true
        });
        
        // Update local user data cache to reflect the change
        const updatedUser = { ...user, onboarding_completed: true };
        await SecureStore.setItemAsync('userData', JSON.stringify(updatedUser));
        useAuthStore.setState({ user: updatedUser });
      }
      
      set({ hasCompletedOnboarding: true, isLoading: false });
    } catch (error) {
      console.warn("API failed, using offline mock onboarding");
      // Even if backend fails (e.g., guest user without network), we mark it locally so they aren't stuck
      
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
      
      // First check local flag for immediate resolution
      const localFlag = await SecureStore.getItemAsync('onboarding_completed');
      
      if (localFlag === 'true') {
        set({ hasCompletedOnboarding: true, isLoading: false });
        return;
      }
      
      // If local flag is missing, check user profile (if logged in on a new device)
      const { user } = useAuthStore.getState();
      if (user && user.onboarding_completed) {
        await SecureStore.setItemAsync('onboarding_completed', 'true');
        set({ hasCompletedOnboarding: true, isLoading: false });
        return;
      }
      
      set({ hasCompletedOnboarding: false, isLoading: false });
    } catch (e) {
      set({ hasCompletedOnboarding: false, isLoading: false });
    }
  },
}));
