import type { AppEnvironment } from '../config/appConfig';

export const USER_TOKEN_STORAGE_KEY = 'userToken';

export interface TokenStorage {
  getItemAsync: (key: string) => Promise<string | null>;
  setItemAsync: (key: string, value: string) => Promise<void>;
  deleteItemAsync: (key: string) => Promise<void>;
}

export function isDevAuthToken(token: string | null | undefined): boolean {
  return typeof token === 'string' && token.trim().startsWith('dev:');
}

export function shouldBlockDevTokens(environment: AppEnvironment): boolean {
  return environment !== 'development';
}

/**
 * Removes any stale `dev:` token from the shared SafeStorage instance without
 * touching legitimate Firebase ID tokens or unrelated settings/onboarding keys.
 */
export async function clearStaleDevToken(storage: TokenStorage): Promise<boolean> {
  const existing = await storage.getItemAsync(USER_TOKEN_STORAGE_KEY);
  if (isDevAuthToken(existing)) {
    await storage.deleteItemAsync(USER_TOKEN_STORAGE_KEY);
    return true;
  }
  return false;
}

/**
 * Resolves the Bearer token for outgoing API requests:
 * - In staging/production: blocks and removes any `dev:` token so it is never attached.
 * - Preserves legitimate Firebase ID tokens across all environments.
 * - Preserves existing development-environment behavior unchanged.
 */
export async function resolveRequestAuthToken(
  storage: TokenStorage,
  environment: AppEnvironment
): Promise<string | null> {
  const token = await storage.getItemAsync(USER_TOKEN_STORAGE_KEY);
  if (!token || !token.trim()) {
    return null;
  }
  if (shouldBlockDevTokens(environment) && isDevAuthToken(token)) {
    await storage.deleteItemAsync(USER_TOKEN_STORAGE_KEY);
    return null;
  }
  return token;
}
