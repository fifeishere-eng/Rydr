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

  // (2b) Explicit missing route at late night must NEVER be misclassified as no_scheduled_service
  const c2Night = departureTime.classifyEmptyRouteResponse({
    dataSource: 'live_graph',
    emptyReason: 'no_connecting_route',
    serverMessage: 'No connecting public transit route currently exists between these selected locations.',
    departureIso: '2026-12-07T23:45:00+01:00',
  });
  assert.equal(c2Night.failureReason, 'no_connecting_route');

  // (2c) Unavailable graph vs unverified corridor data are distinct from missing/closed routes
  const cUnavail = departureTime.classifyEmptyRouteResponse({
    dataSource: 'unavailable',
    emptyReason: 'graph_unavailable',
    serverMessage: 'Transit routing data is temporarily unavailable.',
    departureIso: '2026-12-07T10:00:00+01:00',
  });
  assert.equal(cUnavail.failureReason, 'graph_unavailable');

  const cUnverified = departureTime.classifyEmptyRouteResponse({
    dataSource: 'live_graph',
    emptyReason: 'transit_data_unverified',
    serverMessage: 'Transit data for this corridor is currently unverified or under review.',
    departureIso: '2026-12-07T10:00:00+01:00',
  });
  assert.equal(cUnverified.failureReason, 'transit_data_unverified');

  // (3) Backend HTTP 500 error
  const c3 = departureTime.classifyRoutingRequestError({
    response: { status: 500, data: { message: 'Graph snapshot corrupt' } },
  });
  assert.equal(c3.failureReason, 'backend_error');
  assert.equal(c3.httpStatus, 500);
  assert.equal(c3.message, 'Graph snapshot corrupt');

  // (4) Transport failure when navigator.onLine is unavailable -> service_unreachable (not blindly offline)
  const c4 = departureTime.classifyRoutingRequestError({ message: 'Network Error' });
  assert.equal(c4.failureReason, 'service_unreachable');
  assert.equal(c4.isOffline, false);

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

  // Transport failure without confirmed offline state -> service_unreachable (not blindly offline)
  nextBehavior = async () => {
    throw new Error('Network Error');
  };
  const resNet = await repo.generateRoutes(6.6018, 3.3515, 'lag-vi');
  assert.equal(resNet.failureReason, 'service_unreachable');

  // rerouteJourney() preserves all explicit backend empty classifications & metadata consistently
  nextBehavior = async () => ({
    data: {
      success: false,
      message: 'No scheduled transit services are operating from your current location at this time.',
      data: {
        journeys: [],
        data_source: 'live_graph',
        graph_snapshot_version: 'snap_123',
        empty_reason: 'no_scheduled_service',
        service_window_hint: '05:30–22:00 WAT',
        next_service_departure_time: '2026-12-08T05:30:00+01:00',
      },
    },
  });
  const rerouteSched = await repo.rerouteJourney({
    currentLat: 6.5095,
    currentLng: 3.3711,
    destStopId: 'lag-vi',
    previousJourneyId: 'j-prev-1',
    departureTime: '2026-12-07T23:45:00+01:00',
  });
  assert.equal(rerouteSched.dataSource, 'live_graph');
  assert.equal(rerouteSched.failureReason, 'no_scheduled_service');
  assert.equal(rerouteSched.serviceWindowHint, '05:30–22:00 WAT');
  assert.equal(rerouteSched.nextServiceDepartureTime, '2026-12-08T05:30:00+01:00');
  assert.equal(rerouteSched.graphSnapshotVersion, 'snap_123');

  nextBehavior = async () => ({
    data: {
      success: false,
      message: 'No supported boarding or alighting stop is close enough to reroute.',
      data: {
        journeys: [],
        data_source: 'live_graph',
        empty_reason: 'no_nearby_transit_stop',
        coverage_detail: { missing_side: 'origin', origin_nearest_stop: 'Ojota New Garage' },
      },
    },
  });
  const rerouteCov = await repo.rerouteJourney({
    currentLat: 6.6172,
    currentLng: 3.3847,
    destStopId: 'lag-cms',
    previousJourneyId: 'j-prev-2',
    departureTime: '2026-12-07T10:00:00+01:00',
  });
  assert.equal(rerouteCov.dataSource, 'live_graph');
  assert.equal(rerouteCov.failureReason, 'no_nearby_transit_stop');
  assert.equal(rerouteCov.coverageDetail.missing_side, 'origin');

  nextBehavior = async () => ({
    data: {
      success: false,
      message: 'Transit data along this reroute corridor is currently unverified or under review.',
      data: {
        journeys: [],
        data_source: 'live_graph',
        empty_reason: 'transit_data_unverified',
      },
    },
  });
  const rerouteUnverified = await repo.rerouteJourney({
    currentLat: 6.5502,
    currentLng: 3.36,
    destStopId: 's2',
    previousJourneyId: 'j-prev-3',
    departureTime: '2026-12-07T10:00:00+01:00',
  });
  assert.equal(rerouteUnverified.dataSource, 'live_graph');
  assert.equal(rerouteUnverified.failureReason, 'transit_data_unverified');

  nextBehavior = async () => ({
    data: {
      success: false,
      message: 'Transit routing data is temporarily unavailable for rerouting.',
      data: {
        journeys: [],
        data_source: 'unavailable',
        empty_reason: 'graph_unavailable',
      },
    },
  });
  const rerouteUnavail = await repo.rerouteJourney({
    currentLat: 6.5095,
    currentLng: 3.3711,
    destStopId: 'lag-vi',
    previousJourneyId: 'j-prev-4',
    departureTime: '2026-12-07T10:00:00+01:00',
  });
  assert.equal(rerouteUnavail.dataSource, 'unavailable');
  assert.equal(rerouteUnavail.failureReason, 'graph_unavailable');

  // Reroute HTTP 500 error & AbortSignal cancellation
  nextBehavior = async () => {
    const err = new Error('Server error');
    err.response = { status: 503, data: { message: 'Upstream busy' } };
    throw err;
  };
  const reroute503 = await repo.rerouteJourney({
    currentLat: 6.5095,
    currentLng: 3.3711,
    destStopId: 'lag-vi',
    previousJourneyId: 'j-prev-5',
  });
  assert.equal(reroute503.failureReason, 'backend_error');
  assert.equal(reroute503.httpStatus, 503);

  nextBehavior = async () => {
    const err = new Error('canceled');
    err.code = 'ERR_CANCELED';
    throw err;
  };
  const rerouteCancel = await repo.rerouteJourney({
    currentLat: 6.5095,
    currentLng: 3.3711,
    destStopId: 'lag-vi',
    previousJourneyId: 'j-prev-6',
    signal: ac.signal,
  });
  assert.equal(rerouteCancel.failureReason, 'canceled');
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

test('8. P1 shuttle styling, honest verification labels, and interchange view-model mapping', () => {
  const themeMod = loadTsModule('src/constants/theme.ts');
  const mapStylesMod = loadTsModule('src/components/map/mapStyles.ts');
  const vmMod = loadTsModule('src/viewmodels/RouteCardViewModel.ts');

  // Shuttle mode styling present in theme and MapLibre mapStyles
  assert.equal(themeMod.MODE_COLORS.shuttle.label, 'Shuttle');
  assert.equal(themeMod.MODE_COLORS.shuttle.short, 'Shuttle');
  const shuttleMapStyle = mapStylesMod.getModeMapStyle('shuttle');
  assert.equal(shuttleMapStyle.label, 'Shuttle');
  assert.equal(shuttleMapStyle.isWalk, false);

  // Honest verification labels: community_submitted / estimated NEVER display Verified
  const comm = vmMod.getVerificationDisplay('community_submitted');
  assert.equal(comm.label, 'Community-Submitted');
  assert.equal(comm.isVerified, false);

  const est = vmMod.getVerificationDisplay('estimated');
  assert.equal(est.label, 'Estimated');
  assert.equal(est.isVerified, false);

  const unv = vmMod.getVerificationDisplay('unverified');
  assert.equal(unv.label, 'Unverified');
  assert.equal(unv.isVerified, false);

  const ver = vmMod.getVerificationDisplay('verified');
  assert.equal(ver.label, 'Verified');
  assert.equal(ver.isVerified, true);

  // RouteCardViewModel maps verificationStatus and deduplicated interchangeNames
  const vm = vmMod.RouteCardViewModelMapper.fromDomain({
    id: 'j-p1-1',
    summary: 'Ikeja City Mall -> Ikeja Bus Terminal',
    departure_time: '2026-12-07T10:00:00+01:00',
    arrival_time: '2026-12-07T10:25:00+01:00',
    metrics: [],
    badges: [],
    timeline: [{ mode: 'keke', duration_minutes: 10 }, { mode: 'brt', duration_minutes: 15 }],
    legs: [
      {
        mode: 'keke',
        start_name: 'Alausa / Ikeja City Mall',
        end_name: 'Ikeja Bus Terminal',
        start_lat: 6.6144,
        start_lng: 3.3578,
        end_lat: 6.6018,
        end_lng: 3.3515,
        departure_time: '2026-12-07T10:00:00+01:00',
        arrival_time: '2026-12-07T10:10:00+01:00',
        duration_minutes: 10,
        distance_meters: 1500,
        polyline: null,
        route_id: 'keke-alausa-ikeja',
        operator: 'Local Keke Napep Operators',
        wait_time_minutes: 2,
        fare_estimate: 200,
        verification_status: 'community_submitted',
      },
      {
        mode: 'brt',
        start_name: 'Ikeja Bus Terminal',
        end_name: 'Oshodi Transport Interchange',
        start_lat: 6.6018,
        start_lng: 3.3515,
        end_lat: 6.5568,
        end_lng: 3.3488,
        departure_time: '2026-12-07T10:10:00+01:00',
        arrival_time: '2026-12-07T10:25:00+01:00',
        duration_minutes: 15,
        distance_meters: 5200,
        polyline: null,
        route_id: 'danfo-berger-oshodi',
        operator: 'LAMATA',
        wait_time_minutes: 4,
        fare_estimate: 200,
        verification_status: 'estimated',
        interchange_hub: {
          stop_id: 'lag-ikeja',
          stop_name: 'Ikeja Bus Terminal',
          is_interchange: true,
          transfer_tip: 'Walk to Ikeja Underbridge bus bay',
        },
        transfer_tip: 'Walk to Ikeja Underbridge bus bay',
      },
    ],
    total_duration_minutes: 25,
    total_walking_meters: 120,
    total_fare: 400,
    number_of_transfers: 1,
    confidence_score: 0.74,
    explanation: 'Mixed verification sources',
    verification_status: 'mixed',
    provenance: {
      interchanges: [{ stop_id: 'lag-ikeja', stop_name: 'Ikeja Bus Terminal' }],
    },
    generated_at: '2026-12-07T09:59:00+01:00',
    expires_at: '2099-12-07T10:00:00+01:00',
    graph_snapshot_version: 'snap-p1',
    routing_algorithm_version: 'v2',
  });

  assert.equal(vm.verificationStatus, 'mixed');
  assert.deepEqual(vm.interchangeNames, ['Ikeja Bus Terminal']);

  // RouteCard.tsx source must never hardcode misleading 'Verified transit route' solely from geometry_source
  const routeCardSrc = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/components/routing/RouteCard.tsx'),
    'utf8'
  );
  assert.ok(!routeCardSrc.includes('Verified transit route'));
  assert.ok(routeCardSrc.includes('getVerificationDisplay'));
  assert.ok(routeCardSrc.includes('transferCueText'));
});

test('Stage 1C: classifyRoutingRequestError distinguishes genuine offline, timeouts, CORS/gateway failures, and HTTP 502/504', () => {
  const origDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const setNav = (val) => {
    Object.defineProperty(globalThis, 'navigator', {
      value: val,
      configurable: true,
      writable: true,
    });
  };

  try {
    // 1. Genuine offline (navigator.onLine === false)
    setNav({ onLine: false });
    const offline = departureTime.classifyRoutingRequestError({
      code: 'ERR_NETWORK',
      message: 'Network Error',
    });
    assert.equal(offline.failureReason, 'network_error');
    assert.equal(offline.isOffline, true);
    assert.match(offline.message, /no internet connection/i);

    // 2. Request timeout while online (ECONNABORTED) -> timeout_error, NOT offline
    setNav({ onLine: true });
    const timeoutOnline = departureTime.classifyRoutingRequestError({
      code: 'ECONNABORTED',
      message: 'timeout of 15000ms exceeded',
    });
    assert.equal(timeoutOnline.failureReason, 'timeout_error');
    assert.equal(timeoutOnline.isOffline, false);
    assert.match(timeoutOnline.message, /timed out/i);

    // 3. CORS-less 502/504 or DNS/TLS ERR_NETWORK while browser online -> service_unreachable, NOT offline
    const corsOrGatewayOnline = departureTime.classifyRoutingRequestError({
      code: 'ERR_NETWORK',
      message: 'Network Error',
    });
    assert.equal(corsOrGatewayOnline.failureReason, 'service_unreachable');
    assert.equal(corsOrGatewayOnline.isOffline, false);
    assert.doesNotMatch(corsOrGatewayOnline.message, /no internet connection/i);

    // 4. HTTP 502 / 504 with CORS -> backend_error
    for (const status of [502, 504]) {
      const gw = departureTime.classifyRoutingRequestError({
        code: 'ERR_BAD_RESPONSE',
        message: `Request failed with status code ${status}`,
        response: { status },
      });
      assert.equal(gw.failureReason, 'backend_error');
      assert.equal(gw.httpStatus, status);
      assert.equal(gw.isOffline, false);
    }

    // 5. Native timeout (navigator === undefined) -> still timeout_error, NOT network_error
    setNav(undefined);
    const nativeTimeout = departureTime.classifyRoutingRequestError({
      code: 'ETIMEDOUT',
      message: 'ETIMEDOUT',
    });
    assert.equal(nativeTimeout.failureReason, 'timeout_error');
    assert.equal(nativeTimeout.isOffline, false);
  } finally {
    if (origDescriptor) {
      Object.defineProperty(globalThis, 'navigator', origDescriptor);
    }
  }

  // Verify RouteSelectionScreen maps timeout_error and service_unreachable to dedicated headings
  const routeScreenSrc = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/screens/routing/RouteSelectionScreen.tsx'),
    'utf8'
  );
  assert.match(routeScreenSrc, /case 'timeout_error':/);
  assert.match(routeScreenSrc, /Routing Request Timed Out/);
  assert.match(routeScreenSrc, /case 'service_unreachable':/);
  assert.match(routeScreenSrc, /Routing Service Unreachable/);
});
