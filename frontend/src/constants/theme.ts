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
  brt: { bg: '#1D4ED8', fg: '#FFFFFF', label: 'BRT Bus', short: 'BRT' },
  danfo: { bg: '#D97706', fg: '#FFFFFF', label: 'Danfo', short: 'Danfo' },
  keke: { bg: '#0B875B', fg: '#FFFFFF', label: 'Keke Napep', short: 'Keke' },
  bus: { bg: '#0F766E', fg: '#FFFFFF', label: 'Bus', short: 'Bus' },
  ferry: { bg: '#0284C7', fg: '#FFFFFF', label: 'Ferry', short: 'Ferry' },
  shuttle: { bg: '#7C3AED', fg: '#FFFFFF', label: 'Shuttle', short: 'Shuttle' },
  walk: { bg: '#475569', fg: '#FFFFFF', label: 'Walk', short: 'Walk' },
};

export const LIGHT_COLORS: ThemeColors = {
  primary: '#0B875B',         // Refined Rydr Emerald (high AA contrast on white)
  primaryLight: '#10B981',
  primaryDark: '#066644',
  primarySoft: '#E3F5ED',
  secondary: '#D97706',       // Restrained Lagos Danfo Warm Amber
  secondarySoft: '#FEF3D6',
  background: '#F6F8F7',      // Warm alabaster neutral canvas
  surface: '#FFFFFF',
  surfaceSubtle: '#EEF3F1',   // Soft sage-mist input well
  surfaceElevated: '#FFFFFF',
  text: '#0F1A17',            // Deep charcoal-pine ink
  textSecondary: '#475A54',
  textMuted: '#687B75',
  textOnPrimary: '#FFFFFF',
  border: '#DCE5E1',
  borderStrong: '#C0CFC9',
  success: '#0B875B',
  successSoft: '#E3F5ED',
  error: '#DC2626',
  errorSoft: '#FEE2E2',
  warning: '#B45309',
  warningSoft: '#FEF3C7',
  info: '#1D4ED8',
  infoSoft: '#DBEAFE',
  overlay: 'rgba(10, 22, 18, 0.50)',
  mapBg: '#E6EFEA',
  mapRoad: '#CBD5E1',
  mapWater: '#BFDBFE',
};

export const DARK_COLORS: ThemeColors = {
  primary: '#22C58B',
  primaryLight: '#6EE7B7',
  primaryDark: '#0F9D68',
  primarySoft: 'rgba(34, 197, 139, 0.16)',
  secondary: '#F59E0B',
  secondarySoft: 'rgba(245, 158, 11, 0.16)',
  background: '#0B1311',
  surface: '#121E1B',
  surfaceSubtle: '#1A2B26',
  surfaceElevated: '#1F332D',
  text: '#F5FAF8',
  textSecondary: '#BDD0C9',
  textMuted: '#89A198',
  textOnPrimary: '#052016',
  border: '#243832',
  borderStrong: '#344F47',
  success: '#34D399',
  successSoft: 'rgba(52, 211, 153, 0.16)',
  error: '#F87171',
  errorSoft: 'rgba(248, 113, 113, 0.16)',
  warning: '#FBBF24',
  warningSoft: 'rgba(251, 191, 36, 0.16)',
  info: '#60A5FA',
  infoSoft: 'rgba(96, 165, 250, 0.16)',
  overlay: 'rgba(0, 0, 0, 0.72)',
  mapBg: '#0E1B18',
  mapRoad: '#243832',
  mapWater: '#102A3A',
};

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
    shadowColor: '#0F1A17',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 5,
    elevation: 2,
  },
  md: {
    shadowColor: '#0F1A17',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.07,
    shadowRadius: 12,
    elevation: 4,
  },
  lg: {
    shadowColor: '#0F1A17',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.10,
    shadowRadius: 20,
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
