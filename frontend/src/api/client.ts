import axios, { AxiosRequestConfig } from 'axios';
import { SafeStorage } from '../utils/storage';
import { APP_CONFIG } from '../config/appConfig';
import { isDevAuthToken, resolveRequestAuthToken, shouldBlockDevTokens } from '../utils/authToken';

export interface ApiAuthTokenProvider {
  getIdToken: (forceRefresh?: boolean) => Promise<string | null>;
  isGuestSession?: () => boolean;
  onSessionInvalidated?: () => void | Promise<void>;
}

interface RetriableRequestConfig extends AxiosRequestConfig {
  _authRetry?: boolean;
}

let activeTokenProvider: ApiAuthTokenProvider | null = null;
let inFlightForceRefresh: Promise<string | null> | null = null;

export function setAuthTokenProvider(provider: ApiAuthTokenProvider | null): void {
  activeTokenProvider = provider;
}

async function resolveBearerToken(forceRefresh = false): Promise<string | null> {
  if (activeTokenProvider?.isGuestSession?.()) {
    return null;
  }
  if (activeTokenProvider) {
    try {
      const liveToken = await activeTokenProvider.getIdToken(forceRefresh);
      if (liveToken && liveToken.trim()) {
        if (shouldBlockDevTokens(APP_CONFIG.ENVIRONMENT) && isDevAuthToken(liveToken)) {
          return null;
        }
        return liveToken.trim();
      }
    } catch (error) {
      if (forceRefresh) {
        throw error;
      }
      console.warn('[apiClient] Unable to refresh Firebase ID token:', error);
    }
  }
  if (forceRefresh) {
    return null;
  }
  return resolveRequestAuthToken(SafeStorage, APP_CONFIG.ENVIRONMENT);
}

async function forceRefreshBearerTokenOnce(): Promise<string | null> {
  if (!inFlightForceRefresh) {
    inFlightForceRefresh = resolveBearerToken(true).finally(() => {
      inFlightForceRefresh = null;
    });
  }
  return inFlightForceRefresh;
}

export const apiClient = axios.create({
  baseURL: APP_CONFIG.API_BASE_URL,
  timeout: 15000,
  headers: {
    'Content-Type': 'application/json',
  },
});

apiClient.interceptors.request.use(
  async (config) => {
    try {
      if ((config as RetriableRequestConfig)._authRetry && !activeTokenProvider?.isGuestSession?.()) {
        const retryAuth = config.headers?.Authorization;
        if (typeof retryAuth === 'string' && retryAuth.trim()) {
          return config;
        }
      }
      const token = await resolveBearerToken(false);
      if (token) {
        config.headers.Authorization = `Bearer ${token}`;
      } else if (config.headers && 'Authorization' in config.headers) {
        if (activeTokenProvider?.isGuestSession?.()) {
          delete config.headers.Authorization;
        } else {
          const rawExisting = String(config.headers.Authorization || '');
          const bareToken = rawExisting.replace(/^Bearer\s+/i, '').trim();
          if (
            !bareToken ||
            (shouldBlockDevTokens(APP_CONFIG.ENVIRONMENT) && isDevAuthToken(bareToken))
          ) {
            delete config.headers.Authorization;
          }
        }
      }
    } catch (error) {
      console.warn('[apiClient] Unable to read auth token from storage:', error);
    }
    return config;
  },
  (error) => Promise.reject(error)
);

apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalConfig = error?.config as RetriableRequestConfig | undefined;
    const statusCode = error?.response?.status;
    const hasAuthHeader = Boolean(
      originalConfig?.headers &&
        ('Authorization' in originalConfig.headers || 'authorization' in originalConfig.headers)
    );

    if (
      statusCode === 401 &&
      originalConfig &&
      !originalConfig._authRetry &&
      hasAuthHeader &&
      activeTokenProvider &&
      !activeTokenProvider.isGuestSession?.()
    ) {
      originalConfig._authRetry = true;
      try {
        const refreshedToken = await forceRefreshBearerTokenOnce();
        if (refreshedToken) {
          originalConfig.headers = {
            ...(originalConfig.headers || {}),
            Authorization: `Bearer ${refreshedToken}`,
          };
          return apiClient(originalConfig);
        }
      } catch (refreshError) {
        console.warn('[apiClient] Forced Firebase ID token refresh failed:', refreshError);
      }

      try {
        await activeTokenProvider.onSessionInvalidated?.();
      } catch {
        // Ignore cleanup hook errors
      }
    } else if (statusCode === 401) {
      console.warn('[apiClient] Unauthorized (401) — session token may have expired.');
    }

    return Promise.reject(error);
  }
);
