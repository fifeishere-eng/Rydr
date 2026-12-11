import { Platform } from 'react-native';
import { SafeStorage } from '../../utils/storage';

/**
 * React Native Persistence Evaluation (SafeStorage vs AsyncStorage):
 *
 * 1. Why raw `SafeStorage` cannot be passed directly to `getReactNativePersistence`:
 *    - Interface mismatch: `SafeStorage` exposes `getItemAsync`/`setItemAsync`/`deleteItemAsync`,
 *      while `@firebase/auth` expects `ReactNativeAsyncStorage` (`getItem`/`setItem`/`removeItem`).
 *    - Restricted key alphabet: `expo-secure-store` rejects keys containing `:` and throws on
 *      Firebase keys such as `firebase:authUser:<apiKey>:<appName>`, causing `SafeStorage` to
 *      catch and fall back to its volatile in-memory map (losing sessions across restarts).
 *    - 2048-byte entry limit: Firebase's serialized user JSON (`stsTokenManager` JWT + refresh token
 *      + provider metadata) frequently approaches or exceeds `expo-secure-store`'s 2 KB limit.
 *
 * 2. Why `AsyncStorage` is not used here:
 *    - `@react-native-async-storage/async-storage` is omitted to preserve the minimal existing
 *      dependency set and avoid unencrypted plaintext storage of refresh tokens on native devices.
 *
 * 3. Chosen Solution (`createSafeFirebaseStorageAdapter`):
 *    - Normalizes keys deterministically into SafeStorage-compliant `[a-zA-Z0-9._-]` identifiers.
 *    - Automatically splits native payloads > 1800 bytes into indexed chunks under SecureStore
 *      hardware-backed encryption, cleaning up stale chunks on overwrite or removal.
 *    - Stores single entries cleanly in `localStorage` on web and accepts an optional AsyncStorage
 *      provider override if ever introduced in future builds.
 */

export interface FirebaseReactNativeStorageAdapter {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
}

export interface KeyValueAsyncStorage {
  getItemAsync: (key: string) => Promise<string | null>;
  setItemAsync: (key: string, value: string) => Promise<void>;
  deleteItemAsync: (key: string) => Promise<void>;
}

const DEFAULT_NATIVE_CHUNK_SIZE = 1800;

function doubleHashHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + ((i + 1) & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function sanitizeFirebaseStorageKey(rawKey: string): string {
  const readablePrefix = rawKey
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 42);
  const digest = doubleHashHex(rawKey);
  return readablePrefix ? `fbauth.${readablePrefix}.${digest}` : `fbauth.${digest}`;
}

export function createSafeFirebaseStorageAdapter(
  storage: KeyValueAsyncStorage = SafeStorage,
  options: { isWeb?: boolean; maxChunkLength?: number } = {}
): FirebaseReactNativeStorageAdapter {
  const isWeb = options.isWeb ?? Platform.OS === 'web';
  const maxChunkLength = Math.max(256, options.maxChunkLength ?? DEFAULT_NATIVE_CHUNK_SIZE);

  return {
    getItem: async (rawKey: string): Promise<string | null> => {
      const safeKey = sanitizeFirebaseStorageKey(rawKey);
      if (isWeb) {
        return storage.getItemAsync(safeKey);
      }

      const metaRaw = await storage.getItemAsync(`${safeKey}.meta`);
      if (metaRaw) {
        try {
          const parsed = JSON.parse(metaRaw);
          const count = Number(parsed?.chunks);
          if (Number.isInteger(count) && count > 0) {
            const parts = await Promise.all(
              Array.from({ length: count }, (_, idx) => storage.getItemAsync(`${safeKey}.${idx}`))
            );
            if (parts.some((p) => typeof p !== 'string')) {
              return null;
            }
            return parts.join('');
          }
        } catch {
          return null;
        }
      }

      return storage.getItemAsync(safeKey);
    },

    setItem: async (rawKey: string, value: string): Promise<void> => {
      const safeKey = sanitizeFirebaseStorageKey(rawKey);
      if (isWeb) {
        await storage.setItemAsync(safeKey, value);
        return;
      }

      let previousChunkCount = 0;
      const existingMetaRaw = await storage.getItemAsync(`${safeKey}.meta`);
      if (existingMetaRaw) {
        try {
          const parsed = JSON.parse(existingMetaRaw);
          if (Number.isInteger(parsed?.chunks) && parsed.chunks > 0) {
            previousChunkCount = parsed.chunks;
          }
        } catch {
          previousChunkCount = 0;
        }
      }

      const chunks: string[] = [];
      if (value.length === 0) {
        chunks.push('');
      } else {
        for (let offset = 0; offset < value.length; offset += maxChunkLength) {
          chunks.push(value.slice(offset, offset + maxChunkLength));
        }
      }

      await Promise.all(
        chunks.map((chunk, idx) => storage.setItemAsync(`${safeKey}.${idx}`, chunk))
      );
      await storage.setItemAsync(
        `${safeKey}.meta`,
        JSON.stringify({ chunks: chunks.length, length: value.length })
      );

      if (previousChunkCount > chunks.length) {
        await Promise.all(
          Array.from({ length: previousChunkCount - chunks.length }, (_, offset) =>
            storage.deleteItemAsync(`${safeKey}.${chunks.length + offset}`)
          )
        );
      }
      await storage.deleteItemAsync(safeKey);
    },

    removeItem: async (rawKey: string): Promise<void> => {
      const safeKey = sanitizeFirebaseStorageKey(rawKey);
      if (!isWeb) {
        const metaRaw = await storage.getItemAsync(`${safeKey}.meta`);
        if (metaRaw) {
          try {
            const parsed = JSON.parse(metaRaw);
            const count = Number(parsed?.chunks);
            if (Number.isInteger(count) && count > 0) {
              await Promise.all(
                Array.from({ length: count }, (_, idx) =>
                  storage.deleteItemAsync(`${safeKey}.${idx}`)
                )
              );
            }
          } catch {
            // Ignore corrupt metadata during deletion
          }
        }
        await storage.deleteItemAsync(`${safeKey}.meta`);
      }
      await storage.deleteItemAsync(safeKey);
    },
  };
}
