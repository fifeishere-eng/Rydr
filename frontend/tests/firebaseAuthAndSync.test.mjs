import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_ROOT = path.resolve(__dirname, '..');
const requireFromFrontend = createRequire(path.join(FRONTEND_ROOT, 'package.json'));
const ts = requireFromFrontend('typescript');

function loadTsModule(relPath, customMocks = {}, moduleCache = new Map()) {
  const fullPath = path.join(FRONTEND_ROOT, relPath);
  if (moduleCache.has(fullPath)) {
    return moduleCache.get(fullPath).exports;
  }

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
  moduleCache.set(fullPath, mod);
  const dir = path.dirname(fullPath);

  const localRequire = (specifier) => {
    if (Object.prototype.hasOwnProperty.call(customMocks, specifier)) {
      return customMocks[specifier];
    }
    if (specifier.startsWith('.')) {
      const candidate = path.resolve(dir, specifier);
      for (const ext of ['.ts', '.tsx', '.js']) {
        if (fs.existsSync(candidate + ext)) {
          return loadTsModule(
            path.relative(FRONTEND_ROOT, candidate + ext),
            customMocks,
            moduleCache
          );
        }
      }
    }
    return requireFromFrontend(specifier);
  };

  const sandbox = {
    module: mod,
    exports: mod.exports,
    require: localRequire,
    console,
    process: customMocks.__process ?? process,
    localStorage: customMocks.__localStorage,
    fetch: customMocks.__fetch ?? globalThis.fetch,
    URL,
    URLSearchParams,
    TextEncoder,
    Uint8Array,
    Uint32Array,
    DataView,
    setTimeout,
    clearTimeout,
    crypto: globalThis.crypto,
    __DEV__: false,
  };
  vm.runInNewContext(transpiled, sandbox, { filename: fullPath });
  return mod.exports;
}

function createStrictNativeSecureStore() {
  const store = new Map();
  const keyPattern = /^[a-zA-Z0-9._-]+$/;
  return {
    store,
    api: {
      getItemAsync: async (key) => {
        if (!key || !keyPattern.test(key)) {
          throw new Error(`Invalid key provided to SecureStore: ${key}`);
        }
        return store.has(key) ? store.get(key) : null;
      },
      setItemAsync: async (key, value) => {
        if (!key || !keyPattern.test(key)) {
          throw new Error(`Invalid key provided to SecureStore: ${key}`);
        }
        if (String(value).length > 2048) {
          throw new Error(`Value exceeds SecureStore 2048-byte limit (${String(value).length})`);
        }
        store.set(key, String(value));
      },
      deleteItemAsync: async (key) => {
        if (!key || !keyPattern.test(key)) {
          throw new Error(`Invalid key provided to SecureStore: ${key}`);
        }
        store.delete(key);
      },
    },
  };
}

test('1. Firebase config reads EXPO_PUBLIC_FIREBASE_* without inventing placeholders', () => {
  const configMod = loadTsModule('src/services/firebase/config.ts');

  const unconfigured = configMod.readFirebaseEnvironment({});
  assert.equal(unconfigured.configured, false);
  assert.equal(unconfigured.config.projectId, 'rydr-2f9b9');
  assert.equal(unconfigured.config.apiKey, '');
  assert.ok(unconfigured.missingRequiredKeys.includes('EXPO_PUBLIC_FIREBASE_API_KEY'));
  assert.ok(unconfigured.missingRequiredKeys.includes('EXPO_PUBLIC_FIREBASE_APP_ID'));

  const placeholderEnv = configMod.readFirebaseEnvironment({
    EXPO_PUBLIC_FIREBASE_API_KEY: '<replace_me>',
    EXPO_PUBLIC_FIREBASE_PROJECT_ID: 'rydr-2f9b9',
    EXPO_PUBLIC_FIREBASE_APP_ID: 'YOUR_APP_ID',
  });
  assert.equal(placeholderEnv.configured, false);

  const valid = configMod.readFirebaseEnvironment({
    EXPO_PUBLIC_FIREBASE_API_KEY: 'AIzaTestKey123',
    EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: 'rydr-2f9b9.firebaseapp.com',
    EXPO_PUBLIC_FIREBASE_PROJECT_ID: 'rydr-2f9b9',
    EXPO_PUBLIC_FIREBASE_APP_ID: '1:123456:web:abcdef',
    EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID: '12345-ios.apps.googleusercontent.com',
  });
  assert.equal(valid.configured, true);
  assert.deepEqual([...valid.missingRequiredKeys], []);
  assert.equal(valid.googleOAuth.iosClientId, '12345-ios.apps.googleusercontent.com');
});

test('2. SafeStorage Firebase persistence adapter normalizes colon keys, chunks >2KB payloads, and survives restart', async () => {
  const strictSecure = createStrictNativeSecureStore();
  const { SafeStorage } = loadTsModule('src/utils/storage.ts', {
    'expo-secure-store': strictSecure.api,
    'react-native': { Platform: { OS: 'ios' } },
  });
  const { createSafeFirebaseStorageAdapter } = loadTsModule('src/services/firebase/persistence.ts', {
    'react-native': { Platform: { OS: 'ios' } },
    '../../utils/storage': { SafeStorage },
  });

  const adapter = createSafeFirebaseStorageAdapter(SafeStorage, {
    isWeb: false,
    maxChunkLength: 1800,
  });

  // Simulated large Firebase Auth persisted user JSON (>2800 bytes) stored under key with ':' colons
  const firebaseKey = 'firebase:authUser:AIzaTestKey123:rydr';
  const sessionPayload = JSON.stringify({
    uid: 'fb-user-001',
    email: 'ada@rydr.ng',
    stsTokenManager: {
      refreshToken: 'AEu4IL_refresh_token_' + 'r'.repeat(400),
      accessToken: 'eyJhbGciOiJSUzI1NiJ9.' + 'a'.repeat(2100) + '.sig',
      expirationTime: Date.now() + 3600_000,
    },
  });
  assert.ok(sessionPayload.length > 2500);

  await adapter.setItem(firebaseKey, sessionPayload);

  // Every native key in SecureStore obeys [a-zA-Z0-9._-] and is stored in >=2 chunks (none hit volatile memory)
  assert.ok(strictSecure.store.size >= 3);
  assert.equal(await adapter.getItem(firebaseKey), sessionPayload);

  // Recreate adapter cleanly (simulating full app restart without any in-memory map)
  const restartedStorage = loadTsModule('src/utils/storage.ts', {
    'expo-secure-store': strictSecure.api,
    'react-native': { Platform: { OS: 'ios' } },
  }).SafeStorage;
  const restartedAdapter = createSafeFirebaseStorageAdapter(restartedStorage, {
    isWeb: false,
    maxChunkLength: 1800,
  });
  assert.equal(await restartedAdapter.getItem(firebaseKey), sessionPayload);

  // Smaller overwrite removes stale trailing chunks
  await restartedAdapter.setItem(firebaseKey, '{"small":true}');
  assert.equal(await restartedAdapter.getItem(firebaseKey), '{"small":true}');
  assert.equal(strictSecure.store.size, 2); // 1 chunk + 1 meta

  // Full removal cleans all chunks + metadata
  await restartedAdapter.removeItem(firebaseKey);
  assert.equal(await restartedAdapter.getItem(firebaseKey), null);
  assert.equal(strictSecure.store.size, 0);
});

test('3. Native Google sign-in uses Expo-compatible system-browser PKCE OAuth (never signInWithPopup)', async () => {
  const googleMod = loadTsModule('src/services/firebase/googleOAuth.ts', {
    'react-native': { Platform: { OS: 'ios' }, Linking: {} },
  });

  // Parse both custom app schemes and Google reversed client ID callbacks
  const parsedCustom = googleMod.parseGoogleCallbackUrl(
    'rydr://auth/google?code=auth_code_99&state=st_123'
  );
  assert.equal(parsedCustom.code, 'auth_code_99');
  assert.equal(parsedCustom.state, 'st_123');

  const parsedIos = googleMod.parseGoogleCallbackUrl(
    'com.googleusercontent.apps.123-ios:/oauthredirect?code=ios_code&state=s_1'
  );
  assert.equal(parsedIos.code, 'ios_code');

  let launchedUrl = '';
  let capturedListener = null;
  let tokenExchangeBody = '';

  const tokens = await googleMod.performNativeGooglePkceSignIn(
    {
      webClientId: '',
      iosClientId: '998877-ios.apps.googleusercontent.com',
      androidClientId: '',
      redirectUri: '',
    },
    {
      platformOs: 'ios',
      openExternalUrl: async (url) => {
        launchedUrl = url;
        const parsedLaunch = new URL(url);
        const launchedState = parsedLaunch.searchParams.get('state');
        assert.equal(
          parsedLaunch.searchParams.get('redirect_uri'),
          'com.googleusercontent.apps.998877-ios:/oauthredirect'
        );
        assert.equal(parsedLaunch.searchParams.get('code_challenge_method'), 'S256');
        setTimeout(() => {
          capturedListener(
            `com.googleusercontent.apps.998877-ios:/oauthredirect?code=google_auth_code_42&state=${launchedState}`
          );
        }, 10);
      },
      subscribeUrl: (listener) => {
        capturedListener = listener;
        return () => {
          capturedListener = null;
        };
      },
      fetchImpl: async (url, init) => {
        assert.equal(url, 'https://oauth2.googleapis.com/token');
        tokenExchangeBody = String(init.body);
        return {
          ok: true,
          json: async () => ({
            id_token: 'google.id.jwt.token',
            access_token: 'ya29.access.token',
          }),
        };
      },
    }
  );

  assert.match(launchedUrl, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
  assert.match(tokenExchangeBody, /code=google_auth_code_42/);
  assert.match(tokenExchangeBody, /code_verifier=/);
  assert.equal(tokens.idToken, 'google.id.jwt.token');
  assert.equal(tokens.accessToken, 'ya29.access.token');

  // Verify firebaseAuthService native Google flow never invokes signInWithPopup and rejects if native config missing
  const authServiceFile = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/services/firebase/firebaseAuthService.ts'),
    'utf8'
  );
  assert.match(authServiceFile, /if \(isWeb\)[\s\S]*signInWithPopup/);
  assert.match(authServiceFile, /performNativeGooglePkceSignIn/);
});

test('4. Email registration, login, password reset, session restoration, and guest upgrade preserve data end-to-end', async () => {
  const storageMap = new Map();
  const SafeStorageMock = {
    getItemAsync: async (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItemAsync: async (k, v) => {
      storageMap.set(k, v);
    },
    deleteItemAsync: async (k) => {
      storageMap.delete(k);
    },
  };

  let tokenObserver = null;
  const mockFirebaseState = {
    configured: true,
    initialUser: null,
    idToken: 'eyJhbGciOiJSUzI1NiJ9.initial_valid_token.sig',
    resetEmailsSent: [],
    signedOut: false,
  };

  const mockFirebaseService = {
    isConfigured: () => mockFirebaseState.configured,
    getMissingConfigKeys: () => [],
    signUpWithEmail: async (email, _pw, fullName) => ({
      uid: 'fb-uid-signup-1',
      email,
      fullName,
      idToken: 'eyJhbGciOiJSUzI1NiJ9.signup_token.sig',
      provider: 'password',
    }),
    signInWithEmail: async (email) => ({
      uid: 'fb-uid-signin-1',
      email,
      fullName: 'Adaeze Okafor',
      idToken: mockFirebaseState.idToken,
      provider: 'password',
    }),
    signInWithGoogle: async () => ({
      uid: 'fb-uid-google-1',
      email: 'ada.google@rydr.ng',
      fullName: 'Ada Google',
      idToken: 'eyJhbGciOiJSUzI1NiJ9.google_token.sig',
      provider: 'google.com',
    }),
    sendPasswordReset: async (email) => {
      mockFirebaseState.resetEmailsSent.push(email);
    },
    signOut: async () => {
      mockFirebaseState.signedOut = true;
    },
    getIdToken: async (forceRefresh) =>
      forceRefresh
        ? 'eyJhbGciOiJSUzI1NiJ9.refreshed_token.sig'
        : mockFirebaseState.idToken,
    waitForInitialAuthState: async () => mockFirebaseState.initialUser,
    onIdTokenChanged: (cb) => {
      tokenObserver = cb;
      return () => {
        tokenObserver = null;
      };
    },
  };

  const apiPosts = [];
  let tokenProviderRef = null;
  const mockApiClient = {
    post: async (url, body, config) => {
      apiPosts.push({ url, body, headers: config?.headers });
      if (url === '/auth/guest') {
        return {
          data: {
            data: {
              id: 'guest-db-100',
              email: null,
              full_name: 'Guest User',
              is_guest: true,
              firebase_uid: 'guest-uuid-100',
              onboarding_completed: false,
            },
          },
        };
      }
      if (url === '/auth/upgrade') {
        return {
          data: {
            data: {
              id: 'guest-db-100',
              email: body.email,
              full_name: body.full_name,
              is_guest: false,
              firebase_uid: 'fb-uid-signup-1',
              onboarding_completed: true,
            },
          },
        };
      }
      if (url === '/auth/sync') {
        return {
          data: {
            data: {
              id: 'user-db-200',
              email: body.email,
              full_name: body.full_name,
              is_guest: false,
              firebase_uid: 'fb-uid-signin-1',
              onboarding_completed: true,
            },
          },
        };
      }
      return { data: { data: {} } };
    },
    patch: async () => ({ data: { data: {} } }),
  };

  let postUpgradeSyncCalled = 0;
  const cache = new Map();
  const authStoreMod = loadTsModule(
    'src/store/useAuthStore.ts',
    {
      '../utils/storage': { SafeStorage: SafeStorageMock },
      '../api/client': {
        apiClient: mockApiClient,
        setAuthTokenProvider: (provider) => {
          tokenProviderRef = provider;
        },
      },
      '../config/appConfig': { APP_CONFIG: { ENVIRONMENT: 'production' } },
      './useSettingsStore': { isDemoFallbackAllowed: () => false },
      '../services/firebase/firebaseAuthService': { firebaseAuthService: mockFirebaseService },
    },
    cache
  );

  authStoreMod.registerPostAuthSyncHook(async () => {
    postUpgradeSyncCalled += 1;
  });

  const store = authStoreMod.useAuthStore;

  // A. Start as guest (no Firebase auth required)
  await store.getState().createGuestSession();
  assert.equal(store.getState().user.id, 'guest-db-100');
  assert.equal(store.getState().user.is_guest, true);
  assert.equal(store.getState().token, null);

  // B. Save onboarding completion as guest & begin upgrade (must NOT lose guest ID!)
  await SafeStorageMock.setItemAsync('onboarding_completed', 'true');
  await store.getState().beginGuestUpgrade('SignUp');
  assert.equal(store.getState().user, null);
  assert.equal(store.getState().pendingGuestUser.id, 'guest-db-100');
  assert.equal(store.getState().authEntryIntent, 'upgrade_signup');

  // Cancel returns smoothly to Guest session
  await store.getState().cancelGuestUpgrade();
  assert.equal(store.getState().user.id, 'guest-db-100');
  assert.equal(store.getState().pendingGuestUser, null);

  // Begin upgrade again -> complete email signup -> upgrades guest with real Firebase ID token
  await store.getState().beginGuestUpgrade('SignUp');
  await store.getState().signUpWithEmail('new@rydr.ng', 'StrongPass123', 'Adaeze Okafor');

  const upgradeCall = apiPosts.find((c) => c.url === '/auth/upgrade');
  assert.ok(upgradeCall);
  assert.equal(upgradeCall.body.old_guest_id, 'guest-db-100');
  assert.equal(upgradeCall.headers.Authorization, 'Bearer eyJhbGciOiJSUzI1NiJ9.signup_token.sig');
  assert.equal(store.getState().user.id, 'guest-db-100');
  assert.equal(store.getState().user.is_guest, false);
  assert.equal(store.getState().isAuthenticated, true);
  assert.equal(postUpgradeSyncCalled, 1);

  // C. Background token rotation updates stored token seamlessly
  assert.ok(tokenObserver);
  await tokenObserver({
    uid: 'fb-uid-signup-1',
    email: 'new@rydr.ng',
    fullName: 'Adaeze Okafor',
    idToken: 'eyJhbGciOiJSUzI1NiJ9.auto_rotated.sig',
    provider: 'password',
  });
  assert.equal(store.getState().token, 'eyJhbGciOiJSUzI1NiJ9.auto_rotated.sig');
  assert.equal(await SafeStorageMock.getItemAsync('userToken'), 'eyJhbGciOiJSUzI1NiJ9.auto_rotated.sig');

  // D. Password reset triggers Firebase reset
  await store.getState().sendPasswordReset('new@rydr.ng');
  assert.deepEqual(mockFirebaseState.resetEmailsSent, ['new@rydr.ng']);

  // E. Session restore across cold restart loads persisted Firebase session & refreshes profile
  mockFirebaseState.initialUser = {
    uid: 'fb-uid-signin-1',
    email: 'ada@rydr.ng',
    fullName: 'Adaeze Okafor',
    idToken: 'eyJhbGciOiJSUzI1NiJ9.restored_on_boot.sig',
    provider: 'password',
  };
  await SafeStorageMock.setItemAsync(
    'userData',
    JSON.stringify({
      id: 'user-db-200',
      email: 'ada@rydr.ng',
      full_name: 'Adaeze Okafor',
      is_guest: false,
      firebase_uid: 'fb-uid-signin-1',
    })
  );
  await store.getState().restoreSession();
  assert.equal(store.getState().isAuthenticated, true);
  assert.equal(store.getState().token, 'eyJhbGciOiJSUzI1NiJ9.restored_on_boot.sig');
  assert.ok(tokenProviderRef);
  assert.equal(await tokenProviderRef.getIdToken(true), 'eyJhbGciOiJSUzI1NiJ9.refreshed_token.sig');

  // F. Logout clears auth state while preserving unsynced local-only saved places
  await SafeStorageMock.setItemAsync(
    'local_saved_locations',
    JSON.stringify([
      { id: 'uuid-synced', name: 'Work', address: 'VI', latitude: 6.42, longitude: 3.42, syncPending: false },
      { id: 'saved-unsynced-1', name: 'Mom', address: 'Surulere', latitude: 6.5, longitude: 3.35, syncPending: true },
    ])
  );
  await store.getState().logout();
  assert.equal(mockFirebaseState.signedOut, true);
  assert.equal(store.getState().isAuthenticated, false);
  const remainingPlaces = JSON.parse(await SafeStorageMock.getItemAsync('local_saved_locations'));
  assert.equal(remainingPlaces.length, 1);
  assert.equal(remainingPlaces[0].name, 'Mom');
});

test('5. API client retries once on 401 with forced Firebase ID token refresh and flags session expiration if refresh fails', async () => {
  const storageMap = new Map();
  storageMap.set('userToken', 'expired.firebase.jwt');
  const SafeStorageMock = {
    getItemAsync: async (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItemAsync: async (k, v) => storageMap.set(k, v),
    deleteItemAsync: async (k) => storageMap.delete(k),
  };

  let requestInterceptorFn = null;
  let responseRejectedFn = null;
  const mockAxiosCalls = [];
  let failRetry = false;

  const fakeAxiosInstance = (config) => {
    mockAxiosCalls.push(config);
    if (failRetry) {
      return Promise.reject({ response: { status: 401 }, config });
    }
    return Promise.resolve({ status: 200, data: { success: true }, config });
  };
  fakeAxiosInstance.interceptors = {
    request: {
      use: (onFulfilled) => {
        requestInterceptorFn = onFulfilled;
      },
    },
    response: {
      use: (_onFulfilled, onRejected) => {
        responseRejectedFn = onRejected;
      },
    },
  };

  const clientMod = loadTsModule('src/api/client.ts', {
    axios: {
      default: { create: () => fakeAxiosInstance },
      create: () => fakeAxiosInstance,
    },
    '../utils/storage': { SafeStorage: SafeStorageMock },
    '../config/appConfig': { APP_CONFIG: { API_BASE_URL: 'https://api.rydr.ng/api/v1', ENVIRONMENT: 'production' } },
  });

  let refreshMode = 'succeed';
  let invalidatedCount = 0;

  clientMod.setAuthTokenProvider({
    getIdToken: async (forceRefresh) => {
      if (forceRefresh) {
        if (refreshMode === 'fail') return null;
        return 'fresh.refreshed.firebase.jwt';
      }
      return 'expired.firebase.jwt';
    },
    onSessionInvalidated: () => {
      invalidatedCount += 1;
    },
  });

  const reqConfig = await requestInterceptorFn({ headers: {}, url: '/dashboard/summary' });
  assert.equal(reqConfig.headers.Authorization, 'Bearer expired.firebase.jwt');

  // Simulate 401 response -> triggers forced refresh & single replay
  const retriedResponse = await responseRejectedFn({
    response: { status: 401 },
    config: { ...reqConfig },
  });
  assert.equal(retriedResponse.status, 200);
  assert.equal(mockAxiosCalls[0].headers.Authorization, 'Bearer fresh.refreshed.firebase.jwt');
  assert.equal(mockAxiosCalls[0]._authRetry, true);
  assert.equal(invalidatedCount, 0);

  // If forced refresh returns null, calls onSessionInvalidated without looping
  refreshMode = 'fail';
  await assert.rejects(
    () => responseRejectedFn({ response: { status: 401 }, config: { ...reqConfig } }),
    (err) => err.response.status === 401
  );
  assert.equal(invalidatedCount, 1);

  // Also test Retry failing with 401 doesn't infinite loop
  refreshMode = 'succeed';
  failRetry = true;
  await assert.rejects(
    () =>
      responseRejectedFn({
        response: { status: 401 },
        config: { headers: { Authorization: 'Bearer expired' }, _authRetry: true },
      })
  );
});

test('6. Saved-place reconciliation preserves local-only records, uploads pending creations/edits, and respects deletions', async () => {
  const storageMap = new Map();
  storageMap.set(
    'local_saved_locations',
    JSON.stringify([
      {
        id: 'saved-guest-home',
        name: 'Home',
        address: '14 Admiralty Way, Lekki',
        latitude: 6.4475,
        longitude: 3.4625,
        syncPending: true,
      },
      {
        id: 'cloud-work-1',
        name: 'Work',
        address: 'Marina New Building',
        latitude: 6.4531,
        longitude: 3.3958,
        syncPending: true,
      },
    ])
  );
  storageMap.set('local_deleted_saved_place_ids', JSON.stringify(['cloud-old-gym']));

  const apiLog = [];
  const mockApi = {
    get: async (url) => {
      if (url === '/dashboard/summary') {
        return {
          data: {
            data: {
              active_journeys: [],
              saved_locations: [
                {
                  id: 'cloud-work-1',
                  name: 'Work',
                  address: 'Old Marina Address',
                  latitude: 6.45,
                  longitude: 3.39,
                },
                {
                  id: 'cloud-old-gym',
                  name: 'Gym',
                  address: 'Ikoyi',
                  latitude: 6.455,
                  longitude: 3.43,
                },
                {
                  id: 'cloud-school-1',
                  name: 'School',
                  address: 'UNILAG Akoka',
                  latitude: 6.5158,
                  longitude: 3.3898,
                },
              ],
              recent_destinations: [
                {
                  id: 'cloud-rec-1',
                  address: 'Oshodi Terminal',
                  latitude: 6.5568,
                  longitude: 3.3488,
                  last_visited_at: '2026-12-08T10:00:00Z',
                },
              ],
            },
          },
        };
      }
      return { data: {} };
    },
    post: async (url, payload) => {
      apiLog.push({ method: 'POST', url, payload });
      return {
        data: {
          data: {
            id: 'cloud-home-created-99',
            ...payload,
          },
        },
      };
    },
    put: async (url, payload) => {
      apiLog.push({ method: 'PUT', url, payload });
      return {
        data: {
          data: {
            id: 'cloud-work-1',
            ...payload,
          },
        },
      };
    },
    delete: async (url) => {
      apiLog.push({ method: 'DELETE', url });
      return { data: { data: true } };
    },
  };

  const dashboardMod = loadTsModule('src/store/useDashboardStore.ts', {
    '../utils/storage': {
      SafeStorage: {
        getItemAsync: async (k) => (storageMap.has(k) ? storageMap.get(k) : null),
        setItemAsync: async (k, v) => {
          storageMap.set(k, v);
        },
        deleteItemAsync: async (k) => {
          storageMap.delete(k);
        },
      },
    },
    '../api/client': { apiClient: mockApi },
    './useAuthStore': {
      registerPostAuthSyncHook: () => {},
      useAuthStore: {
        getState: () => ({
          user: { id: 'user-1', is_guest: false, firebase_uid: 'fb-1' },
          token: 'valid.firebase.jwt',
        }),
      },
    },
    '../utils/analytics': { Analytics: { logEvent: () => {} } },
  });

  await dashboardMod.useDashboardStore.getState().fetchDashboardData();
  const saved = dashboardMod.useDashboardStore.getState().savedLocations;

  // Local-only Home was uploaded and reconciled with canonical cloud ID; Work kept newer local edit; School kept; deleted Gym removed
  assert.ok(apiLog.some((c) => c.method === 'DELETE' && c.url.endsWith('/cloud-old-gym')));
  assert.ok(apiLog.some((c) => c.method === 'POST' && c.url === '/dashboard/saved-places' && c.payload.name === 'Home'));
  assert.ok(apiLog.some((c) => c.method === 'PUT' && c.url.endsWith('/cloud-work-1') && c.payload.address === 'Marina New Building'));

  const names = [...saved].map((s) => s.name).sort();
  assert.deepEqual(names, ['Home', 'School', 'Work']);
  const home = saved.find((s) => s.name === 'Home');
  assert.equal(home.id, 'cloud-home-created-99');
  assert.equal(home.syncPending, false);
});

test('7. Phase 1 Issue 1: Static EXPO_PUBLIC_FIREBASE_* references for Expo bundling and zero admin secrets', () => {
  const configSource = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/services/firebase/config.ts'),
    'utf8'
  );

  const expectedStaticKeys = [
    'process.env.EXPO_PUBLIC_FIREBASE_API_KEY',
    'process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN',
    'process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID',
    'process.env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET',
    'process.env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID',
    'process.env.EXPO_PUBLIC_FIREBASE_APP_ID',
    'process.env.EXPO_PUBLIC_FIREBASE_MEASUREMENT_ID',
    'process.env.EXPO_PUBLIC_FIREBASE_GOOGLE_WEB_CLIENT_ID',
    'process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID',
    'process.env.EXPO_PUBLIC_FIREBASE_GOOGLE_IOS_CLIENT_ID',
    'process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID',
    'process.env.EXPO_PUBLIC_FIREBASE_GOOGLE_ANDROID_CLIENT_ID',
    'process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID',
    'process.env.EXPO_PUBLIC_GOOGLE_REDIRECT_URI',
  ];
  for (const expr of expectedStaticKeys) {
    assert.ok(configSource.includes(expr), `Missing static Babel-inlinable ref: ${expr}`);
  }
  assert.equal(configSource.includes('FIREBASE_SERVICE_ACCOUNT'), false);
  assert.equal(configSource.includes('GOOGLE_APPLICATION_CREDENTIALS'), false);

  const configMod = loadTsModule('src/services/firebase/config.ts', {
    __process: {
      env: {
        EXPO_PUBLIC_FIREBASE_API_KEY: 'AIzaRuntimeStaticKey99',
        EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: 'rydr-2f9b9.firebaseapp.com',
        EXPO_PUBLIC_FIREBASE_PROJECT_ID: 'rydr-2f9b9',
        EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET: 'rydr-2f9b9.firebasestorage.app',
        EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID: '1234567890',
        EXPO_PUBLIC_FIREBASE_APP_ID: '1:1234567890:web:abc123',
        EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID: 'web-client.apps.googleusercontent.com',
      },
    },
  });

  const envSnapshot = configMod.readFirebaseEnvironment();
  assert.equal(envSnapshot.configured, true);
  assert.equal(envSnapshot.config.apiKey, 'AIzaRuntimeStaticKey99');
  assert.equal(envSnapshot.config.projectId, 'rydr-2f9b9');
  assert.equal(envSnapshot.config.appId, '1:1234567890:web:abc123');
  assert.equal(envSnapshot.googleOAuth.webClientId, 'web-client.apps.googleusercontent.com');
  assert.deepEqual([...envSnapshot.missingRequiredKeys], []);
});

test('8. Phase 1 Issue 2: isInitializing vs isLoading separation keeps SignIn/SignUp mounted on failure', async () => {
  const navSource = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/navigation/RootNavigator.tsx'),
    'utf8'
  );
  assert.ok(navSource.includes('isInitializing: isAuthInitializing'));
  assert.ok(navSource.includes('if (isAuthInitializing || isOnboardingLoading)'));
  assert.ok(navSource.includes('hasCompletedOnboarding || Boolean(user?.onboarding_completed)'));

  const signInSource = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/screens/auth/SignInScreen.tsx'),
    'utf8'
  );
  const signUpSource = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/screens/auth/SignUpScreen.tsx'),
    'utf8'
  );
  assert.ok(signInSource.includes('response?.data?.detail'));
  assert.ok(signUpSource.includes('response?.data?.detail'));

  const storageMap = new Map();
  const SafeStorageMock = {
    getItemAsync: async (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItemAsync: async (k, v) => {
      storageMap.set(k, String(v));
    },
    deleteItemAsync: async (k) => {
      storageMap.delete(k);
    },
  };

  let failSignIn = true;
  let observedInitializingDuringSignIn = null;
  let observedLoadingDuringSignIn = null;

  let storeRef = null;
  const mockFirebaseService = {
    isConfigured: () => true,
    getMissingConfigKeys: () => [],
    waitForInitialAuthState: async () => null,
    onIdTokenChanged: () => () => {},
    getIdToken: async () => null,
    signInWithEmail: async () => {
      observedInitializingDuringSignIn = storeRef.getState().isInitializing;
      observedLoadingDuringSignIn = storeRef.getState().isLoading;
      if (failSignIn) {
        throw new Error('Incorrect email or password.');
      }
      return {
        uid: 'fb-uid-1',
        email: 'ada@rydr.ng',
        fullName: 'Ada',
        idToken: 'eyJhbGciOiJSUzI1NiJ9.valid.sig',
        provider: 'password',
      };
    },
    signUpWithEmail: async () => {
      throw new Error('Email already exists.');
    },
    signOut: async () => {},
  };

  const authStoreMod = loadTsModule('src/store/useAuthStore.ts', {
    '../utils/storage': { SafeStorage: SafeStorageMock },
    '../api/client': {
      apiClient: { post: async () => ({ data: { data: {} } }), patch: async () => ({ data: { data: {} } }) },
      setAuthTokenProvider: () => {},
    },
    '../config/appConfig': { APP_CONFIG: { ENVIRONMENT: 'production' } },
    './useSettingsStore': { isDemoFallbackAllowed: () => false },
    '../services/firebase/firebaseAuthService': { firebaseAuthService: mockFirebaseService },
  });

  storeRef = authStoreMod.useAuthStore;

  // Before restoreSession: cold-start initializing=true, interactive button loading=false
  assert.equal(storeRef.getState().isInitializing, true);
  assert.equal(storeRef.getState().isLoading, false);

  await storeRef.getState().restoreSession();
  assert.equal(storeRef.getState().isInitializing, false);
  assert.equal(storeRef.getState().isLoading, false);

  // Failed signIn must NEVER flip isInitializing back to true (which unmounts NavigationContainer)
  await assert.rejects(
    () => storeRef.getState().signInWithEmail('ada@rydr.ng', 'wrong-pass'),
    /Incorrect email or password/
  );
  assert.equal(observedInitializingDuringSignIn, false);
  assert.equal(observedLoadingDuringSignIn, true);
  assert.equal(storeRef.getState().isInitializing, false);
  assert.equal(storeRef.getState().isLoading, false);
  assert.equal(storeRef.getState().isAuthenticated, false);
  // Global RootNavigator stack remains on Auth group rather than unmounting
  assert.equal(storeRef.getState().user, null);

  // Failed signUp also leaves isInitializing=false
  await assert.rejects(
    () => storeRef.getState().signUpWithEmail('ada@rydr.ng', 'StrongPass123', 'Ada'),
    /Email already exists/
  );
  assert.equal(storeRef.getState().isInitializing, false);
  assert.equal(storeRef.getState().isLoading, false);
});

test('9. Phase 1 Issue 3: API client obtains Firebase currentUser token BEFORE state.user exists, blocks guest leaks, cleans up on sync failure', async () => {
  const storageMap = new Map();
  const SafeStorageMock = {
    getItemAsync: async (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItemAsync: async (k, v) => {
      storageMap.set(k, String(v));
    },
    deleteItemAsync: async (k) => {
      storageMap.delete(k);
    },
  };

  let requestInterceptor = null;
  let responseErrorInterceptor = null;
  const sentHeaders = [];
  let force401Once = true;
  let failSyncWithConflict = false;

  const mockAxiosInstance = {
    interceptors: {
      request: {
        use: (fn) => {
          requestInterceptor = fn;
        },
      },
      response: {
        use: (_ok, errFn) => {
          responseErrorInterceptor = errFn;
        },
      },
    },
    post: async (url, body, config = {}) => {
      const cfg = await requestInterceptor({ url, method: 'post', data: body, headers: { ...(config.headers || {}) } });
      sentHeaders.push({ url, auth: cfg.headers.Authorization || null });

      if (url === '/auth/upgrade' && failSyncWithConflict) {
        const conflictErr = new Error('Conflict');
        conflictErr.response = {
          status: 409,
          data: { message: 'This email is already associated with another account.' },
        };
        throw conflictErr;
      }

      if (url === '/auth/sync') {
        if (failSyncWithConflict) {
          const conflictErr = new Error('Conflict');
          conflictErr.response = {
            status: 409,
            data: { message: 'This email is already associated with another account.' },
          };
          throw conflictErr;
        }
        if (force401Once && cfg.headers.Authorization === 'Bearer eyJ.before_user_state.sig') {
          force401Once = false;
          const retryErr = {
            response: { status: 401 },
            config: { ...cfg, headers: { ...cfg.headers } },
          };
          // Simulate axios 401 retry hook calling mockAxiosInstance as callable function
          const callableErr = responseErrorInterceptor(retryErr);
          return callableErr;
        }
        return {
          data: {
            data: {
              id: 'user-db-901',
              email: 'ada@rydr.ng',
              full_name: 'Adaeze',
              is_guest: false,
              firebase_uid: 'fb-uid-901',
              onboarding_completed: true,
            },
          },
        };
      }
      if (url === '/auth/guest') {
        return {
          data: {
            data: {
              id: 'guest-db-901',
              email: null,
              full_name: 'Guest User',
              is_guest: true,
              firebase_uid: 'guest-uuid-901',
              onboarding_completed: false,
            },
          },
        };
      }
      return { data: { data: {} } };
    },
  };

  // Make retryable function return when responseErrorInterceptor invokes apiClient(originalRequest)
  const callableApiProxy = new Proxy(
    async (retryCfg) => {
      const finalCfg = await requestInterceptor({ ...retryCfg, headers: { ...(retryCfg.headers || {}) } });
      sentHeaders.push({ url: finalCfg.url + ' (retry)', auth: finalCfg.headers.Authorization || null });
      return {
        data: {
          data: {
            id: 'user-db-901',
            email: 'ada@rydr.ng',
            full_name: 'Adaeze',
            is_guest: false,
            firebase_uid: 'fb-uid-901',
            onboarding_completed: true,
          },
        },
      };
    },
    {
      get: (_target, prop) => mockAxiosInstance[prop],
    }
  );
  // Point client module's `apiClient` retry path to callableApiProxy cleanly by returning callableApiProxy from axios.create
  const fakeAxios = {
    create: () => callableApiProxy,
  };

  const clientCache = new Map();
  const clientMod = loadTsModule(
    'src/api/client.ts',
    {
      axios: fakeAxios,
      '../utils/storage': { SafeStorage: SafeStorageMock },
      'expo-constants': { default: { expoConfig: { extra: {} } } },
    },
    clientCache
  );

  let firebaseCurrentUser = null;
  let signOutCount = 0;
  let tokenObserver = null;
  const mockFirebaseService = {
    isConfigured: () => true,
    getMissingConfigKeys: () => [],
    waitForInitialAuthState: async () => firebaseCurrentUser,
    onIdTokenChanged: (cb) => {
      tokenObserver = cb;
      return () => {};
    },
    getIdToken: async (forceRefresh) => {
      if (!firebaseCurrentUser) return null;
      if (forceRefresh) {
        firebaseCurrentUser.idToken = 'eyJ.forced_refresh.sig';
      }
      return firebaseCurrentUser.idToken;
    },
    signInWithEmail: async () => {
      // Simulate Firebase login succeeding while store.state.user is STILL null
      firebaseCurrentUser = {
        uid: 'fb-uid-901',
        email: 'ada@rydr.ng',
        fullName: 'Adaeze',
        idToken: 'eyJ.before_user_state.sig',
        provider: 'password',
      };
      return firebaseCurrentUser;
    },
    signUpWithEmail: async () => {
      firebaseCurrentUser = {
        uid: 'fb-uid-902',
        email: 'conflict@rydr.ng',
        fullName: 'Conflict User',
        idToken: 'eyJ.conflict_user.sig',
        provider: 'password',
      };
      return firebaseCurrentUser;
    },
    signOut: async () => {
      signOutCount += 1;
      firebaseCurrentUser = null;
    },
  };

  const authStoreMod = loadTsModule(
    'src/store/useAuthStore.ts',
    {
      '../utils/storage': { SafeStorage: SafeStorageMock },
      '../api/client': clientMod,
      '../config/appConfig': { APP_CONFIG: { ENVIRONMENT: 'production' } },
      './useSettingsStore': { isDemoFallbackAllowed: () => false },
      '../services/firebase/firebaseAuthService': { firebaseAuthService: mockFirebaseService },
    },
    clientCache
  );

  const store = authStoreMod.useAuthStore;
  await store.getState().restoreSession();

  // Check A: Guest session strips Authorization header even if request manually had one or SafeStorage held something stale
  await store.getState().createGuestSession();
  const guestReqCfg = await requestInterceptor({
    url: '/dashboard/places',
    headers: { Authorization: 'Bearer stale.should.not.leak' },
  });
  assert.equal(guestReqCfg.headers.Authorization, undefined);

  // Check B: Unauthenticated / no Firebase currentUser never produces a bearer header
  await store.getState().logout();
  const anonReqCfg = await requestInterceptor({ url: '/auth/sync', headers: {} });
  assert.equal(anonReqCfg.headers.Authorization, undefined);

  // Check C: Real login fetches token BEFORE state.user is populated + 401 triggers forceRefresh
  await store.getState().signInWithEmail('ada@rydr.ng', 'ValidPass123');
  assert.equal(sentHeaders.some((h) => h.url === '/auth/sync' && h.auth === 'Bearer eyJ.before_user_state.sig'), true);
  assert.equal(
    sentHeaders.some((h) => h.url === '/auth/sync (retry)' && h.auth === 'Bearer eyJ.forced_refresh.sig'),
    true
  );
  assert.equal(store.getState().isAuthenticated, true);
  assert.equal(store.getState().user.id, 'user-db-901');

  // Check D: If /auth/sync fails with 409 conflict, partial Firebase auth is rolled back cleanly
  await store.getState().logout();
  await store.getState().createGuestSession();
  await store.getState().beginGuestUpgrade('SignUp');
  failSyncWithConflict = true;
  await assert.rejects(
    () => store.getState().signUpWithEmail('conflict@rydr.ng', 'StrongPass123', 'Conflict User'),
    (err) => /already associated/.test(String(err?.response?.data?.message || err?.message || ''))
  );
  const { USER_TOKEN_STORAGE_KEY } = loadTsModule('src/utils/authToken.ts');
  assert.equal(store.getState().isAuthenticated, false);
  assert.equal(store.getState().token, null);
  assert.equal(store.getState().pendingGuestUser.id, 'guest-db-901');
  assert.equal(await SafeStorageMock.getItemAsync(USER_TOKEN_STORAGE_KEY), null);
  assert.ok(signOutCount >= 2);
});

test('10. Phase 1: restoreSession includes firebase_uid on background /auth/sync and restores onboarding status', async () => {
  const storageMap = new Map();
  const SafeStorageMock = {
    getItemAsync: async (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItemAsync: async (k, v) => {
      storageMap.set(k, String(v));
    },
    deleteItemAsync: async (k) => {
      storageMap.delete(k);
    },
  };

  await SafeStorageMock.setItemAsync(
    'auth_user',
    JSON.stringify({
      id: 'user-restored-1',
      email: 'restored@rydr.ng',
      full_name: 'Restored Rider',
      is_guest: false,
      firebase_uid: 'fb-uid-restored-1',
      onboarding_completed: true,
    })
  );

  const syncPayloads = [];
  const mockFirebaseService = {
    isConfigured: () => true,
    getMissingConfigKeys: () => [],
    waitForInitialAuthState: async () => ({
      uid: 'fb-uid-restored-1',
      email: 'restored@rydr.ng',
      fullName: 'Restored Rider',
      idToken: 'eyJ.restored.sig',
      provider: 'password',
    }),
    onIdTokenChanged: () => () => {},
    getIdToken: async () => 'eyJ.restored.sig',
    signOut: async () => {},
  };

  const authStoreMod = loadTsModule('src/store/useAuthStore.ts', {
    '../utils/storage': { SafeStorage: SafeStorageMock },
    '../api/client': {
      apiClient: {
        post: async (url, body) => {
          syncPayloads.push({ url, body });
          return {
            data: {
              data: {
                id: 'user-restored-1',
                email: 'restored@rydr.ng',
                full_name: 'Restored Rider',
                is_guest: false,
                firebase_uid: 'fb-uid-restored-1',
                onboarding_completed: true,
              },
            },
          };
        },
        patch: async () => ({ data: { data: {} } }),
      },
      setAuthTokenProvider: () => {},
    },
    '../config/appConfig': { APP_CONFIG: { ENVIRONMENT: 'production' } },
    './useSettingsStore': { isDemoFallbackAllowed: () => false },
    '../services/firebase/firebaseAuthService': { firebaseAuthService: mockFirebaseService },
  });

  await authStoreMod.useAuthStore.getState().restoreSession();
  // Wait a tick for non-blocking background sync call
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(authStoreMod.useAuthStore.getState().isInitializing, false);
  assert.equal(authStoreMod.useAuthStore.getState().isAuthenticated, true);
  assert.equal(syncPayloads[0].url, '/auth/sync');
  assert.equal(syncPayloads[0].body.firebase_uid, 'fb-uid-restored-1');
});

test('11. Web Firebase Auth passes browserPopupRedirectResolver (prevents auth/argument-error), initializes once, validates inputs, and separates init errors', async () => {
  const validSnapshot = {
    configured: true,
    missingRequiredKeys: [],
    missingOptionalKeys: [],
    validationErrors: [],
    config: {
      apiKey: 'AIzaTestKey1234567890123456789012345678',
      authDomain: 'rydr-2f9b9.firebaseapp.com',
      projectId: 'rydr-2f9b9',
      storageBucket: 'rydr-2f9b9.firebasestorage.app',
      messagingSenderId: '1234567890',
      appId: '1:1234567890:web:abcdef123456',
    },
    googleOAuth: {
      webClientId: '',
      iosClientId: '',
      androidClientId: '',
      redirectUri: '',
    },
  };

  let initAppCalls = 0;
  let initAuthCalls = [];
  let popupCalls = [];
  let redirectResultCalls = [];
  let emailSignInCalls = [];

  const fakeResolver = { _tag: 'browserPopupRedirectResolver' };
  const fakeAuthObj = {
    currentUser: null,
    authStateReady: async () => {},
  };

  const fakeFirebaseAppMod = {
    getApps: () => (initAppCalls > 0 ? [{ name: '[DEFAULT]' }] : []),
    getApp: () => ({ name: '[DEFAULT]' }),
    initializeApp: () => {
      initAppCalls += 1;
      return { name: '[DEFAULT]' };
    },
  };

  class FakeGoogleAuthProvider {
    constructor() {
      this.scopes = [];
    }
    addScope(scope) {
      this.scopes.push(scope);
    }
    static credential(idToken, accessToken) {
      return { idToken, accessToken };
    }
  }

  const fakeFirebaseAuthMod = {
    indexedDBLocalPersistence: { type: 'INDEXEDDB' },
    browserLocalPersistence: { type: 'LOCAL' },
    browserSessionPersistence: { type: 'SESSION' },
    browserPopupRedirectResolver: fakeResolver,
    GoogleAuthProvider: FakeGoogleAuthProvider,
    initializeAuth: (_app, deps) => {
      initAuthCalls.push(deps);
      return fakeAuthObj;
    },
    getAuth: () => fakeAuthObj,
    getRedirectResult: async (_auth, resolver) => {
      redirectResultCalls.push(resolver);
      if (!resolver) {
        const err = new Error('Firebase: Error (auth/argument-error).');
        err.code = 'auth/argument-error';
        throw err;
      }
      return null;
    },
    signInWithPopup: async (_auth, _provider, resolver) => {
      popupCalls.push(resolver);
      if (!resolver) {
        const err = new Error('Firebase: Error (auth/argument-error).');
        err.code = 'auth/argument-error';
        throw err;
      }
      return {
        user: {
          uid: 'google-web-uid-1',
          email: 'ada@gmail.com',
          displayName: 'Ada Google',
          providerData: [{ providerId: 'google.com' }],
          getIdToken: async () => 'eyJ.google_web.sig',
        },
      };
    },
    signInWithEmailAndPassword: async (_auth, email, password) => {
      emailSignInCalls.push({ email, password });
      return {
        user: {
          uid: 'email-uid-1',
          email,
          displayName: 'Ada',
          providerData: [{ providerId: 'password' }],
          getIdToken: async () => 'eyJ.email_web.sig',
        },
      };
    },
  };

  const svcMod = loadTsModule('src/services/firebase/firebaseAuthService.ts', {
    'react-native': { Platform: { OS: 'web' }, Linking: {} },
    '@firebase/app': fakeFirebaseAppMod,
    '@firebase/auth': fakeFirebaseAuthMod,
    '../../utils/storage': {
      SafeStorage: {
        getItemAsync: async () => null,
        setItemAsync: async () => {},
        deleteItemAsync: async () => {},
      },
    },
  });

  svcMod.configureFirebaseAuthServiceForTesting({
    isWeb: true,
    getEnvironmentSnapshot: () => validSnapshot,
  });

  // 1. Initializes once with browserPopupRedirectResolver + full web persistence hierarchy
  const auth1 = svcMod.ensureFirebaseAuthInitialized();
  const auth2 = svcMod.ensureFirebaseAuthInitialized();
  assert.equal(auth1, fakeAuthObj);
  assert.equal(auth2, fakeAuthObj);
  assert.equal(initAppCalls, 1);
  assert.equal(initAuthCalls.length, 1);
  assert.equal(initAuthCalls[0].popupRedirectResolver, fakeResolver);
  assert.equal(initAuthCalls[0].persistence.length, 3);
  assert.equal(svcMod.firebaseAuthService.getInitializationError(), null);

  // 2. Startup waitForInitialAuthState passes resolver to getRedirectResult (no auth/argument-error)
  const initialSession = await svcMod.firebaseAuthService.waitForInitialAuthState();
  assert.equal(initialSession, null);
  assert.equal(redirectResultCalls.length, 1);
  assert.equal(redirectResultCalls[0], fakeResolver);

  // 3. Web Google sign-in passes resolver to signInWithPopup and succeeds without auth/argument-error
  const googleRes = await svcMod.firebaseAuthService.signInWithGoogle();
  assert.equal(popupCalls.length, 1);
  assert.equal(popupCalls[0], fakeResolver);
  assert.equal(googleRes.uid, 'google-web-uid-1');
  assert.equal(svcMod.firebaseAuthService.getGoogleSignInStatus().supported, true);

  // 4. Email sign-in validates malformed/non-string arguments before calling Firebase
  await assert.rejects(
    () => svcMod.firebaseAuthService.signInWithEmail('   ', 'secret123'),
    /valid email address/i
  );
  await assert.rejects(
    () => svcMod.firebaseAuthService.signInWithEmail('ada@rydr.ng', ''),
    /enter your password/i
  );
  assert.equal(emailSignInCalls.length, 0);

  const emailRes = await svcMod.firebaseAuthService.signInWithEmail('  ada@rydr.ng  ', 'Secret123!');
  assert.equal(emailSignInCalls.length, 1);
  assert.equal(emailSignInCalls[0].email, 'ada@rydr.ng');
  assert.equal(emailRes.uid, 'email-uid-1');

  // 5. Friendly error mapper never leaks raw Firebase: Error (auth/argument-error).
  const argErr = Object.assign(new Error('Firebase: Error (auth/argument-error).'), {
    code: 'auth/argument-error',
  });
  const friendlyArg = svcMod.getFriendlyFirebaseAuthError(argErr, 'signInWithGoogle');
  assert.equal(friendlyArg.includes('auth/argument-error'), false);
  assert.match(friendlyArg, /popup\/redirect configuration/i);

  const domainErr = Object.assign(new Error('Firebase: Error (auth/unauthorized-domain).'), {
    code: 'auth/unauthorized-domain',
  });
  assert.match(svcMod.getFriendlyFirebaseAuthError(domainErr), /Authorized domains/i);

  // 6. Malformed Firebase env config fails validation cleanly before SDK initialization
  const configMod = loadTsModule('src/services/firebase/config.ts');
  const malformed = configMod.readFirebaseEnvironment({
    EXPO_PUBLIC_FIREBASE_API_KEY: 'AIzaBad Key With Space',
    EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: 'https://rydr-2f9b9.firebaseapp.com/',
    EXPO_PUBLIC_FIREBASE_PROJECT_ID: 'rydr-2f9b9',
    EXPO_PUBLIC_FIREBASE_APP_ID: 'not-a-valid-app-id',
  });
  assert.equal(malformed.configured, false);
  assert.equal(malformed.validationErrors.length, 3);

  // 7. Native Google status accurately reports missing native OAuth client IDs without fabricating them
  const nativeSvcMod = loadTsModule('src/services/firebase/firebaseAuthService.ts', {
    'react-native': { Platform: { OS: 'ios' }, Linking: {} },
    '@firebase/app': fakeFirebaseAppMod,
    '@firebase/auth': {
      ...fakeFirebaseAuthMod,
      getReactNativePersistence: (storage) => ({ storage }),
    },
    '../../utils/storage': {
      SafeStorage: {
        getItemAsync: async () => null,
        setItemAsync: async () => {},
        deleteItemAsync: async () => {},
      },
    },
  });
  nativeSvcMod.configureFirebaseAuthServiceForTesting({
    isWeb: false,
    getEnvironmentSnapshot: () => validSnapshot,
  });
  const nativeGoogleStatus = nativeSvcMod.firebaseAuthService.getGoogleSignInStatus();
  assert.equal(nativeGoogleStatus.platform, 'native');
  assert.equal(nativeGoogleStatus.supported, false);
  assert.deepEqual([...nativeGoogleStatus.missingNativeKeys], ['EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID']);
});


