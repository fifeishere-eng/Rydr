import { create } from 'zustand';
import { SafeStorage } from '../utils/storage';
import { ThemeModePreference } from '../constants/theme';
import { APP_CONFIG } from '../config/appConfig';

export type NavigationPresentationMode = 'standard' | 'audio_first' | 'immersive';

const STORAGE_KEYS = {
  THEME: '@rydr_theme_preference',
  VOICE: '@rydr_voice_guidance_enabled',
  VOICE_ID: '@rydr_voice_identifier',
  VOICE_RATE: '@rydr_voice_rate',
  VOICE_VOLUME: '@rydr_voice_volume',
  VIBRATION_ALERTS: '@rydr_vibration_alerts_enabled',
  NAV_PRESENTATION_MODE: '@rydr_nav_presentation_mode',
  DEMO_FALLBACK: '@rydr_demo_fallback_enabled',
};

export const DEFAULT_VOICE_RATE = 0.94;
export const DEFAULT_VOICE_VOLUME = 0.85;

interface SettingsState {
  themePreference: ThemeModePreference;
  voiceGuidanceEnabled: boolean;
  voiceIdentifier: string | null; // null = Auto (Best natural English voice on device)
  voiceRate: number; // 0.75 - 1.15
  voiceVolume: number; // 0.3 - 1.0 (within device volume)
  vibrationAlertsEnabled: boolean;
  navigationPresentationMode: NavigationPresentationMode;
  demoFallbackEnabled: boolean;
  isHydrated: boolean;

  hydrateSettings: () => Promise<void>;
  setThemePreference: (mode: ThemeModePreference) => Promise<void>;
  setVoiceGuidanceEnabled: (enabled: boolean) => Promise<void>;
  setVoiceIdentifier: (voiceId: string | null) => Promise<void>;
  setVoiceRate: (rate: number) => Promise<void>;
  setVoiceVolume: (volume: number) => Promise<void>;
  setVibrationAlertsEnabled: (enabled: boolean) => Promise<void>;
  setNavigationPresentationMode: (mode: NavigationPresentationMode) => Promise<void>;
  setDemoFallbackEnabled: (enabled: boolean) => Promise<void>;
}

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

export const useSettingsStore = create<SettingsState>((set) => ({
  themePreference: 'light',
  voiceGuidanceEnabled: true,
  voiceIdentifier: null,
  voiceRate: DEFAULT_VOICE_RATE,
  voiceVolume: DEFAULT_VOICE_VOLUME,
  vibrationAlertsEnabled: true,
  navigationPresentationMode: 'standard',
  demoFallbackEnabled: APP_CONFIG.ALLOW_DEMO_FALLBACK_DEFAULT,
  isHydrated: false,

  hydrateSettings: async () => {
    try {
      const [
        savedTheme,
        savedVoice,
        savedVoiceId,
        savedRate,
        savedVolume,
        savedVibration,
        savedNavMode,
        savedDemo,
      ] = await Promise.all([
        SafeStorage.getItemAsync(STORAGE_KEYS.THEME),
        SafeStorage.getItemAsync(STORAGE_KEYS.VOICE),
        SafeStorage.getItemAsync(STORAGE_KEYS.VOICE_ID),
        SafeStorage.getItemAsync(STORAGE_KEYS.VOICE_RATE),
        SafeStorage.getItemAsync(STORAGE_KEYS.VOICE_VOLUME),
        SafeStorage.getItemAsync(STORAGE_KEYS.VIBRATION_ALERTS),
        SafeStorage.getItemAsync(STORAGE_KEYS.NAV_PRESENTATION_MODE),
        SafeStorage.getItemAsync(STORAGE_KEYS.DEMO_FALLBACK),
      ]);

      const validTheme: ThemeModePreference =
        savedTheme === 'light' || savedTheme === 'dark' || savedTheme === 'system'
          ? savedTheme
          : 'light';

      const validNavMode: NavigationPresentationMode =
        savedNavMode === 'standard' || savedNavMode === 'audio_first' || savedNavMode === 'immersive'
          ? savedNavMode
          : 'standard';

      const parsedRate = savedRate ? parseFloat(savedRate) : DEFAULT_VOICE_RATE;
      const parsedVol = savedVolume ? parseFloat(savedVolume) : DEFAULT_VOICE_VOLUME;

      set({
        themePreference: validTheme,
        voiceGuidanceEnabled: savedVoice === null ? true : savedVoice === 'true',
        voiceIdentifier: savedVoiceId && savedVoiceId !== 'auto' ? savedVoiceId : null,
        voiceRate: clampNumber(parsedRate, 0.75, 1.15, DEFAULT_VOICE_RATE),
        voiceVolume: clampNumber(parsedVol, 0.3, 1.0, DEFAULT_VOICE_VOLUME),
        vibrationAlertsEnabled: savedVibration === null ? true : savedVibration === 'true',
        navigationPresentationMode: validNavMode,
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

  setVoiceIdentifier: async (voiceId) => {
    const clean = voiceId && voiceId.trim() ? voiceId.trim() : null;
    set({ voiceIdentifier: clean });
    await SafeStorage.setItemAsync(STORAGE_KEYS.VOICE_ID, clean ?? 'auto');
  },

  setVoiceRate: async (rate) => {
    const clamped = clampNumber(rate, 0.75, 1.15, DEFAULT_VOICE_RATE);
    set({ voiceRate: clamped });
    await SafeStorage.setItemAsync(STORAGE_KEYS.VOICE_RATE, String(clamped));
  },

  setVoiceVolume: async (volume) => {
    const clamped = clampNumber(volume, 0.3, 1.0, DEFAULT_VOICE_VOLUME);
    set({ voiceVolume: clamped });
    await SafeStorage.setItemAsync(STORAGE_KEYS.VOICE_VOLUME, String(clamped));
  },

  setVibrationAlertsEnabled: async (enabled) => {
    set({ vibrationAlertsEnabled: enabled });
    await SafeStorage.setItemAsync(STORAGE_KEYS.VIBRATION_ALERTS, String(enabled));
  },

  setNavigationPresentationMode: async (mode) => {
    set({ navigationPresentationMode: mode });
    await SafeStorage.setItemAsync(STORAGE_KEYS.NAV_PRESENTATION_MODE, mode);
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
