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
  browserSessionPersistence?: Persistence;
  browserPopupRedirectResolver?: firebaseAuth.PopupRedirectResolver;
  signInWithPopup?: (
    auth: Auth,
    provider: firebaseAuth.AuthProvider,
    resolver?: firebaseAuth.PopupRedirectResolver
  ) => Promise<firebaseAuth.UserCredential>;
  signInWithRedirect?: (
    auth: Auth,
    provider: firebaseAuth.AuthProvider,
    resolver?: firebaseAuth.PopupRedirectResolver
  ) => Promise<never>;
  getRedirectResult?: (
    auth: Auth,
    resolver?: firebaseAuth.PopupRedirectResolver
  ) => Promise<firebaseAuth.UserCredential | null>;
}

const authExtended = firebaseAuth as unknown as FirebaseAuthExtendedExports;

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;
let lastInitError: string | null = null;

function getFirebaseErrorCode(error: unknown): string {
  return typeof error === 'object' && error !== null ? String((error as any).code || '') : '';
}

function logFirebaseAuthDiagnostic(
  operation: string,
  error: unknown,
  extra: Record<string, unknown> = {}
): void {
  const isDev = typeof __DEV__ !== 'undefined' && Boolean(__DEV__);
  if (!isDev) return;
  const code = getFirebaseErrorCode(error) || 'unknown';
  const snapshot = getEnvSnapshot();
  // Never log passwords, email addresses, tokens, or API keys.
  console.warn(`[FirebaseAuth] ${operation} failed`, {
    operation,
    code,
    platform: customDeps?.isWeb !== undefined ? (customDeps.isWeb ? 'web' : 'native') : Platform.OS,
    projectId: snapshot.config.projectId,
    configured: snapshot.configured,
    missingRequiredKeys: snapshot.missingRequiredKeys,
    validationErrors: snapshot.validationErrors,
    ...extra,
  });
}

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

export function getFriendlyFirebaseAuthError(error: unknown, operation?: string): string {
  const code = getFirebaseErrorCode(error);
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
    case 'auth/popup-blocked':
      return 'Your browser blocked the Google sign-in window. Allow popups for Rydr and try again.';
    case 'auth/unauthorized-domain':
      return 'This app domain is not authorized for Firebase sign-in. Add this host under Firebase Console -> Authentication -> Settings -> Authorized domains.';
    case 'auth/operation-not-allowed':
      return 'This sign-in method is not enabled in Firebase Console for this project.';
    case 'auth/operation-not-supported-in-this-environment':
      return 'This sign-in method is not supported in the current browser or environment.';
    case 'auth/argument-error':
      return operation === 'signInWithGoogle'
        ? 'Google sign-in could not start because Firebase Auth popup/redirect configuration was invalid. Refresh the app and try again.'
        : 'Authentication could not start due to an invalid Firebase Auth argument. Please refresh the app and try again.';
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
    lastInitError = null;
  }
}

function getEnvSnapshot(): FirebaseEnvironmentSnapshot {
  return customDeps?.getEnvironmentSnapshot ? customDeps.getEnvironmentSnapshot() : readFirebaseEnvironment();
}

export function ensureFirebaseAuthInitialized(): Auth | null {
  if (customDeps?.authOverride !== undefined) {
    lastInitError = null;
    return customDeps.authOverride;
  }
  const snapshot = getEnvSnapshot();
  if (!snapshot.configured) {
    if (snapshot.validationErrors.length > 0) {
      lastInitError = `Firebase configuration is invalid: ${snapshot.validationErrors.join(' ')}`;
    } else {
      lastInitError = null;
    }
    return null;
  }

  if (cachedAuth) {
    return cachedAuth;
  }

  const isWeb = customDeps?.isWeb ?? Platform.OS === 'web';
  try {
    cachedApp = getApps().length > 0 ? getApp() : initializeApp(snapshot.config);
  } catch (appErr) {
    lastInitError = `Firebase app initialization failed: ${getFriendlyFirebaseAuthError(appErr, 'initializeApp')}`;
    logFirebaseAuthDiagnostic('initializeApp', appErr);
    return null;
  }

  try {
    if (!isWeb && typeof authExtended.getReactNativePersistence === 'function') {
      const adapter =
        customDeps?.storageAdapter ?? createSafeFirebaseStorageAdapter(SafeStorage, { isWeb: false });
      if (
        !adapter ||
        typeof adapter.getItem !== 'function' ||
        typeof adapter.setItem !== 'function' ||
        typeof adapter.removeItem !== 'function'
      ) {
        throw new Error('React Native Firebase persistence adapter is invalid.');
      }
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
      if (authExtended.browserSessionPersistence) {
        webPersistences.push(authExtended.browserSessionPersistence);
      }
      const popupRedirectResolver = authExtended.browserPopupRedirectResolver;
      if (webPersistences.length > 0) {
        cachedAuth = firebaseAuth.initializeAuth(cachedApp, {
          persistence: webPersistences,
          ...(popupRedirectResolver ? { popupRedirectResolver } : {}),
        });
      } else {
        cachedAuth = firebaseAuth.getAuth(cachedApp);
      }
    } else {
      cachedAuth = firebaseAuth.getAuth(cachedApp);
    }
    lastInitError = null;
  } catch (initErr) {
    const code = getFirebaseErrorCode(initErr);
    if (code === 'auth/already-initialized') {
      // Handles Fast Refresh / previously initialized FirebaseAuth instance cleanly.
      cachedAuth = firebaseAuth.getAuth(cachedApp);
      lastInitError = null;
    } else {
      lastInitError = `Firebase Auth initialization failed: ${getFriendlyFirebaseAuthError(initErr, 'initializeAuth')}`;
      logFirebaseAuthDiagnostic('initializeAuth', initErr, {
        hasPopupRedirectResolver: Boolean(authExtended.browserPopupRedirectResolver),
      });
      return null;
    }
  }

  return cachedAuth;
}

function requireConfiguredAuth(): Auth {
  const auth = ensureFirebaseAuthInitialized();
  if (!auth) {
    if (lastInitError) {
      throw new Error(lastInitError);
    }
    const snapshot = getEnvSnapshot();
    const missing = snapshot.missingRequiredKeys.join(', ');
    throw new Error(
      `Firebase Authentication is not configured (${missing || 'missing EXPO_PUBLIC_FIREBASE_* values'}).`
    );
  }
  return auth;
}

export interface GoogleSignInStatus {
  platform: 'web' | 'native';
  supported: boolean;
  reason?: string;
  missingNativeKeys: string[];
}

export const firebaseAuthService = {
  isConfigured(): boolean {
    if (customDeps?.authOverride) return true;
    return getEnvSnapshot().configured;
  },

  getMissingConfigKeys(): string[] {
    return getEnvSnapshot().missingRequiredKeys;
  },

  getInitializationError(): string | null {
    return lastInitError;
  },

  getGoogleSignInStatus(): GoogleSignInStatus {
    const isWeb = customDeps?.isWeb ?? Platform.OS === 'web';
    const snapshot = getEnvSnapshot();
    if (!snapshot.configured) {
      return {
        platform: isWeb ? 'web' : 'native',
        supported: false,
        reason: lastInitError || 'Firebase Authentication is not configured.',
        missingNativeKeys: [],
      };
    }
    if (isWeb) {
      const hasWebPopup =
        typeof authExtended.signInWithPopup === 'function' &&
        Boolean(authExtended.browserPopupRedirectResolver);
      return {
        platform: 'web',
        supported: hasWebPopup,
        ...(hasWebPopup
          ? {}
          : { reason: 'Firebase web popup/redirect resolver is unavailable in this environment.' }),
        missingNativeKeys: [],
      };
    }
    const missingNativeKeys: string[] = [];
    const { iosClientId, androidClientId, webClientId } = snapshot.googleOAuth;
    if (Platform.OS === 'ios' && !iosClientId && !webClientId) {
      missingNativeKeys.push('EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID');
    } else if (Platform.OS !== 'ios' && !androidClientId && !webClientId) {
      missingNativeKeys.push('EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID');
    }
    return {
      platform: 'native',
      supported: missingNativeKeys.length === 0,
      ...(missingNativeKeys.length > 0
        ? {
            reason:
              'Native Google Sign-In requires Google OAuth client IDs in frontend/.env.',
          }
        : {}),
      missingNativeKeys,
    };
  },

  async signUpWithEmail(
    email: string,
    password: string,
    fullName: string
  ): Promise<FirebaseAuthSessionResult> {
    if (customDeps?.signUpWithEmailFn) {
      return customDeps.signUpWithEmailFn(email, password, fullName);
    }
    if (typeof email !== 'string' || !email.trim()) {
      throw new Error('Please enter a valid email address.');
    }
    if (typeof password !== 'string' || password.length < 6) {
      throw new Error('Password must be at least 6 characters.');
    }
    try {
      const auth = requireConfiguredAuth();
      const cleanedEmail = email.trim();
      const cleanedName = typeof fullName === 'string' ? fullName.trim() : '';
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
      logFirebaseAuthDiagnostic('signUpWithEmail', err);
      throw new Error(getFriendlyFirebaseAuthError(err, 'signUpWithEmail'));
    }
  },

  async signInWithEmail(email: string, password: string): Promise<FirebaseAuthSessionResult> {
    if (customDeps?.signInWithEmailFn) {
      return customDeps.signInWithEmailFn(email, password);
    }
    if (typeof email !== 'string' || !email.trim()) {
      throw new Error('Please enter a valid email address.');
    }
    if (typeof password !== 'string' || !password) {
      throw new Error('Please enter your password.');
    }
    try {
      const auth = requireConfiguredAuth();
      const credential = await firebaseAuth.signInWithEmailAndPassword(auth, email.trim(), password);
      const idToken = await credential.user.getIdToken();
      return mapFirebaseUser(credential.user, idToken, 'password');
    } catch (err) {
      logFirebaseAuthDiagnostic('signInWithEmail', err);
      throw new Error(getFriendlyFirebaseAuthError(err, 'signInWithEmail'));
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
        const resolver = authExtended.browserPopupRedirectResolver;
        if (typeof authExtended.signInWithPopup !== 'function' || !resolver) {
          throw new Error(
            'Google web sign-in popup strategy is unavailable in this environment.'
          );
        }
        try {
          const result = await authExtended.signInWithPopup(auth, provider, resolver);
          const idToken = await result.user.getIdToken();
          return mapFirebaseUser(result.user, idToken, 'google.com');
        } catch (popupErr: any) {
          if (
            popupErr?.code === 'auth/popup-blocked' &&
            typeof authExtended.signInWithRedirect === 'function'
          ) {
            return await authExtended.signInWithRedirect(auth, provider, resolver);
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
      logFirebaseAuthDiagnostic('signInWithGoogle', err, {
        hasPopupRedirectResolver: Boolean(authExtended.browserPopupRedirectResolver),
      });
      throw new Error(getFriendlyFirebaseAuthError(err, 'signInWithGoogle'));
    }
  },

  async sendPasswordReset(email: string): Promise<void> {
    if (customDeps?.sendPasswordResetFn) {
      return customDeps.sendPasswordResetFn(email);
    }
    if (typeof email !== 'string' || !email.trim()) {
      throw new Error('Please enter a valid email address.');
    }
    try {
      const auth = requireConfiguredAuth();
      await firebaseAuth.sendPasswordResetEmail(auth, email.trim());
    } catch (err) {
      logFirebaseAuthDiagnostic('sendPasswordReset', err);
      throw new Error(getFriendlyFirebaseAuthError(err, 'sendPasswordReset'));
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

    const isWeb = customDeps?.isWeb ?? Platform.OS === 'web';
    const resolver = authExtended.browserPopupRedirectResolver;
    if (
      !auth.currentUser &&
      isWeb &&
      typeof authExtended.getRedirectResult === 'function' &&
      resolver
    ) {
      try {
        await authExtended.getRedirectResult(auth, resolver);
      } catch (redirectErr) {
        logFirebaseAuthDiagnostic('getRedirectResult', redirectErr, {
          hasPopupRedirectResolver: Boolean(resolver),
        });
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
