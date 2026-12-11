import { Linking, Platform } from 'react-native';
import type { GoogleOAuthConfig } from './config';

export const GOOGLE_OAUTH_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_OAUTH_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
export const DEFAULT_NATIVE_OAUTH_REDIRECT_URI = 'rydr://auth/google';

export interface GooglePkceTokens {
  idToken?: string;
  accessToken?: string;
}

export interface GoogleOAuthCallbackParams {
  code?: string;
  state?: string;
  idToken?: string;
  accessToken?: string;
  error?: string;
  errorDescription?: string;
}

const PKCE_CHARSET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';

function encodeBase64UrlBytes(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let output = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    output += alphabet[(triplet >> 18) & 0x3f];
    output += alphabet[(triplet >> 12) & 0x3f];
    if (i + 1 < bytes.length) {
      output += alphabet[(triplet >> 6) & 0x3f];
    }
    if (i + 2 < bytes.length) {
      output += alphabet[triplet & 0x3f];
    }
  }
  return output;
}

// Compact pure-JS SHA-256 fallback so S256 PKCE works reliably across Hermes, Expo Go, Web, and Node.
function sha256BytesPure(asciiInput: string): Uint8Array {
  const k = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const hash = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);

  const msgLen = asciiInput.length;
  const bitLenHi = Math.floor((msgLen * 8) / 0x100000000);
  const bitLenLo = (msgLen * 8) >>> 0;
  const paddedLen = Math.ceil((msgLen + 9) / 64) * 64;
  const bytes = new Uint8Array(paddedLen);
  for (let i = 0; i < msgLen; i += 1) {
    bytes[i] = asciiInput.charCodeAt(i) & 0xff;
  }
  bytes[msgLen] = 0x80;
  const view = new DataView(bytes.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  const w = new Uint32Array(64);
  const rotr = (n: number, bits: number) => (n >>> bits) | (n << (32 - bits));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + k[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    hash[0] = (hash[0] + a) >>> 0;
    hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0;
    hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0;
    hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0;
    hash[7] = (hash[7] + h) >>> 0;
  }

  const digest = new Uint8Array(32);
  const digestView = new DataView(digest.buffer);
  for (let i = 0; i < 8; i += 1) {
    digestView.setUint32(i * 4, hash[i], false);
  }
  return digest;
}

export function generateRandomPkceToken(length = 64): string {
  const randomBytes = new Uint8Array(length);
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    cryptoObj.getRandomValues(randomBytes);
  } else {
    for (let i = 0; i < length; i += 1) {
      randomBytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let result = '';
  for (let i = 0; i < length; i += 1) {
    result += PKCE_CHARSET[randomBytes[i] % PKCE_CHARSET.length];
  }
  return result;
}

export async function createPkceChallenge(verifier: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle && typeof TextEncoder !== 'undefined') {
    const encoded = new TextEncoder().encode(verifier);
    const digestBuffer = await subtle.digest('SHA-256', encoded);
    return encodeBase64UrlBytes(new Uint8Array(digestBuffer));
  }
  return encodeBase64UrlBytes(sha256BytesPure(verifier));
}

export function resolveNativeGoogleOAuthClient(
  googleOAuth: GoogleOAuthConfig,
  platformOs: string = Platform.OS
): { clientId: string; redirectUri: string } {
  const clientId =
    platformOs === 'ios'
      ? googleOAuth.iosClientId || googleOAuth.webClientId
      : googleOAuth.androidClientId || googleOAuth.webClientId;

  let redirectUri = googleOAuth.redirectUri;
  if (!redirectUri) {
    if (
      platformOs === 'ios' &&
      googleOAuth.iosClientId &&
      googleOAuth.iosClientId.endsWith('.apps.googleusercontent.com')
    ) {
      const prefix = googleOAuth.iosClientId.slice(0, -'.apps.googleusercontent.com'.length);
      redirectUri = `com.googleusercontent.apps.${prefix}:/oauthredirect`;
    } else {
      redirectUri = DEFAULT_NATIVE_OAUTH_REDIRECT_URI;
    }
  }

  return { clientId, redirectUri };
}

function encodeFormParams(params: Record<string, string>): string {
  return Object.entries(params)
    .map(([key, val]) => `${encodeURIComponent(key)}=${encodeURIComponent(val)}`)
    .join('&');
}

function decodeFormComponent(segment: string): string {
  return decodeURIComponent(segment.replace(/\+/g, ' '));
}

function parseQuerySegment(segment: string, out: Record<string, string>): void {
  if (!segment) return;
  for (const pair of segment.split('&')) {
    if (!pair) continue;
    const eqIndex = pair.indexOf('=');
    if (eqIndex === -1) {
      out[decodeFormComponent(pair)] = '';
    } else {
      const key = decodeFormComponent(pair.slice(0, eqIndex));
      const val = decodeFormComponent(pair.slice(eqIndex + 1));
      out[key] = val;
    }
  }
}

export function parseGoogleCallbackUrl(rawUrl: string): GoogleOAuthCallbackParams {
  const params: Record<string, string> = {};
  const hashIndex = rawUrl.indexOf('#');
  const queryStart = rawUrl.indexOf('?');

  if (queryStart !== -1) {
    const queryEnd = hashIndex !== -1 && hashIndex > queryStart ? hashIndex : rawUrl.length;
    parseQuerySegment(rawUrl.slice(queryStart + 1, queryEnd), params);
  }
  if (hashIndex !== -1) {
    parseQuerySegment(rawUrl.slice(hashIndex + 1), params);
  }

  return {
    code: params.code,
    state: params.state,
    idToken: params.id_token,
    accessToken: params.access_token,
    error: params.error,
    errorDescription: params.error_description,
  };
}

export function buildGooglePkceAuthUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const query = encodeFormParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    code_challenge: input.codeChallenge,
    code_challenge_method: 'S256',
    state: input.state,
    prompt: 'select_account',
  });
  return `${GOOGLE_OAUTH_AUTH_ENDPOINT}?${query}`;
}

export interface NativeGoogleSignInDeps {
  openExternalUrl?: (url: string) => Promise<void>;
  subscribeUrl?: (listener: (url: string) => void) => () => void;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  platformOs?: string;
}

export async function performNativeGooglePkceSignIn(
  googleOAuth: GoogleOAuthConfig,
  deps: NativeGoogleSignInDeps = {}
): Promise<GooglePkceTokens> {
  const { clientId, redirectUri } = resolveNativeGoogleOAuthClient(googleOAuth, deps.platformOs);
  if (!clientId) {
    throw new Error(
      'Google Sign-In is not configured for mobile builds yet. Set EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID / EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID (or EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID with EXPO_PUBLIC_GOOGLE_REDIRECT_URI).'
    );
  }

  const openExternalUrl =
    deps.openExternalUrl ??
    (async (url: string) => {
      await Linking.openURL(url);
    });
  const subscribeUrl =
    deps.subscribeUrl ??
    ((listener: (url: string) => void) => {
      const sub = Linking.addEventListener('url', (event) => {
        if (event?.url) listener(event.url);
      });
      return () => sub.remove();
    });
  const fetchFn = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 120000;

  const state = generateRandomPkceToken(32);
  const codeVerifier = generateRandomPkceToken(64);
  const codeChallenge = await createPkceChallenge(codeVerifier);

  const authUrl = buildGooglePkceAuthUrl({
    clientId,
    redirectUri,
    state,
    codeChallenge,
  });

  const redirectPrefix = redirectUri.split('?')[0].split('#')[0].toLowerCase();

  const callbackResult = await new Promise<GoogleOAuthCallbackParams>((resolve, reject) => {
    let settled = false;
    let unsubscribe = () => {};

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      unsubscribe();
      reject(new Error('Google sign-in timed out before returning to Rydr.'));
    }, timeoutMs);

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      fn();
    };

    unsubscribe = subscribeUrl((incomingUrl) => {
      if (!incomingUrl.toLowerCase().startsWith(redirectPrefix)) {
        return;
      }
      const parsed = parseGoogleCallbackUrl(incomingUrl);
      if (parsed.state && parsed.state !== state) {
        finish(() => reject(new Error('Google sign-in state mismatch. Please try again.')));
        return;
      }
      if (parsed.error) {
        const msg =
          parsed.error === 'access_denied'
            ? 'Google sign-in was cancelled.'
            : parsed.errorDescription || `Google sign-in failed (${parsed.error}).`;
        finish(() => reject(new Error(msg)));
        return;
      }
      if (!parsed.code && !parsed.idToken) {
        finish(() => reject(new Error('Google sign-in did not return an authorization code.')));
        return;
      }
      finish(() => resolve(parsed));
    });

    Promise.resolve(openExternalUrl(authUrl)).catch((err) => {
      finish(() =>
        reject(
          err instanceof Error
            ? err
            : new Error('Unable to open browser for Google sign-in.')
        )
      );
    });
  });

  if (callbackResult.idToken) {
    return { idToken: callbackResult.idToken, accessToken: callbackResult.accessToken };
  }

  const tokenResp = await fetchFn(GOOGLE_OAUTH_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: encodeFormParams({
      client_id: clientId,
      code: callbackResult.code || '',
      code_verifier: codeVerifier,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
    }),
  });

  const payload = await tokenResp.json();
  if (!tokenResp.ok || !payload?.id_token) {
    throw new Error(
      payload?.error_description || payload?.error || 'Failed to exchange Google authorization code.'
    );
  }

  return {
    idToken: payload.id_token,
    accessToken: payload.access_token,
  };
}
