import { Platform } from 'react-native';
import { getApp, getApps, initializeApp, type FirebaseApp } from '@firebase/app';
import * as firebaseAuth from '@firebase/auth';
import type { Auth, Persistence, User as FirebaseUser } from '@firebase/auth';
import { SafeStorage } from '../../utils/storage';
import { readFirebaseEnvironment, type FirebaseEnvironmentSnapshot } from './config';
import {
  createSafeFirebaseStorageAdapter,
  type FirebaseReactNativeStorageAdapter,
} from './persistence';
import { performNativeGooglePkceSignIn } from './googleOAuth';

export interface FirebaseAuthSessionResult {
  uid: string;
  email: string | null;
  fullName: string | null;
  idToken: string;
  provider: string;
}

interface FirebaseAuthExtendedExports {
  getReactNativePersistence?: (storage: FirebaseReactNativeStorageAdapter) => Persistence;
  indexedDBLocalPersistence?: Persistence;
  browserLocalPersistence?: Persistence;
  signInWithPopup?: (auth: Auth, provider: firebaseAuth.AuthProvider) => Promise<firebaseAuth.UserCredential>;
  signInWithRedirect?: (auth: Auth, provider: firebaseAuth.AuthProvider) => Promise<never>;
  getRedirectResult?: (auth: Auth) => Promise<firebaseAuth.UserCredential | null>;
}

const authExtended = firebaseAuth as unknown as FirebaseAuthExtendedExports;

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;

function mapFirebaseUser(user: FirebaseUser, idToken: string, fallbackProvider = 'password'): FirebaseAuthSessionResult {
  const primaryProvider = user.providerData?.[0]?.providerId || fallbackProvider;
  return {
    uid: user.uid,
    email: user.email ?? null,
    fullName: user.displayName ?? null,
    idToken,
    provider: primaryProvider,
  };
}

export function getFriendlyFirebaseAuthError(error: unknown): string {
  const code = typeof error === 'object' && error !== null ? String((error as any).code || '') : '';
  switch (code) {
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/user-disabled':
      return 'This account has been disabled. Contact support if this is unexpected.';
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'Incorrect email or password. Please check your credentials and try again.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Try signing in instead.';
    case 'auth/weak-password':
      return 'Password is too weak. Choose at least 6 characters with a mix of letters and numbers.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a few minutes before trying again.';
    case 'auth/network-request-failed':
      return 'Network error communicating with authentication servers. Check your connection.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Google sign-in window was closed before completing authentication.';
    case 'auth/user-token-expired':
    case 'auth/requires-recent-login':
      return 'Your session expired. Please sign in again.';
    case 'auth/invalid-api-key':
    case 'auth/app-not-authorized':
      return 'Firebase authentication keys are not valid for this app configuration.';
    default:
      if (error instanceof Error && error.message) {
        return error.message;
      }
      return 'Authentication could not be completed. Please try again.';
  }
}

export interface FirebaseAuthServiceDeps {
  getEnvironmentSnapshot?: () => FirebaseEnvironmentSnapshot;
  isWeb?: boolean;
  storageAdapter?: FirebaseReactNativeStorageAdapter;
  authOverride?: Auth | null;
  signUpWithEmailFn?: (email: string, password: string, fullName: string) => Promise<FirebaseAuthSessionResult>;
  signInWithEmailFn?: (email: string, password: string) => Promise<FirebaseAuthSessionResult>;
  signInWithGoogleFn?: () => Promise<FirebaseAuthSessionResult>;
  sendPasswordResetFn?: (email: string) => Promise<void>;
  signOutFn?: () => Promise<void>;
  getIdTokenFn?: (forceRefresh?: boolean) => Promise<string | null>;
  waitForInitialAuthStateFn?: () => Promise<FirebaseAuthSessionResult | null>;
  onIdTokenChangedFn?: (listener: (session: FirebaseAuthSessionResult | null) => void) => () => void;
}

let customDeps: FirebaseAuthServiceDeps | null = null;

export function configureFirebaseAuthServiceForTesting(deps: FirebaseAuthServiceDeps | null): void {
  customDeps = deps;
  if (!deps) {
    cachedApp = null;
    cachedAuth = null;
  }
}

function getEnvSnapshot(): FirebaseEnvironmentSnapshot {
  return customDeps?.getEnvironmentSnapshot ? customDeps.getEnvironmentSnapshot() : readFirebaseEnvironment();
}

export function ensureFirebaseAuthInitialized(): Auth | null {
  if (customDeps?.authOverride !== undefined) {
    return customDeps.authOverride;
  }
  const snapshot = getEnvSnapshot();
  if (!snapshot.configured) {
    return null;
  }

  if (cachedAuth) {
    return cachedAuth;
  }

  cachedApp = getApps().length > 0 ? getApp() : initializeApp(snapshot.config);

  const isWeb = customDeps?.isWeb ?? Platform.OS === 'web';
  const adapter =
    customDeps?.storageAdapter ?? createSafeFirebaseStorageAdapter(SafeStorage, { isWeb });

  try {
    if (!isWeb && typeof authExtended.getReactNativePersistence === 'function') {
      cachedAuth = firebaseAuth.initializeAuth(cachedApp, {
        persistence: authExtended.getReactNativePersistence(adapter),
      });
    } else if (isWeb) {
      const webPersistences: Persistence[] = [];
      if (authExtended.indexedDBLocalPersistence) {
        webPersistences.push(authExtended.indexedDBLocalPersistence);
      }
      if (authExtended.browserLocalPersistence) {
        webPersistences.push(authExtended.browserLocalPersistence);
      }
      cachedAuth =
        webPersistences.length > 0
          ? firebaseAuth.initializeAuth(cachedApp, { persistence: webPersistences })
          : firebaseAuth.getAuth(cachedApp);
    } else {
      cachedAuth = firebaseAuth.getAuth(cachedApp);
    }
  } catch {
    // Handles Fast Refresh / previously initialized FirebaseAuth instance cleanly.
    cachedAuth = firebaseAuth.getAuth(cachedApp);
  }

  return cachedAuth;
}

function requireConfiguredAuth(): Auth {
  const auth = ensureFirebaseAuthInitialized();
  if (!auth) {
    const missing = getEnvSnapshot().missingRequiredKeys.join(', ');
    throw new Error(
      `Firebase Authentication is not configured (${missing || 'missing EXPO_PUBLIC_FIREBASE_* values'}).`
    );
  }
  return auth;
}

export const firebaseAuthService = {
  isConfigured(): boolean {
    if (customDeps?.authOverride) return true;
    return getEnvSnapshot().configured;
  },

  getMissingConfigKeys(): string[] {
    return getEnvSnapshot().missingRequiredKeys;
  },

  async signUpWithEmail(
    email: string,
    password: string,
    fullName: string
  ): Promise<FirebaseAuthSessionResult> {
    if (customDeps?.signUpWithEmailFn) {
      return customDeps.signUpWithEmailFn(email, password, fullName);
    }
    try {
      const auth = requireConfiguredAuth();
      const cleanedEmail = email.trim();
      const cleanedName = fullName.trim();
      const credential = await firebaseAuth.createUserWithEmailAndPassword(
        auth,
        cleanedEmail,
        password
      );
      if (cleanedName && credential.user.displayName !== cleanedName) {
        await firebaseAuth.updateProfile(credential.user, { displayName: cleanedName });
      }
      const idToken = await credential.user.getIdToken(true);
      return mapFirebaseUser(
        {
          ...credential.user,
          displayName: cleanedName || credential.user.displayName,
        } as FirebaseUser,
        idToken,
        'password'
      );
    } catch (err) {
      throw new Error(getFriendlyFirebaseAuthError(err));
    }
  },

  async signInWithEmail(email: string, password: string): Promise<FirebaseAuthSessionResult> {
    if (customDeps?.signInWithEmailFn) {
      return customDeps.signInWithEmailFn(email, password);
    }
    try {
      const auth = requireConfiguredAuth();
      const credential = await firebaseAuth.signInWithEmailAndPassword(auth, email.trim(), password);
      const idToken = await credential.user.getIdToken();
      return mapFirebaseUser(credential.user, idToken, 'password');
    } catch (err) {
      throw new Error(getFriendlyFirebaseAuthError(err));
    }
  },

  async signInWithGoogle(): Promise<FirebaseAuthSessionResult> {
    if (customDeps?.signInWithGoogleFn) {
      return customDeps.signInWithGoogleFn();
    }
    try {
      const auth = requireConfiguredAuth();
      const isWeb = customDeps?.isWeb ?? Platform.OS === 'web';
      const provider = new firebaseAuth.GoogleAuthProvider();
      provider.addScope('email');
      provider.addScope('profile');

      if (isWeb) {
        if (typeof authExtended.signInWithPopup !== 'function') {
          throw new Error('Google web sign-in popup strategy is unavailable in this environment.');
        }
        try {
          const result = await authExtended.signInWithPopup(auth, provider);
          const idToken = await result.user.getIdToken();
          return mapFirebaseUser(result.user, idToken, 'google.com');
        } catch (popupErr: any) {
          if (
            popupErr?.code === 'auth/popup-blocked' &&
            typeof authExtended.signInWithRedirect === 'function'
          ) {
            await authExtended.signInWithRedirect(auth, provider);
          }
          throw popupErr;
        }
      }

      // Native (iOS / Android / Expo Go): never invoke browser-only signInWithPopup().
      const snapshot = getEnvSnapshot();
      const tokens = await performNativeGooglePkceSignIn(snapshot.googleOAuth);
      if (!tokens.idToken && !tokens.accessToken) {
        throw new Error('Google sign-in did not return valid OAuth credentials.');
      }
      const googleCredential = firebaseAuth.GoogleAuthProvider.credential(
        tokens.idToken ?? null,
        tokens.accessToken ?? null
      );
      const userCredential = await firebaseAuth.signInWithCredential(auth, googleCredential);
      const idToken = await userCredential.user.getIdToken();
      return mapFirebaseUser(userCredential.user, idToken, 'google.com');
    } catch (err) {
      throw new Error(getFriendlyFirebaseAuthError(err));
    }
  },

  async sendPasswordReset(email: string): Promise<void> {
    if (customDeps?.sendPasswordResetFn) {
      return customDeps.sendPasswordResetFn(email);
    }
    try {
      const auth = requireConfiguredAuth();
      await firebaseAuth.sendPasswordResetEmail(auth, email.trim());
    } catch (err) {
      throw new Error(getFriendlyFirebaseAuthError(err));
    }
  },

  async signOut(): Promise<void> {
    if (customDeps?.signOutFn) {
      return customDeps.signOutFn();
    }
    const auth = ensureFirebaseAuthInitialized();
    if (auth) {
      await firebaseAuth.signOut(auth);
    }
  },

  async getIdToken(forceRefresh = false): Promise<string | null> {
    if (customDeps?.getIdTokenFn) {
      return customDeps.getIdTokenFn(forceRefresh);
    }
    const auth = ensureFirebaseAuthInitialized();
    if (!auth) return null;
    if (typeof (auth as any).authStateReady === 'function') {
      await (auth as any).authStateReady();
    }
    const currentUser = auth.currentUser;
    if (!currentUser) return null;
    return currentUser.getIdToken(forceRefresh);
  },

  async waitForInitialAuthState(): Promise<FirebaseAuthSessionResult | null> {
    if (customDeps?.waitForInitialAuthStateFn) {
      return customDeps.waitForInitialAuthStateFn();
    }
    const auth = ensureFirebaseAuthInitialized();
    if (!auth) return null;

    if (typeof (auth as any).authStateReady === 'function') {
      await (auth as any).authStateReady();
    }

    if (!auth.currentUser && (customDeps?.isWeb ?? Platform.OS === 'web') && typeof authExtended.getRedirectResult === 'function') {
      try {
        await authExtended.getRedirectResult(auth);
      } catch {
        // Ignore stale redirect errors on cold load
      }
    }

    const currentUser = auth.currentUser;
    if (!currentUser) return null;

    const idToken = await currentUser.getIdToken(false);
    return mapFirebaseUser(currentUser, idToken);
  },

  onIdTokenChanged(listener: (session: FirebaseAuthSessionResult | null) => void): () => void {
    if (customDeps?.onIdTokenChangedFn) {
      return customDeps.onIdTokenChangedFn(listener);
    }
    const auth = ensureFirebaseAuthInitialized();
    if (!auth) {
      return () => {};
    }
    return firebaseAuth.onIdTokenChanged(auth, async (user) => {
      if (!user) {
        listener(null);
        return;
      }
      try {
        const idToken = await user.getIdToken(false);
        listener(mapFirebaseUser(user, idToken));
      } catch {
        listener(null);
      }
    });
  },
};
