import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const inMemoryStore: Record<string, string> = {};

export const SafeStorage = {
  getItemAsync: async (key: string): Promise<string | null> => {
    try {
      if (Platform.OS === 'web') {
        return localStorage.getItem(key);
      }
      const val = await SecureStore.getItemAsync(key);
      return val;
    } catch (e) {
      console.warn(`[SafeStorage] getItemAsync failed for ${key}, using memory fallback.`);
      return inMemoryStore[key] || null;
    }
  },
  setItemAsync: async (key: string, value: string): Promise<void> => {
    try {
      if (Platform.OS === 'web') {
        localStorage.setItem(key, value);
        return;
      }
      await SecureStore.setItemAsync(key, value);
    } catch (e) {
      console.warn(`[SafeStorage] setItemAsync failed for ${key}, using memory fallback.`);
      inMemoryStore[key] = value;
    }
  },
  deleteItemAsync: async (key: string): Promise<void> => {
    delete inMemoryStore[key];
    try {
      if (Platform.OS === 'web') {
        localStorage.removeItem(key);
        return;
      }
      await SecureStore.deleteItemAsync(key);
    } catch {
      // inMemoryStore[key] already cleared above
    }
  },
};
