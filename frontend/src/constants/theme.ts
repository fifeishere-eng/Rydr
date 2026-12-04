export type ThemeModePreference = 'light' | 'dark' | 'system';
export type ResolvedThemeMode = 'light' | 'dark';

export interface ThemeColors {
  primary: string;
  primaryLight: string;
  primaryDark: string;
  primarySoft: string;
  secondary: string;
  secondarySoft: string;
  background: string;
  surface: string;
  surfaceSubtle: string;
  surfaceElevated: string;
  text: string;
  textSecondary: string;
  textMuted: string;
  textOnPrimary: string;
  border: string;
  borderStrong: string;
  success: string;
  successSoft: string;
  error: string;
  errorSoft: string;
  warning: string;
  warningSoft: string;
  info: string;
  infoSoft: string;
  overlay: string;
  mapBg: string;
  mapRoad: string;
  mapWater: string;
}

export const MODE_COLORS: Record<string, { bg: string; fg: string; label: string; short: string }> = {
  brt: { bg: '#2563EB', fg: '#FFFFFF', label: 'BRT Bus', short: 'BRT' },
  danfo: { bg: '#D97706', fg: '#FFFFFF', label: 'Danfo', short: 'Danfo' },
  keke: { bg: '#059669', fg: '#FFFFFF', label: 'Keke Napep', short: 'Keke' },
  bus: { bg: '#0F766E', fg: '#FFFFFF', label: 'Bus', short: 'Bus' },
  ferry: { bg: '#0284C7', fg: '#FFFFFF', label: 'Ferry', short: 'Ferry' },
  walk: { bg: '#64748B', fg: '#FFFFFF', label: 'Walk', short: 'Walk' },
};

export const LIGHT_COLORS: ThemeColors = {
  primary: '#0F9D68',        // Rydr Mobility Emerald
  primaryLight: '#34D399',
  primaryDark: '#06764E',
  primarySoft: '#E6F7F0',
  secondary: '#F59E0B',      // Lagos Transit Amber
  secondarySoft: '#FEF3C7',
  background: '#F4F6F8',
  surface: '#FFFFFF',
  surfaceSubtle: '#EDF1F5',
  surfaceElevated: '#FFFFFF',
  text: '#0F172A',
  textSecondary: '#475569',
  textMuted: '#64748B',
  textOnPrimary: '#FFFFFF',
  border: '#E2E8F0',
  borderStrong: '#CBD5E1',
  success: '#059669',
  successSoft: '#DCFCE7',
  error: '#DC2626',
  errorSoft: '#FEE2E2',
  warning: '#D97706',
  warningSoft: '#FEF3C7',
  info: '#2563EB',
  infoSoft: '#DBEAFE',
  overlay: 'rgba(15, 23, 42, 0.55)',
  mapBg: '#E7EEF2',
  mapRoad: '#CBD5E1',
  mapWater: '#BFDBFE',
};

export const DARK_COLORS: ThemeColors = {
  primary: '#22C58B',
  primaryLight: '#6EE7B7',
  primaryDark: '#0F9D68',
  primarySoft: 'rgba(34, 197, 139, 0.16)',
  secondary: '#FBBF24',
  secondarySoft: 'rgba(251, 191, 36, 0.16)',
  background: '#0B1215',
  surface: '#131E24',
  surfaceSubtle: '#1B2A32',
  surfaceElevated: '#1E2E37',
  text: '#F8FAFC',
  textSecondary: '#CBD5E1',
  textMuted: '#94A3B8',
  textOnPrimary: '#062117',
  border: '#24353F',
  borderStrong: '#334B59',
  success: '#34D399',
  successSoft: 'rgba(52, 211, 153, 0.16)',
  error: '#F87171',
  errorSoft: 'rgba(248, 113, 113, 0.16)',
  warning: '#FBBF24',
  warningSoft: 'rgba(251, 191, 36, 0.16)',
  info: '#60A5FA',
  infoSoft: 'rgba(96, 165, 250, 0.16)',
  overlay: 'rgba(0, 0, 0, 0.72)',
  mapBg: '#0E1B21',
  mapRoad: '#243842',
  mapWater: '#102A3A',
};

// Backwards-compatible static alias for legacy modules during transition
export const COLORS = LIGHT_COLORS;

export const TYPOGRAPHY = {
  fontFamily: {
    regular: 'System',
    bold: 'System',
  },
  sizes: {
    xs: 12,
    sm: 14,
    md: 16,
    lg: 18,
    xl: 20,
    xxl: 24,
    display: 30,
    hero: 36,
  },
  weights: {
    regular: '400' as const,
    medium: '500' as const,
    semibold: '600' as const,
    bold: '700' as const,
  },
};

export const SPACING = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 32,
  xxl: 48,
  xxxl: 64,
};

export const BORDER_RADIUS = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  pill: 9999,
};

export const SHADOWS = {
  sm: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 4,
    elevation: 2,
  },
  md: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.08,
    shadowRadius: 10,
    elevation: 4,
  },
  lg: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.12,
    shadowRadius: 18,
    elevation: 8,
  },
};

export function createTheme(mode: ResolvedThemeMode) {
  return {
    mode,
    isDark: mode === 'dark',
    colors: mode === 'dark' ? DARK_COLORS : LIGHT_COLORS,
    modeColors: MODE_COLORS,
    typography: TYPOGRAPHY,
    spacing: SPACING,
    borderRadius: BORDER_RADIUS,
    shadows: SHADOWS,
  };
}

export const THEME = createTheme('light');
export type Theme = ReturnType<typeof createTheme>;
