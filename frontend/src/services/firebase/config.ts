export const RYDR_FIREBASE_PROJECT_ID = 'rydr-2f9b9';

export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  measurementId?: string;
}

export interface GoogleOAuthConfig {
  webClientId: string;
  iosClientId: string;
  androidClientId: string;
  redirectUri: string;
}

export interface FirebaseEnvironmentSnapshot {
  configured: boolean;
  missingRequiredKeys: string[];
  missingOptionalKeys: string[];
  validationErrors: string[];
  config: FirebaseWebConfig;
  googleOAuth: GoogleOAuthConfig;
}

function cleanEnvValue(raw: string | undefined): string {
  const value = (raw || '').trim();
  if (!value) return '';
  if (/^(your[_-]|replace[_-]|<[^>]+>|placeholder|changeme)/i.test(value)) {
    return '';
  }
  return value;
}

/**
 * Reads EXPO_PUBLIC_* values via direct static `process.env.EXPO_PUBLIC_*` member
 * expressions so `babel-preset-expo` inlines them reliably in Metro dev and export bundles.
 */
function readStaticExpoPublicEnv(): Record<string, string | undefined> {
  return {
    EXPO_PUBLIC_FIREBASE_API_KEY: process.env.EXPO_PUBLIC_FIREBASE_API_KEY,
    EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,
    EXPO_PUBLIC_FIREBASE_PROJECT_ID: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,
    EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET: process.env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET,
    EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID: process.env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
    EXPO_PUBLIC_FIREBASE_APP_ID: process.env.EXPO_PUBLIC_FIREBASE_APP_ID,
    EXPO_PUBLIC_FIREBASE_MEASUREMENT_ID: process.env.EXPO_PUBLIC_FIREBASE_MEASUREMENT_ID,
    EXPO_PUBLIC_FIREBASE_GOOGLE_WEB_CLIENT_ID:
      process.env.EXPO_PUBLIC_FIREBASE_GOOGLE_WEB_CLIENT_ID,
    EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID,
    EXPO_PUBLIC_FIREBASE_GOOGLE_IOS_CLIENT_ID:
      process.env.EXPO_PUBLIC_FIREBASE_GOOGLE_IOS_CLIENT_ID,
    EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID: process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID,
    EXPO_PUBLIC_FIREBASE_GOOGLE_ANDROID_CLIENT_ID:
      process.env.EXPO_PUBLIC_FIREBASE_GOOGLE_ANDROID_CLIENT_ID,
    EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID: process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID,
    EXPO_PUBLIC_GOOGLE_REDIRECT_URI: process.env.EXPO_PUBLIC_GOOGLE_REDIRECT_URI,
  };
}

export function readFirebaseEnvironment(
  overrideEnv?: Record<string, string | undefined>
): FirebaseEnvironmentSnapshot {
  const env = overrideEnv ?? readStaticExpoPublicEnv();

  const apiKey = cleanEnvValue(env.EXPO_PUBLIC_FIREBASE_API_KEY);
  const rawProjectId = cleanEnvValue(env.EXPO_PUBLIC_FIREBASE_PROJECT_ID);
  const projectId = rawProjectId || RYDR_FIREBASE_PROJECT_ID;
  const rawAuthDomain = cleanEnvValue(env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN);
  const authDomain = rawAuthDomain || (rawProjectId ? `${projectId}.firebaseapp.com` : '');
  const storageBucket = cleanEnvValue(env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET);
  const messagingSenderId = cleanEnvValue(env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID);
  const appId = cleanEnvValue(env.EXPO_PUBLIC_FIREBASE_APP_ID);
  const measurementId = cleanEnvValue(env.EXPO_PUBLIC_FIREBASE_MEASUREMENT_ID);

  const missingRequiredKeys: string[] = [];
  if (!apiKey) missingRequiredKeys.push('EXPO_PUBLIC_FIREBASE_API_KEY');
  if (!rawAuthDomain) missingRequiredKeys.push('EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN');
  if (!rawProjectId) missingRequiredKeys.push('EXPO_PUBLIC_FIREBASE_PROJECT_ID');
  if (!appId) missingRequiredKeys.push('EXPO_PUBLIC_FIREBASE_APP_ID');

  const missingOptionalKeys: string[] = [];
  if (!storageBucket) missingOptionalKeys.push('EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET');
  if (!messagingSenderId) missingOptionalKeys.push('EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID');

  const webClientId =
    cleanEnvValue(env.EXPO_PUBLIC_FIREBASE_GOOGLE_WEB_CLIENT_ID) ||
    cleanEnvValue(env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID);
  const iosClientId =
    cleanEnvValue(env.EXPO_PUBLIC_FIREBASE_GOOGLE_IOS_CLIENT_ID) ||
    cleanEnvValue(env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID);
  const androidClientId =
    cleanEnvValue(env.EXPO_PUBLIC_FIREBASE_GOOGLE_ANDROID_CLIENT_ID) ||
    cleanEnvValue(env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID);
  const redirectUri = cleanEnvValue(env.EXPO_PUBLIC_GOOGLE_REDIRECT_URI);

  const resolvedAuthDomain = authDomain || `${projectId}.firebaseapp.com`;
  const validationErrors: string[] = [];
  if (apiKey && /\s/.test(apiKey)) {
    validationErrors.push('EXPO_PUBLIC_FIREBASE_API_KEY contains whitespace.');
  }
  if (rawAuthDomain && (/^https?:\/\//i.test(rawAuthDomain) || /[\s/]/.test(rawAuthDomain))) {
    validationErrors.push(
      'EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN must be a hostname (e.g. rydr-2f9b9.firebaseapp.com), not a URL.'
    );
  }
  if (rawProjectId && !/^[a-z0-9-]+$/i.test(rawProjectId)) {
    validationErrors.push('EXPO_PUBLIC_FIREBASE_PROJECT_ID contains invalid characters.');
  }
  if (appId && !/^\d+:\d+:(web|ios|android):[0-9a-zA-Z]+$/.test(appId)) {
    validationErrors.push('EXPO_PUBLIC_FIREBASE_APP_ID does not match Firebase app ID format.');
  }

  // Initializing @firebase/app + @firebase/auth requires valid apiKey, projectId, and appId.
  const configured = Boolean(apiKey && projectId && appId && validationErrors.length === 0);

  return {
    configured,
    missingRequiredKeys,
    missingOptionalKeys,
    validationErrors,
    config: {
      apiKey,
      authDomain: resolvedAuthDomain,
      projectId,
      storageBucket,
      messagingSenderId,
      appId,
      ...(measurementId ? { measurementId } : {}),
    },
    googleOAuth: {
      webClientId,
      iosClientId,
      androidClientId,
      redirectUri,
    },
  };
}
