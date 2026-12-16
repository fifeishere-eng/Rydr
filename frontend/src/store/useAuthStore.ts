import { create } from 'zustand';
import { SafeStorage } from '../utils/storage';
import { apiClient, setAuthTokenProvider } from '../api/client';
import { APP_CONFIG } from '../config/appConfig';
import {
  USER_TOKEN_STORAGE_KEY,
  clearStaleDevToken,
  isDevAuthToken,
  shouldBlockDevTokens,
} from '../utils/authToken';
import { isDemoFallbackAllowed } from './useSettingsStore';
import { firebaseAuthService, type FirebaseAuthSessionResult } from '../services/firebase/firebaseAuthService';
import { isLocalOnlySavedPlaceId, type SyncableLocation } from '../utils/savedPlacesSync';

const PENDING_GUEST_STORAGE_KEY = 'pending_guest_upgrade';
const LOCAL_SAVED_KEY = 'local_saved_locations';

export type AuthEntryIntent = 'default' | 'upgrade_signin' | 'upgrade_signup' | 'reauth_signin';

export interface User {
  id: string;
  email: string | null;
  full_name: string | null;
  is_guest: boolean;
  firebase_uid: string;
  onboarding_completed?: boolean;
}

interface AuthState {
  user: User | null;
  pendingGuestUser: User | null;
  authEntryIntent: AuthEntryIntent;
  token: string | null;
  isAuthenticated: boolean;
  isInitializing: boolean;
  isLoading: boolean;
  sessionExpired: boolean;
  authInitError: string | null;

  // Actions
  signUpWithEmail: (email: string, password: string, fullName: string) => Promise<void>;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  sendPasswordReset: (email: string) => Promise<void>;
  beginGuestUpgrade: (targetScreen?: 'SignIn' | 'SignUp') => Promise<void>;
  cancelGuestUpgrade: () => Promise<void>;
  promptReauthenticate: () => Promise<void>;
  syncUser: (
    firebaseToken: string,
    uid?: string,
    email?: string | null,
    fullName?: string | null,
    provider?: string
  ) => Promise<void>;
  createGuestSession: () => Promise<void>;
  upgradeGuest: (
    firebaseToken: string,
    uid?: string,
    email?: string | null,
    fullName?: string | null,
    provider?: string,
    explicitGuest?: User
  ) => Promise<void>;
  logout: () => Promise<void>;
  restoreSession: () => Promise<void>;
}

type PostAuthSyncCallback = () => Promise<void>;
let postAuthSyncHook: PostAuthSyncCallback | null = null;
let unsubscribeIdTokenObserver: (() => void) | null = null;
let explicitLogoutInProgress = false;

export function registerPostAuthSyncHook(hook: PostAuthSyncCallback | null): void {
  postAuthSyncHook = hook;
}

async function readPendingGuestFromStorage(): Promise<User | null> {
  try {
    const raw = await SafeStorage.getItemAsync(PENDING_GUEST_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.is_guest ? (parsed as User) : null;
  } catch {
    return null;
  }
}

async function clearPendingGuestFromStorage(): Promise<void> {
  if (typeof SafeStorage.deleteItemAsync === 'function') {
    await SafeStorage.deleteItemAsync(PENDING_GUEST_STORAGE_KEY);
  } else {
    await SafeStorage.setItemAsync(PENDING_GUEST_STORAGE_KEY, '');
  }
}

async function preserveOnlyUnsyncedLocalPlacesOnSignOut(): Promise<void> {
  try {
    const raw = await SafeStorage.getItemAsync(LOCAL_SAVED_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    const unsynced = parsed.filter(
      (item: SyncableLocation) => Boolean(item?.syncPending) || isLocalOnlySavedPlaceId(item?.id)
    );
    await SafeStorage.setItemAsync(LOCAL_SAVED_KEY, JSON.stringify(unsynced));
  } catch {
    // Keep storage untouched if corrupt
  }
}

function wireApiClientTokenProvider(): void {
  if (typeof setAuthTokenProvider !== 'function') return;

  setAuthTokenProvider({
    isGuestSession: () => Boolean(useAuthStore.getState().user?.is_guest),
    getIdToken: async (forceRefresh = false) => {
      const state = useAuthStore.getState();
      if (state.user?.is_guest || explicitLogoutInProgress) {
        return null;
      }

      // Query Firebase's authenticated currentUser directly so initial /auth/sync and
      // /auth/upgrade calls (before state.user is populated) can retrieve & force-refresh tokens.
      if (firebaseAuthService.isConfigured()) {
        const freshToken = await firebaseAuthService.getIdToken(forceRefresh);
        if (freshToken) {
          if (state.token !== freshToken || state.sessionExpired) {
            await SafeStorage.setItemAsync(USER_TOKEN_STORAGE_KEY, freshToken);
            useAuthStore.setState({
              token: freshToken,
              ...(state.user ? { isAuthenticated: true } : {}),
              sessionExpired: false,
            });
          }
          return freshToken;
        }
      }

      if (!forceRefresh && state.user && !state.user.is_guest && state.token) {
        return state.token;
      }
      return null;
    },
    onSessionInvalidated: async () => {
      await SafeStorage.deleteItemAsync(USER_TOKEN_STORAGE_KEY);
      useAuthStore.setState({
        token: null,
        isAuthenticated: false,
        sessionExpired: true,
      });
    },
  });
}

function attachTokenObserver(): void {
  if (unsubscribeIdTokenObserver) {
    unsubscribeIdTokenObserver();
    unsubscribeIdTokenObserver = null;
  }
  if (!firebaseAuthService.isConfigured()) return;

  unsubscribeIdTokenObserver = firebaseAuthService.onIdTokenChanged(async (session) => {
    const state = useAuthStore.getState();
    if (explicitLogoutInProgress) return;

    if (session?.idToken) {
      if (state.user && !state.user.is_guest) {
        await SafeStorage.setItemAsync(USER_TOKEN_STORAGE_KEY, session.idToken);
        useAuthStore.setState({
          token: session.idToken,
          isAuthenticated: true,
          sessionExpired: false,
        });
      }
      return;
    }

    if (state.user && !state.user.is_guest) {
      await SafeStorage.deleteItemAsync(USER_TOKEN_STORAGE_KEY);
      useAuthStore.setState({
        token: null,
        isAuthenticated: false,
        sessionExpired: true,
      });
    }
  });
}

wireApiClientTokenProvider();

export const useAuthStore = create<AuthState>((set, get) => {
  const cleanupPartialAuthOnSyncFailure = async () => {
    try {
      await firebaseAuthService.signOut();
    } catch {
      // Best-effort cleanup if Firebase session was just established before sync failed
    }
    await SafeStorage.deleteItemAsync(USER_TOKEN_STORAGE_KEY);
    set({
      token: null,
      isAuthenticated: false,
    });
  };

  const completeFirebaseAuth = async (session: FirebaseAuthSessionResult) => {
    const state = get();
    const guestCandidate =
      state.pendingGuestUser ||
      (state.user?.is_guest ? state.user : await readPendingGuestFromStorage());

    try {
      if (guestCandidate && guestCandidate.is_guest) {
        await get().upgradeGuest(
          session.idToken,
          session.uid,
          session.email,
          session.fullName,
          session.provider,
          guestCandidate
        );
      } else {
        await get().syncUser(
          session.idToken,
          session.uid,
          session.email,
          session.fullName,
          session.provider
        );
      }
    } catch (error) {
      await cleanupPartialAuthOnSyncFailure();
      throw error;
    }

    attachTokenObserver();

    if (postAuthSyncHook) {
      try {
        await postAuthSyncHook();
      } catch {
        // Reconciliation failures fall back to local data without blocking login
      }
    }
  };

  return {
    user: null,
    pendingGuestUser: null,
    authEntryIntent: 'default',
    token: null,
    isAuthenticated: false,
    isInitializing: true,
    isLoading: false,
    sessionExpired: false,
    authInitError: null,

    signUpWithEmail: async (email, password, fullName) => {
      set({ isLoading: true });
      try {
        const session = await firebaseAuthService.signUpWithEmail(email, password, fullName);
        await completeFirebaseAuth(session);
      } catch (error) {
        set({ isLoading: false });
        throw error;
      }
    },

    signInWithEmail: async (email, password) => {
      set({ isLoading: true });
      try {
        const session = await firebaseAuthService.signInWithEmail(email, password);
        await completeFirebaseAuth(session);
      } catch (error) {
        set({ isLoading: false });
        throw error;
      }
    },

    signInWithGoogle: async () => {
      set({ isLoading: true });
      try {
        const session = await firebaseAuthService.signInWithGoogle();
        await completeFirebaseAuth(session);
      } catch (error) {
        set({ isLoading: false });
        throw error;
      }
    },

    sendPasswordReset: async (email) => {
      await firebaseAuthService.sendPasswordReset(email);
    },

    beginGuestUpgrade: async (targetScreen = 'SignUp') => {
      const current = get().user;
      if (current && current.is_guest) {
        await SafeStorage.setItemAsync(PENDING_GUEST_STORAGE_KEY, JSON.stringify(current));
        set({
          pendingGuestUser: current,
          user: null,
          token: null,
          isAuthenticated: false,
          authEntryIntent: targetScreen === 'SignIn' ? 'upgrade_signin' : 'upgrade_signup',
        });
      } else {
        set({
          authEntryIntent: targetScreen === 'SignIn' ? 'upgrade_signin' : 'upgrade_signup',
        });
      }
    },

    cancelGuestUpgrade: async () => {
      const guest = get().pendingGuestUser || (await readPendingGuestFromStorage());
      if (guest && guest.is_guest) {
        await SafeStorage.setItemAsync('userData', JSON.stringify(guest));
        await clearPendingGuestFromStorage();
        set({
          user: guest,
          pendingGuestUser: null,
          authEntryIntent: 'default',
          token: null,
          isAuthenticated: false,
          sessionExpired: false,
        });
      } else {
        set({ pendingGuestUser: null, authEntryIntent: 'default' });
      }
    },

    promptReauthenticate: async () => {
      await SafeStorage.deleteItemAsync(USER_TOKEN_STORAGE_KEY);
      await SafeStorage.deleteItemAsync('userData');
      set({
        user: null,
        token: null,
        isAuthenticated: false,
        sessionExpired: false,
        authEntryIntent: 'reauth_signin',
      });
    },

    syncUser: async (firebaseToken, uid, email, fullName, provider) => {
      try {
        set({ isLoading: true });
        await SafeStorage.setItemAsync(USER_TOKEN_STORAGE_KEY, firebaseToken);

        const response = await apiClient.post(
          '/auth/sync',
          {
            ...(uid ? { firebase_uid: uid } : {}),
            email: email ?? undefined,
            full_name: fullName ?? undefined,
            auth_provider: provider,
            is_guest: false,
          },
          {
            headers: { Authorization: `Bearer ${firebaseToken}` },
          }
        );

        const user = response.data.data as User;
        await SafeStorage.setItemAsync('userData', JSON.stringify(user));
        await clearPendingGuestFromStorage();

        set({
          user,
          pendingGuestUser: null,
          authEntryIntent: 'default',
          token: firebaseToken,
          isAuthenticated: true,
          isLoading: false,
          sessionExpired: false,
        });
      } catch (error) {
        set({ isLoading: false });
        throw error;
      }
    },

    createGuestSession: async () => {
      try {
        set({ isLoading: true });
        await clearStaleDevToken(SafeStorage);
        await clearPendingGuestFromStorage();

        const response = await apiClient.post('/auth/guest');
        const guestUser = response.data.data;

        await SafeStorage.deleteItemAsync(USER_TOKEN_STORAGE_KEY);
        await SafeStorage.setItemAsync('userData', JSON.stringify(guestUser));
        set({
          user: guestUser,
          pendingGuestUser: null,
          authEntryIntent: 'default',
          token: null,
          isAuthenticated: false,
          isLoading: false,
          sessionExpired: false,
        });
      } catch (error) {
        if (!isDemoFallbackAllowed()) {
          set({ isLoading: false });
          throw error;
        }
        console.warn('API failed, using Mock Guest Session (dev demo fallback)');
        const mockGuest: User = {
          id: `mock-guest-${Date.now()}`,
          email: null,
          full_name: 'Guest Commuter',
          is_guest: true,
          firebase_uid: `guest-local-${Date.now()}`,
          onboarding_completed: false,
        };
        await SafeStorage.deleteItemAsync(USER_TOKEN_STORAGE_KEY);
        await SafeStorage.setItemAsync('userData', JSON.stringify(mockGuest));
        set({
          user: mockGuest,
          pendingGuestUser: null,
          authEntryIntent: 'default',
          token: null,
          isAuthenticated: false,
          isLoading: false,
          sessionExpired: false,
        });
      }
    },

    upgradeGuest: async (
      firebaseToken,
      uid,
      email,
      fullName,
      provider,
      explicitGuest?: User
    ) => {
      try {
        const guestUser = explicitGuest || get().pendingGuestUser || get().user;
        if (!guestUser || !guestUser.is_guest) {
          throw new Error('No active guest session to upgrade.');
        }

        set({ isLoading: true });
        await SafeStorage.setItemAsync(USER_TOKEN_STORAGE_KEY, firebaseToken);

        const response = await apiClient.post(
          '/auth/upgrade',
          {
            ...(uid ? { new_firebase_uid: uid } : {}),
            old_guest_id: guestUser.id,
            email: email ?? undefined,
            full_name: fullName ?? undefined,
            auth_provider: provider,
          },
          {
            headers: { Authorization: `Bearer ${firebaseToken}` },
          }
        );

        let upgradedUser = response.data.data as User;
        const localOnboarding = await SafeStorage.getItemAsync('onboarding_completed');
        if (localOnboarding === 'true' && !upgradedUser.onboarding_completed) {
          try {
            const patchResp = await apiClient.patch(
              '/auth/me',
              { onboarding_completed: true },
              { headers: { Authorization: `Bearer ${firebaseToken}` } }
            );
            if (patchResp.data?.data) {
              upgradedUser = patchResp.data.data;
            }
          } catch {
            upgradedUser = { ...upgradedUser, onboarding_completed: true };
          }
        }

        await SafeStorage.setItemAsync('userData', JSON.stringify(upgradedUser));
        await clearPendingGuestFromStorage();

        set({
          user: upgradedUser,
          pendingGuestUser: null,
          authEntryIntent: 'default',
          token: firebaseToken,
          isAuthenticated: true,
          isLoading: false,
          sessionExpired: false,
        });
      } catch (error) {
        set({ isLoading: false });
        throw error;
      }
    },

    logout: async () => {
      explicitLogoutInProgress = true;
      try {
        const wasGuest = Boolean(get().user?.is_guest);
        if (unsubscribeIdTokenObserver) {
          unsubscribeIdTokenObserver();
          unsubscribeIdTokenObserver = null;
        }
        try {
          await firebaseAuthService.signOut();
        } catch {
          // Always clear local auth state even if Firebase sign-out fails offline
        }
        await SafeStorage.deleteItemAsync(USER_TOKEN_STORAGE_KEY);
        await SafeStorage.deleteItemAsync('userData');
        await clearPendingGuestFromStorage();
        if (!wasGuest) {
          if (typeof SafeStorage.deleteItemAsync === 'function') {
            await SafeStorage.deleteItemAsync('cached_dashboard');
          }
          await preserveOnlyUnsyncedLocalPlacesOnSignOut();
        }
        set({
          user: null,
          pendingGuestUser: null,
          authEntryIntent: 'default',
          token: null,
          isAuthenticated: false,
          isLoading: false,
          sessionExpired: false,
        });
      } finally {
        explicitLogoutInProgress = false;
      }
    },

    restoreSession: async () => {
      try {
        set({ isInitializing: true });
        await clearStaleDevToken(SafeStorage);

        let storedToken = await SafeStorage.getItemAsync(USER_TOKEN_STORAGE_KEY);
        if (shouldBlockDevTokens(APP_CONFIG.ENVIRONMENT) && isDevAuthToken(storedToken)) {
          await SafeStorage.deleteItemAsync(USER_TOKEN_STORAGE_KEY);
          storedToken = null;
        }

        const userDataStr = await SafeStorage.getItemAsync('userData');
        const cachedUser: User | null = userDataStr ? JSON.parse(userDataStr) : null;
        const pendingGuest = await readPendingGuestFromStorage();

        if (cachedUser?.is_guest) {
          await SafeStorage.deleteItemAsync(USER_TOKEN_STORAGE_KEY);
          set({
            user: cachedUser,
            pendingGuestUser: null,
            authEntryIntent: 'default',
            token: null,
            isAuthenticated: false,
            isInitializing: false,
            isLoading: false,
            sessionExpired: false,
          });
          return;
        }

        if (firebaseAuthService.isConfigured()) {
          const restoredSession = await firebaseAuthService.waitForInitialAuthState();
          const initError = firebaseAuthService.getInitializationError?.() ?? null;
          if (restoredSession?.idToken) {
            await SafeStorage.setItemAsync(USER_TOKEN_STORAGE_KEY, restoredSession.idToken);

            const resolvedUser: User =
              cachedUser && !cachedUser.is_guest && cachedUser.firebase_uid === restoredSession.uid
                ? cachedUser
                : {
                    id: restoredSession.uid,
                    email: restoredSession.email,
                    full_name: restoredSession.fullName,
                    is_guest: false,
                    firebase_uid: restoredSession.uid,
                  };

            await SafeStorage.setItemAsync('userData', JSON.stringify(resolvedUser));
            set({
              user: resolvedUser,
              pendingGuestUser: pendingGuest,
              authEntryIntent: 'default',
              token: restoredSession.idToken,
              isAuthenticated: true,
              isInitializing: false,
              isLoading: false,
              sessionExpired: false,
              authInitError: null,
            });
            attachTokenObserver();

            // Refresh profile cleanly from backend without blocking offline launch
            try {
              const syncResp = await apiClient.post(
                '/auth/sync',
                {
                  firebase_uid: restoredSession.uid,
                  email: restoredSession.email ?? undefined,
                  full_name: restoredSession.fullName ?? undefined,
                  auth_provider: restoredSession.provider,
                  is_guest: false,
                },
                { headers: { Authorization: `Bearer ${restoredSession.idToken}` } }
              );
              if (syncResp.data?.data) {
                await SafeStorage.setItemAsync('userData', JSON.stringify(syncResp.data.data));
                set({ user: syncResp.data.data });
              }
            } catch {
              // Keep restored Firebase session usable offline; dashboard store surfaces sync status
            }
            return;
          }

          // No persisted Firebase session remains
          if (cachedUser && !cachedUser.is_guest) {
            await SafeStorage.deleteItemAsync(USER_TOKEN_STORAGE_KEY);
            await SafeStorage.deleteItemAsync('userData');
          }
          set({
            user: null,
            pendingGuestUser: pendingGuest,
            authEntryIntent: 'default',
            token: null,
            isAuthenticated: false,
            isInitializing: false,
            isLoading: false,
            sessionExpired: false,
            authInitError: initError,
          });
          return;
        }

        const configInitError = firebaseAuthService.getInitializationError?.() ?? null;

        // Firebase env keys absent (e.g. unit tests or unconfigured dev shell)
        if (storedToken && cachedUser && !cachedUser.is_guest) {
          set({
            user: cachedUser,
            pendingGuestUser: pendingGuest,
            authEntryIntent: 'default',
            token: storedToken,
            isAuthenticated: true,
            isInitializing: false,
            isLoading: false,
            sessionExpired: false,
            authInitError: configInitError,
          });
        } else {
          set({
            user: null,
            pendingGuestUser: pendingGuest,
            authEntryIntent: 'default',
            token: null,
            isAuthenticated: false,
            isInitializing: false,
            isLoading: false,
            sessionExpired: false,
            authInitError: configInitError,
          });
        }
      } catch (restoreErr) {
        const message =
          restoreErr instanceof Error && restoreErr.message
            ? restoreErr.message
            : 'Unable to initialize authentication session.';
        set({ isInitializing: false, isLoading: false, authInitError: message });
      }
    },
  };
});
