import axios from 'axios';
import { SafeStorage } from '../utils/storage';
import { APP_CONFIG } from '../config/appConfig';
import { resolveRequestAuthToken } from '../utils/authToken';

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
      const token = await resolveRequestAuthToken(SafeStorage, APP_CONFIG.ENVIRONMENT);
      if (token) {
        config.headers.Authorization = `Bearer ${token}`;
      } else if (config.headers && 'Authorization' in config.headers) {
        delete config.headers.Authorization;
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
  (error) => {
    if (error.response?.status === 401) {
      console.warn('[apiClient] Unauthorized (401) — session token may have expired.');
    }
    return Promise.reject(error);
  }
);
