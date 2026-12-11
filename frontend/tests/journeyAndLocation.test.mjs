import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_ROOT = path.resolve(__dirname, '..');
const requireFromFrontend = createRequire(path.join(FRONTEND_ROOT, 'package.json'));
const ts = requireFromFrontend('typescript');

function loadTsModule(relPath, customMocks = {}) {
  const fullPath = path.join(FRONTEND_ROOT, relPath);
  const source = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
    fileName: fullPath,
  }).outputText;

  const mod = { exports: {} };
  const dir = path.dirname(fullPath);

  const localRequire = (specifier) => {
    if (specifier in customMocks) return customMocks[specifier];
    if (specifier.startsWith('.')) {
      const candidate = path.resolve(dir, specifier);
      for (const ext of ['.ts', '.tsx', '.js']) {
        if (fs.existsSync(candidate + ext)) {
          return loadTsModule(path.relative(FRONTEND_ROOT, candidate + ext), customMocks);
        }
      }
    }
    return requireFromFrontend(specifier);
  };

  const fn = new vm.Script(
    `(function(exports, require, module, __filename, __dirname) {\n${transpiled}\n})`,
    { filename: fullPath }
  ).runInThisContext();

  fn(mod.exports, localRequire, mod, fullPath, dir);
  return mod.exports;
}

const departureTime = loadTsModule('src/utils/departureTime.ts');
const webWorkerLoader = loadTsModule('src/components/map/webWorkerLoader.ts');
const locationEvaluator = loadTsModule('src/utils/LocationQualityEvaluator.ts', {
  'expo-location': {},
  './analytics': { Analytics: { logEvent: () => {} } },
});

test('1. MapLibre web worker asset exists, matches package worker, and Blob loader fetches only once', async () => {
  const publicWorker = path.join(FRONTEND_ROOT, 'public/maplibre-gl-worker.mjs');
  const pkgWorker = path.join(FRONTEND_ROOT, 'node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs');

  assert.ok(fs.existsSync(publicWorker), 'public/maplibre-gl-worker.mjs must exist');
  const publicContent = fs.readFileSync(publicWorker, 'utf8');
  const pkgContent = fs.readFileSync(pkgWorker, 'utf8');
  assert.ok(publicContent.length > 100_000);
  assert.equal(publicContent, pkgContent, 'public worker must stay in sync with maplibre-gl package');
  assert.ok(!publicContent.trimStart().startsWith('<'), 'worker must be JS, not HTML');

  // Verify HTML SPA fallback and HTTP 404 are rejected loudly
  assert.throws(
    () => webWorkerLoader.validateWorkerScriptResponse(404, false, 'text/plain', 'Not Found'),
    /HTTP 404/
  );
  assert.throws(
    () =>
      webWorkerLoader.validateWorkerScriptResponse(
        200,
        true,
        'text/html; charset=utf-8',
        '<!DOCTYPE html><html><body>SPA</body></html>'
      ),
    /HTML instead of JavaScript/
  );

  // Verify singleton cached Blob URL loader fetches at most once across concurrent calls
  webWorkerLoader.resetMapLibreWebWorkerCache();
  let fetchCalls = 0;
  let createdBlobs = 0;
  const fakeScript = '/* maplibre worker */ ' + 'x'.repeat(200);
  const deps = {
    fetchFn: async () => {
      fetchCalls++;
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/javascript; charset=UTF-8' },
        text: async () => fakeScript,
      };
    },
    createObjectURL: () => {
      createdBlobs++;
      return `blob:http://localhost:8081/worker-${createdBlobs}`;
    },
    revokeObjectURL: () => {},
  };

  const [url1, url2, url3] = await Promise.all([
    webWorkerLoader.ensureMapLibreWebWorker('/maplibre-gl-worker.mjs', deps),
    webWorkerLoader.ensureMapLibreWebWorker('/maplibre-gl-worker.mjs', deps),
    webWorkerLoader.ensureMapLibreWebWorker('/maplibre-gl-worker.mjs', deps),
  ]);
  assert.equal(fetchCalls, 1, 'Worker must be fetched only once per session');
  assert.equal(createdBlobs, 1);
  assert.equal(url1, url2);
  assert.equal(url2, url3);

  webWorkerLoader.resetMapLibreWebWorkerCache(deps);
});

test('2. Departure time Lagos WAT formatting, labels, and all 4 empty/error classifications', () => {
  const tenAmLagos = departureTime.buildLagosDate(2026, 12, 7, 10, 0);
  assert.equal(departureTime.formatLagosIsoTimestamp(tenAmLagos), '2026-12-07T10:00:00+01:00');
  assert.equal(departureTime.isOutsidePrimaryLagosServiceHours(tenAmLagos), false);

  const lateNightLagos = departureTime.buildLagosDate(2026, 12, 7, 23, 10);
  assert.equal(departureTime.formatLagosIsoTimestamp(lateNightLagos), '2026-12-07T23:10:00+01:00');
  assert.equal(departureTime.isOutsidePrimaryLagosServiceHours(lateNightLagos), true);

  // Selected Time and Date & Time labels
  const tomorrow10Am = departureTime.buildLagosDate(2026, 12, 8, 10, 0);
  assert.equal(departureTime.formatDepartureChipLabel('now', tenAmLagos, tenAmLagos), 'Depart Now');
  assert.equal(departureTime.formatDepartureChipLabel('time', tenAmLagos, tenAmLagos), '10:00 AM');
  assert.equal(
    departureTime.formatDepartureChipLabel('datetime', tomorrow10Am, tenAmLagos),
    'Tomorrow, 10:00 AM'
  );

  // (1) Explicit backend `no_scheduled_service`
  const c1 = departureTime.classifyEmptyRouteResponse({
    dataSource: 'live_graph',
    emptyReason: 'no_scheduled_service',
    serviceWindowHint: '05:30–22:00 WAT',
    serverMessage: 'No scheduled services operating.',
    departureIso: '2026-12-07T23:10:00+01:00',
  });
  assert.equal(c1.failureReason, 'no_scheduled_service');
  assert.equal(c1.serviceWindowHint, '05:30–22:00 WAT');

  // (1b) Backward-compatible staging response (without `empty_reason`) at 11:10 PM WAT
  const c1Compat = departureTime.classifyEmptyRouteResponse({
    dataSource: 'live_graph',
    emptyReason: null,
    serverMessage: 'No public transit routes were found between these locations for the requested time.',
    departureIso: '2026-12-07T23:10:00+01:00',
  });
  assert.equal(c1Compat.failureReason, 'no_scheduled_service');

  // (2) No connecting transit route at daytime 10:00 AM
  const c2 = departureTime.classifyEmptyRouteResponse({
    dataSource: 'live_graph',
    emptyReason: 'no_connecting_route',
    serverMessage: 'No connecting public transit route exists.',
    departureIso: '2026-12-07T10:00:00+01:00',
  });
  assert.equal(c2.failureReason, 'no_connecting_route');

  // (3) Backend HTTP 500 error
  const c3 = departureTime.classifyRoutingRequestError({
    response: { status: 500, data: { message: 'Graph snapshot corrupt' } },
  });
  assert.equal(c3.failureReason, 'backend_error');
  assert.equal(c3.httpStatus, 500);
  assert.equal(c3.message, 'Graph snapshot corrupt');

  // (4) Network connectivity failure (no response)
  const c4 = departureTime.classifyRoutingRequestError({ message: 'Network Error' });
  assert.equal(c4.failureReason, 'network_error');

  // (5) Aborted/canceled request must NOT trigger an error state
  const c5 = departureTime.classifyRoutingRequestError({ code: 'ERR_CANCELED', name: 'CanceledError' });
  assert.equal(c5.failureReason, 'canceled');
});

test('3. RoutingRepository forwards AbortSignal and classifies canceled, network, backend, and schedule states', async () => {
  const capturedCalls = [];
  let nextBehavior = async () => ({
    data: {
      success: false,
      message: 'No scheduled transit operating at 23:10',
      data: {
        journeys: [],
        data_source: 'live_graph',
        empty_reason: 'no_scheduled_service',
        service_window_hint: '05:30–22:00 WAT',
      },
    },
  });

  const repoMod = loadTsModule('src/repositories/RoutingRepository.ts', {
    '../api/client': {
      apiClient: {
        post: (url, body, config) => {
          capturedCalls.push({ url, body, config });
          return nextBehavior(url, body, config);
        },
      },
    },
    '../store/useSettingsStore': { isDemoFallbackAllowed: () => false },
    '../utils/mock-data': { MOCK_TRANSIT_ENV: { stops: [] } },
  });

  const repo = new repoMod.RoutingRepository();
  const ac = new AbortController();

  const resSchedule = await repo.generateRoutes(
    6.6018,
    3.3515,
    'lag-lekki1',
    undefined,
    '2026-12-07T23:10:00+01:00',
    { originStopId: 'lag-ikeja', signal: ac.signal }
  );
  assert.equal(capturedCalls.length, 1);
  assert.equal(capturedCalls[0].config.signal, ac.signal);
  assert.equal(capturedCalls[0].body.departure_time, '2026-12-07T23:10:00+01:00');
  assert.equal(resSchedule.failureReason, 'no_scheduled_service');
  assert.equal(resSchedule.serviceWindowHint, '05:30–22:00 WAT');

  // Aborted request returns failureReason === 'canceled'
  nextBehavior = async () => {
    const err = new Error('canceled');
    err.code = 'ERR_CANCELED';
    throw err;
  };
  const resCancel = await repo.generateRoutes(6.6018, 3.3515, 'lag-vi', undefined, '2026-12-07T10:00:00+01:00', {
    signal: ac.signal,
  });
  assert.equal(resCancel.failureReason, 'canceled');

  // Network failure returns failureReason === 'network_error'
  nextBehavior = async () => {
    throw new Error('Network Error');
  };
  const resNet = await repo.generateRoutes(6.6018, 3.3515, 'lag-vi');
  assert.equal(resNet.failureReason, 'network_error');
});

test('4. LocationQualityEvaluator accepts Chrome geolocation overrides (accuracy === 0) and Oshodi coordinates', () => {
  const now = Date.now();
  // Chrome DevTools Sensors override at Oshodi often emits accuracy === 0
  const oshodiOverride = {
    coords: {
      latitude: 6.5568,
      longitude: 3.3488,
      accuracy: 0,
      altitude: null,
      altitudeAccuracy: null,
      heading: null,
      speed: null,
    },
    timestamp: now,
  };
  assert.equal(
    locationEvaluator.LocationQualityEvaluator.evaluate(oshodiOverride, 1, { isWeb: true, nowMs: now }),
    'ACCEPT',
    'accuracy === 0 from Chrome DevTools geolocation override must be ACCEPTED immediately'
  );

  // Coarse Wi-Fi accuracy on Web (450m) retries then accepts on final attempt
  const coarseWeb = {
    coords: { latitude: 6.5568, longitude: 3.3488, accuracy: 450 },
    timestamp: now,
  };
  assert.equal(
    locationEvaluator.LocationQualityEvaluator.evaluate(coarseWeb, 1, { isWeb: true, nowMs: now }),
    'RETRY'
  );
  assert.equal(
    locationEvaluator.LocationQualityEvaluator.evaluate(coarseWeb, 3, { isWeb: true, nowMs: now }),
    'ACCEPT'
  );

  // Stale fix (> 60s old) retries then rejects
  const staleFix = {
    coords: { latitude: 6.5568, longitude: 3.3488, accuracy: 12 },
    timestamp: now - 120_000,
  };
  assert.equal(
    locationEvaluator.LocationQualityEvaluator.evaluate(staleFix, 1, { isWeb: true, nowMs: now }),
    'RETRY'
  );
  assert.equal(
    locationEvaluator.LocationQualityEvaluator.evaluate(staleFix, 3, { isWeb: true, nowMs: now }),
    'REJECT'
  );
});

test('5. Request deduplication keys and navigation double-mount protection', () => {
  const k1 = departureTime.buildRouteRequestKey({
    originStopId: 'lag-ikeja',
    originLat: 6.6018,
    originLng: 3.3515,
    destinationId: 'lag-vi',
    destLat: 6.4281,
    destLng: 3.4219,
    departureTimeIso: '2026-12-07T10:00:00+01:00',
    filter: 'recommended',
  });
  const k2 = departureTime.buildRouteRequestKey({
    originStopId: 'lag-ikeja',
    originLat: 6.6018,
    originLng: 3.3515,
    destinationId: 'lag-vi',
    destLat: 6.4281,
    destLng: 3.4219,
    departureTimeIso: '2026-12-07T10:00:45+01:00',
    filter: 'recommended',
  });
  const k3 = departureTime.buildRouteRequestKey({
    originStopId: 'lag-ikeja',
    originLat: 6.6018,
    originLng: 3.3515,
    destinationId: 'lag-vi',
    destLat: 6.4281,
    destLng: 3.4219,
    departureTimeIso: '2026-12-07T10:00:00+01:00',
    filter: 'cheapest',
  });
  assert.equal(k1, k2, 'Same journey config within the same minute must share deduplication key');
  assert.notEqual(k1, k3, 'Changing filter must produce a distinct request key');

  // Verify LocationAcquisitionScreen guards auto-navigation to focused GPS origins only
  const locScreenSrc = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/screens/location/LocationAcquisitionScreen.tsx'),
    'utf8'
  );
  assert.ok(locScreenSrc.includes('useIsFocused'));
  assert.ok(locScreenSrc.includes("originSource === 'gps'"));

  const destSearchSrc = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/screens/search/DestinationSearchScreen.tsx'),
    'utf8'
  );
  assert.ok(destSearchSrc.includes("navigation.replace('RouteSelection'"));
});

test('6. DATA & ENVIRONMENT section completely removed from Settings while appConfig remains intact', () => {
  const settingsSrc = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/screens/settings/SettingsScreen.tsx'),
    'utf8'
  );
  assert.ok(!settingsSrc.includes('DATA & ENVIRONMENT'));
  assert.ok(!settingsSrc.includes('APP_CONFIG.ENVIRONMENT'));
  assert.ok(!settingsSrc.includes('APP_CONFIG.API_BASE_URL'));
  assert.ok(!settingsSrc.includes('API Endpoint'));
  assert.ok(!settingsSrc.includes('demoFallbackEnabled'));

  // Internal appConfig & staging/demo fallback restrictions must remain completely intact
  const appConfigSrc = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/config/appConfig.ts'),
    'utf8'
  );
  assert.ok(appConfigSrc.includes('API_BASE_URL'));
  assert.ok(appConfigSrc.includes('DEMO_FALLBACK_LOCKED_OFF'));
  assert.ok(appConfigSrc.includes('ENVIRONMENT'));
});

test('7. Web Geolocation error codes classify distinctly into DENIED, UNAVAILABLE, and TIMEOUT', () => {
  const locationStoreMod = loadTsModule('src/store/useLocationStore.ts', {
    zustand: { create: (fn) => fn },
    'react-native': { Platform: { OS: 'web' } },
    'expo-location': {},
    '../utils/storage': { SafeStorage: { setItemAsync: async () => {}, getItemAsync: async () => null } },
    '../api/client': { apiClient: { get: async () => ({ data: {} }) } },
    './useSettingsStore': { isDemoFallbackAllowed: () => false },
    '../utils/analytics': { Analytics: { logEvent: () => {} } },
    '../utils/LocationQualityEvaluator': { LocationQualityEvaluator: { evaluate: () => 'ACCEPT' } },
  });

  const denied = locationStoreMod.classifyWebGeolocationError({ code: 1 });
  const unavailable = locationStoreMod.classifyWebGeolocationError({ code: 2 });
  const timeout = locationStoreMod.classifyWebGeolocationError({ code: 3 });

  assert.equal(denied.kind, 'DENIED');
  assert.equal(unavailable.kind, 'UNAVAILABLE');
  assert.equal(timeout.kind, 'TIMEOUT');
  assert.notEqual(denied.message, unavailable.message);
  assert.notEqual(unavailable.message, timeout.message);
});
