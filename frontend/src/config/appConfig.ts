export type AppEnvironment = 'development' | 'staging' | 'production';

function resolveEnvironment(): AppEnvironment {
  const raw = (process.env.EXPO_PUBLIC_APP_ENV || '').trim().toLowerCase();
  if (raw === 'production' || raw === 'staging' || raw === 'development') {
    return raw;
  }
  return typeof __DEV__ !== 'undefined' && __DEV__ ? 'development' : 'production';
}

function normalizeApiUrl(rawUrl: string | undefined): string {
  const fallback = 'http://localhost:8000/api/v1';
  const cleaned = (rawUrl || fallback).trim().replace(/\/+$/, '');
  return cleaned || fallback;
}

const resolvedEnv = resolveEnvironment();
const explicitFallbackFlag = process.env.EXPO_PUBLIC_ENABLE_DEMO_FALLBACK?.trim().toLowerCase();
const demoFallbackLockedOff = resolvedEnv !== 'development' || explicitFallbackFlag === 'false';

export const APP_CONFIG = {
  APP_NAME: 'Rydr',
  APP_TAGLINE: 'How Lagos Moves',
  APP_VERSION: '1.0.0',
  BUILD_NUMBER: '100',
  ENVIRONMENT: resolvedEnv,
  API_BASE_URL: normalizeApiUrl(process.env.EXPO_PUBLIC_API_URL),
  /**
   * When true (staging/production or EXPO_PUBLIC_ENABLE_DEMO_FALLBACK=false),
   * demo/mock fallback cannot be activated and failed API calls surface genuine errors.
   */
  DEMO_FALLBACK_LOCKED_OFF: demoFallbackLockedOff,
  /**
   * Demo preview fallback is ONLY permitted in development when explicitly allowed.
   */
  ALLOW_DEMO_FALLBACK_DEFAULT: demoFallbackLockedOff
    ? false
    : explicitFallbackFlag !== undefined
      ? explicitFallbackFlag === 'true'
      : true,
};
