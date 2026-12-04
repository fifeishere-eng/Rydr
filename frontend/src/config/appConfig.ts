export type AppEnvironment = 'development' | 'production';

const rawEnv = process.env.EXPO_PUBLIC_APP_ENV || (typeof __DEV__ !== 'undefined' && __DEV__ ? 'development' : 'production');

export const APP_CONFIG = {
  APP_NAME: 'Rydr',
  APP_TAGLINE: 'How Lagos Moves',
  APP_VERSION: '1.0.0',
  BUILD_NUMBER: '100',
  ENVIRONMENT: (rawEnv === 'production' ? 'production' : 'development') as AppEnvironment,
  API_BASE_URL: process.env.EXPO_PUBLIC_API_URL || 'http://localhost:8000/api/v1',
  /**
   * Demo preview fallback is ONLY permitted in development when explicitly allowed
   * (or toggled in developer settings). Production never silently substitutes mock routes.
   */
  ALLOW_DEMO_FALLBACK_DEFAULT:
    process.env.EXPO_PUBLIC_ENABLE_DEMO_FALLBACK !== undefined
      ? process.env.EXPO_PUBLIC_ENABLE_DEMO_FALLBACK === 'true'
      : rawEnv !== 'production',
};
