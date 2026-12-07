import { create } from 'zustand';
import { SafeStorage } from '../utils/storage';
import { ThemeModePreference } from '../constants/theme';
import { APP_CONFIG } from '../config/appConfig';

const STORAGE_KEYS = {
  THEME: '@rydr_theme_preference',
  VOICE: '@rydr_voice_guidance_enabled',
  DEMO_FALLBACK: '@rydr_demo_fallback_enabled',
};

interface SettingsState {
  themePreference: ThemeModePreference;
  voiceGuidanceEnabled: boolean;
  demoFallbackEnabled: boolean;
  isHydrated: boolean;

  hydrateSettings: () => Promise<void>;
  setThemePreference: (mode: ThemeModePreference) => Promise<void>;
  setVoiceGuidanceEnabled: (enabled: boolean) => Promise<void>;
  setDemoFallbackEnabled: (enabled: boolean) => Promise<void>;
}

export const useSettingsStore = create<SettingsState>((set) => ({
  themePreference: 'system',
  voiceGuidanceEnabled: true,
  demoFallbackEnabled: APP_CONFIG.ALLOW_DEMO_FALLBACK_DEFAULT,
  isHydrated: false,

  hydrateSettings: async () => {
    try {
      const [savedTheme, savedVoice, savedDemo] = await Promise.all([
        SafeStorage.getItemAsync(STORAGE_KEYS.THEME),
        SafeStorage.getItemAsync(STORAGE_KEYS.VOICE),
        SafeStorage.getItemAsync(STORAGE_KEYS.DEMO_FALLBACK),
      ]);

      const validTheme: ThemeModePreference =
        savedTheme === 'light' || savedTheme === 'dark' || savedTheme === 'system'
          ? savedTheme
          : 'system';

      set({
        themePreference: validTheme,
        voiceGuidanceEnabled: savedVoice === null ? true : savedVoice === 'true',
        demoFallbackEnabled: APP_CONFIG.DEMO_FALLBACK_LOCKED_OFF
          ? false
          : savedDemo === null
            ? APP_CONFIG.ALLOW_DEMO_FALLBACK_DEFAULT
            : savedDemo === 'true',
        isHydrated: true,
      });
    } catch {
      set({
        demoFallbackEnabled: APP_CONFIG.DEMO_FALLBACK_LOCKED_OFF
          ? false
          : APP_CONFIG.ALLOW_DEMO_FALLBACK_DEFAULT,
        isHydrated: true,
      });
    }
  },

  setThemePreference: async (mode) => {
    set({ themePreference: mode });
    await SafeStorage.setItemAsync(STORAGE_KEYS.THEME, mode);
  },

  setVoiceGuidanceEnabled: async (enabled) => {
    set({ voiceGuidanceEnabled: enabled });
    await SafeStorage.setItemAsync(STORAGE_KEYS.VOICE, String(enabled));
  },

  setDemoFallbackEnabled: async (enabled) => {
    const safeEnabled = APP_CONFIG.DEMO_FALLBACK_LOCKED_OFF ? false : enabled;
    set({ demoFallbackEnabled: safeEnabled });
    await SafeStorage.setItemAsync(STORAGE_KEYS.DEMO_FALLBACK, String(safeEnabled));
  },
}));

export function isDemoFallbackAllowed(): boolean {
  return !APP_CONFIG.DEMO_FALLBACK_LOCKED_OFF && useSettingsStore.getState().demoFallbackEnabled;
}
