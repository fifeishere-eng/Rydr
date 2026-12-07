import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendRoot = path.resolve(__dirname, '..');
const requireFromFrontend = createRequire(path.join(frontendRoot, 'package.json'));
const ts = requireFromFrontend('typescript');

function loadTsModule(relPath, customMocks = {}) {
  const fullPath = path.join(frontendRoot, relPath);
  const source = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    fileName: fullPath,
  }).outputText;

  const mod = { exports: {} };
  const localRequire = (specifier) => {
    if (Object.prototype.hasOwnProperty.call(customMocks, specifier)) {
      return customMocks[specifier];
    }
    throw new Error(`Unexpected module import in test: ${specifier}`);
  };

  const sandbox = {
    module: mod,
    exports: mod.exports,
    require: localRequire,
    console,
    localStorage: customMocks.__localStorage,
  };
  vm.runInNewContext(transpiled, sandbox, { filename: fullPath });
  return mod.exports;
}

function createMockNativeSecureStore({ shouldThrow = false } = {}) {
  const store = new Map();
  return {
    store,
    api: {
      getItemAsync: async (key) => {
        if (shouldThrow) throw new Error('SecureStore unavailable');
        return store.has(key) ? store.get(key) : null;
      },
      setItemAsync: async (key, value) => {
        if (shouldThrow) throw new Error('SecureStore unavailable');
        store.set(key, value);
      },
      deleteItemAsync: async (key) => {
        if (shouldThrow) throw new Error('SecureStore unavailable');
        store.delete(key);
      },
    },
  };
}

function createMockWebLocalStorage() {
  const store = new Map();
  return {
    store,
    api: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, value),
      removeItem: (key) => store.delete(key),
    },
  };
}

test('7a. Stale dev: token is removed from actual SafeStorage (native) without clearing settings or onboarding', async () => {
  const nativeMock = createMockNativeSecureStore();
  const { SafeStorage } = loadTsModule('src/utils/storage.ts', {
    'expo-secure-store': nativeMock.api,
    'react-native': { Platform: { OS: 'android' } },
  });
  const { clearStaleDevToken, USER_TOKEN_STORAGE_KEY } = loadTsModule('src/utils/authToken.ts');

  await SafeStorage.setItemAsync(USER_TOKEN_STORAGE_KEY, 'dev:user_affoholdings_gmail_com:passenger');
  await SafeStorage.setItemAsync('onboarding_completed', 'true');
  await SafeStorage.setItemAsync('@rydr_theme_preference', 'dark');
  await SafeStorage.setItemAsync('@rydr_voice_guidance_enabled', 'true');

  const removed = await clearStaleDevToken(SafeStorage);
  assert.equal(removed, true);
  assert.equal(await SafeStorage.getItemAsync(USER_TOKEN_STORAGE_KEY), null);
  assert.equal(nativeMock.store.has(USER_TOKEN_STORAGE_KEY), false);

  // Unrelated settings and onboarding keys must remain intact
  assert.equal(await SafeStorage.getItemAsync('onboarding_completed'), 'true');
  assert.equal(await SafeStorage.getItemAsync('@rydr_theme_preference'), 'dark');
  assert.equal(await SafeStorage.getItemAsync('@rydr_voice_guidance_enabled'), 'true');
});

test('7b. SafeStorage.deleteItemAsync clears both memory fallback and native store so dev: token cannot resurrect', async () => {
  let failNative = true;
  const nativeStore = new Map();
  const flakySecureStore = {
    getItemAsync: async (k) => {
      if (failNative) throw new Error('SecureStore unavailable');
      return nativeStore.has(k) ? nativeStore.get(k) : null;
    },
    setItemAsync: async (k, v) => {
      if (failNative) throw new Error('SecureStore unavailable');
      nativeStore.set(k, v);
    },
    deleteItemAsync: async (k) => {
      if (failNative) throw new Error('SecureStore unavailable');
      nativeStore.delete(k);
    },
  };

  const { SafeStorage } = loadTsModule('src/utils/storage.ts', {
    'expo-secure-store': flakySecureStore,
    'react-native': { Platform: { OS: 'ios' } },
  });
  const { clearStaleDevToken, USER_TOKEN_STORAGE_KEY } = loadTsModule('src/utils/authToken.ts');

  // Token initially saved into SafeStorage memory fallback while native SecureStore threw
  await SafeStorage.setItemAsync(USER_TOKEN_STORAGE_KEY, 'dev:user_cached:passenger');
  assert.equal(await SafeStorage.getItemAsync(USER_TOKEN_STORAGE_KEY), 'dev:user_cached:passenger');

  // Later native SecureStore recovers during delete, then fails again on read — memory fallback must be empty
  failNative = false;
  await SafeStorage.deleteItemAsync(USER_TOKEN_STORAGE_KEY);
  failNative = true;
  assert.equal(await SafeStorage.getItemAsync(USER_TOKEN_STORAGE_KEY), null);

  // Re-test clearStaleDevToken while entirely in memory fallback
  await SafeStorage.setItemAsync(USER_TOKEN_STORAGE_KEY, 'dev:user_mem:passenger');
  const removed = await clearStaleDevToken(SafeStorage);
  assert.equal(removed, true);
  assert.equal(await SafeStorage.getItemAsync(USER_TOKEN_STORAGE_KEY), null);
});

test('8. Staging and production never attach dev: credentials (and purge them), while development preserves dev: behavior', async () => {
  const webMock = createMockWebLocalStorage();
  const { SafeStorage } = loadTsModule('src/utils/storage.ts', {
    'expo-secure-store': {},
    'react-native': { Platform: { OS: 'web' } },
    __localStorage: webMock.api,
  });
  const { resolveRequestAuthToken, USER_TOKEN_STORAGE_KEY } = loadTsModule('src/utils/authToken.ts');

  // Staging blocks & purges dev: token
  await SafeStorage.setItemAsync(USER_TOKEN_STORAGE_KEY, 'dev:user_affoholdings_gmail_com:passenger');
  assert.equal(await resolveRequestAuthToken(SafeStorage, 'staging'), null);
  assert.equal(await SafeStorage.getItemAsync(USER_TOKEN_STORAGE_KEY), null);

  // Production blocks & purges dev: token
  await SafeStorage.setItemAsync(USER_TOKEN_STORAGE_KEY, 'dev:user_affoholdings_gmail_com:passenger');
  assert.equal(await resolveRequestAuthToken(SafeStorage, 'production'), null);
  assert.equal(await SafeStorage.getItemAsync(USER_TOKEN_STORAGE_KEY), null);

  // Development preserves existing dev: token behavior
  await SafeStorage.setItemAsync(USER_TOKEN_STORAGE_KEY, 'dev:local_dev:passenger');
  assert.equal(await resolveRequestAuthToken(SafeStorage, 'development'), 'dev:local_dev:passenger');
});

test('9. Legitimate Firebase ID tokens are never removed and remain attached in staging and production', async () => {
  const nativeMock = createMockNativeSecureStore();
  const { SafeStorage } = loadTsModule('src/utils/storage.ts', {
    'expo-secure-store': nativeMock.api,
    'react-native': { Platform: { OS: 'android' } },
  });
  const { clearStaleDevToken, resolveRequestAuthToken, USER_TOKEN_STORAGE_KEY } =
    loadTsModule('src/utils/authToken.ts');

  const firebaseJwt = 'eyJhbGciOiJSUzI1NiIsImtpZCI6ImFiYyJ9.eyJ1aWQiOiJmYi0xMjMifQ.signature';
  await SafeStorage.setItemAsync(USER_TOKEN_STORAGE_KEY, firebaseJwt);

  // clearStaleDevToken must preserve legitimate Firebase ID token
  const removed = await clearStaleDevToken(SafeStorage);
  assert.equal(removed, false);
  assert.equal(await SafeStorage.getItemAsync(USER_TOKEN_STORAGE_KEY), firebaseJwt);

  // resolveRequestAuthToken preserves and returns legitimate Firebase ID token in staging & production
  assert.equal(await resolveRequestAuthToken(SafeStorage, 'staging'), firebaseJwt);
  assert.equal(await resolveRequestAuthToken(SafeStorage, 'production'), firebaseJwt);
  assert.equal(await SafeStorage.getItemAsync(USER_TOKEN_STORAGE_KEY), firebaseJwt);
});
