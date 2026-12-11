import { MAPLIBRE_WEB_WORKER_PATH } from './mapStyles';

export interface WorkerLoaderDeps {
  fetchFn?: typeof fetch;
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
}

let cachedWorkerBlobUrlPromise: Promise<string> | null = null;
let cachedWorkerBlobUrl: string | null = null;

/**
 * Verifies that a fetched worker payload is real JavaScript rather than an SPA HTML fallback
 * or empty response, preventing MapLibre GL JS v6 workers from hanging silently.
 */
export function validateWorkerScriptResponse(
  status: number,
  ok: boolean,
  contentType: string | null,
  body: string
): void {
  if (!ok) {
    throw new Error(`MapLibre worker HTTP ${status} error while loading ${MAPLIBRE_WEB_WORKER_PATH}.`);
  }
  const normalizedType = (contentType || '').toLowerCase();
  const trimmed = (body || '').trimStart();
  if (
    normalizedType.includes('text/html') ||
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<!DOCTYPE') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<HTML')
  ) {
    throw new Error(
      `MapLibre worker URL returned HTML instead of JavaScript (Content-Type: ${contentType || 'unknown'}).`
    );
  }
  if (trimmed.length < 100) {
    throw new Error('MapLibre worker script is unexpectedly empty or truncated.');
  }
}

/**
 * Fetches `/maplibre-gl-worker.mjs` at most once per browser session and caches it as an
 * in-memory same-origin Blob URL.
 *
 * Why: Expo/Metro dev servers serve `public/` files with `Cache-Control: no-store`. Without a
 * cached Blob URL, MapLibre v6 spawns multiple parallel uncached 524 KB HTTP worker requests on
 * every screen mount, saturating HTTP/1.1 connection pools and causing pending workers / blank maps.
 */
export function ensureMapLibreWebWorker(
  workerPath: string = MAPLIBRE_WEB_WORKER_PATH,
  deps: WorkerLoaderDeps = {}
): Promise<string> {
  if (cachedWorkerBlobUrlPromise) {
    return cachedWorkerBlobUrlPromise;
  }

  const fetchFn = deps.fetchFn ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  const createObjectURL =
    deps.createObjectURL ??
    (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL.bind(URL)
      : null);

  if (!fetchFn || !createObjectURL || typeof Blob === 'undefined') {
    return Promise.resolve(workerPath);
  }

  const loaderPromise = (async () => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId =
      controller && typeof setTimeout === 'function'
        ? setTimeout(() => controller.abort(), 12000)
        : null;

    let response: Response;
    try {
      response = await fetchFn(workerPath, {
        method: 'GET',
        credentials: 'same-origin',
        ...(controller ? { signal: controller.signal } : {}),
      });
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        throw new Error(`Timed out loading MapLibre worker script (${workerPath}).`);
      }
      throw err;
    } finally {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
    }

    const contentType = response.headers?.get ? response.headers.get('content-type') : null;
    const scriptText = await response.text();
    validateWorkerScriptResponse(response.status, response.ok, contentType, scriptText);

    const blob = new Blob([scriptText], { type: 'text/javascript' });
    const blobUrl = createObjectURL(blob);
    cachedWorkerBlobUrl = blobUrl;
    return blobUrl;
  })().catch((err) => {
    cachedWorkerBlobUrlPromise = null;
    throw err;
  });

  cachedWorkerBlobUrlPromise = loaderPromise;
  return loaderPromise;
}

export function resetMapLibreWebWorkerCache(deps: WorkerLoaderDeps = {}): void {
  const revokeObjectURL =
    deps.revokeObjectURL ??
    (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function'
      ? URL.revokeObjectURL.bind(URL)
      : null);
  if (cachedWorkerBlobUrl && revokeObjectURL) {
    try {
      revokeObjectURL(cachedWorkerBlobUrl);
    } catch {
      // Ignore revoke errors
    }
  }
  cachedWorkerBlobUrl = null;
  cachedWorkerBlobUrlPromise = null;
}

export function detectWebGLSupport(): boolean {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return false;
  }
  try {
    const canvas = document.createElement('canvas');
    const gl =
      canvas.getContext('webgl2') ||
      canvas.getContext('webgl') ||
      canvas.getContext('experimental-webgl');
    return Boolean(window.WebGLRenderingContext && gl);
  } catch {
    return false;
  }
}
