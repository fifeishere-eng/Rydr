import React, { createContext, useContext, useEffect, useMemo } from 'react';
import { View, StyleSheet, useColorScheme } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { createTheme, Theme, ThemeModePreference, ResolvedThemeMode } from '../constants/theme';
import { useSettingsStore } from '../store/useSettingsStore';

interface ThemeContextValue {
  theme: Theme;
  isDark: boolean;
  resolvedMode: ResolvedThemeMode;
  themePreference: ThemeModePreference;
  setThemePreference: (mode: ThemeModePreference) => Promise<void>;
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: createTheme('light'),
  isDark: false,
  resolvedMode: 'light',
  themePreference: 'system',
  setThemePreference: async () => {},
});

interface ThemeProviderProps {
  children: React.ReactNode;
}

export const ThemeProvider: React.FC<ThemeProviderProps> = ({ children }) => {
  const systemScheme = useColorScheme();
  const { themePreference, setThemePreference, hydrateSettings } = useSettingsStore();

  useEffect(() => {
    hydrateSettings();
  }, []);

  const resolvedMode: ResolvedThemeMode =
    themePreference === 'system'
      ? systemScheme === 'dark'
        ? 'dark'
        : 'light'
      : themePreference;

  const theme = useMemo(() => createTheme(resolvedMode), [resolvedMode]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme,
      isDark: resolvedMode === 'dark',
      resolvedMode,
      themePreference,
      setThemePreference,
    }),
    [theme, resolvedMode, themePreference, setThemePreference]
  );

  return (
    <ThemeContext.Provider value={value}>
      <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
        <StatusBar style={resolvedMode === 'dark' ? 'light' : 'dark'} />
        {children}
      </View>
    </ThemeContext.Provider>
  );
};

export function useAppTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
