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

const fakeApiCalls = [];
const mockApiClient = {
  get: async (url, config) => {
    fakeApiCalls.push({ method: 'GET', url, config });
    if (url === '/search/reverse') {
      return {
        data: {
          data: {
            location: {
              id: 'photon:W927786825',
              name: '12e Admiralty Way',
              type: 'Address',
              subtitle: 'Lekki Phase 1, Eti-Osa, Lagos',
              category: 'address',
              category_label: 'Address',
              precision: 'building',
              latitude: config.params.lat,
              longitude: config.params.lng,
              is_transit_stop: false,
            },
            provider_status: 'ok',
            attribution: 'Search data © OpenStreetMap contributors · Geocoding via Photon',
          },
        },
      };
    }
    return { data: { data: [] } };
  },
  post: async (url, body) => {
    fakeApiCalls.push({ method: 'POST', url, body });
    return { data: { data: { id: 'srv-1', ...body } } };
  },
  put: async (url, body) => {
    fakeApiCalls.push({ method: 'PUT', url, body });
    return { data: { data: { id: 'srv-1', ...body } } };
  },
  delete: async (url) => {
    fakeApiCalls.push({ method: 'DELETE', url });
    return { data: { data: true } };
  },
};

const locationSearch = loadTsModule('src/utils/locationSearch.ts', {
  '../api/client': { apiClient: mockApiClient },
});

const departureTime = loadTsModule('src/utils/departureTime.ts');
const plannerStoreMod = loadTsModule('src/store/usePlannerStore.ts');

test('normalizeSearchResult clearly distinguishes addresses, streets, neighbourhoods, landmarks, and stops', () => {
  const address = locationSearch.normalizeSearchResult({
    id: 'photon:W927786825',
    name: '12e Admiralty Way',
    type: 'Address',
    subtitle: 'Maroko, Eti-Osa, Lagos',
    category: 'address',
    category_label: 'Address',
    precision: 'building',
    latitude: 6.4472,
    longitude: 3.462,
    is_transit_stop: false,
  });

  assert.equal(address.category, 'address');
  assert.equal(address.is_transit_stop, false);
  assert.equal(address.bus_stop_id, null);
  assert.equal(locationSearch.isApproximatePrecision(address.precision), false);
  assert.equal(
    locationSearch.formatResultSecondaryLine(address),
    'Address · Maroko, Eti-Osa, Lagos'
  );

  const area = locationSearch.normalizeSearchResult({
    id: 'photon:N13235411954',
    name: 'Lekki Phase I',
    type: 'Neighbourhood',
    subtitle: 'Eti Osa, Lagos',
    category: 'neighbourhood',
    precision: 'neighbourhood',
    latitude: 6.4414,
    longitude: 3.4705,
    is_transit_stop: false,
  });

  assert.equal(area.category, 'neighbourhood');
  assert.equal(locationSearch.isApproximatePrecision(area.precision), true);
  assert.equal(locationSearch.formatResultSecondaryLine(area), 'Neighbourhood · Eti Osa, Lagos');

  // Legacy staging stop payload without new fields still normalizes cleanly as a transit stop
  const legacyStop = locationSearch.normalizeSearchResult({
    id: 'lag-ikeja',
    name: 'Ikeja Bus Terminal',
    type: 'Bus Terminal',
    latitude: 6.6018,
    longitude: 3.3515,
  });
  assert.equal(legacyStop.category, 'bus_terminal');
  assert.equal(legacyStop.is_transit_stop, true);
  assert.equal(legacyStop.bus_stop_id, 'lag-ikeja');
});

test('searchResultToPlannerLocation never passes external geocoder IDs as busStopId', () => {
  const mall = locationSearch.searchResultToPlannerLocation({
    id: 'photon:W568367632',
    name: 'Ikeja City Mall',
    type: 'Landmark',
    subtitle: 'Obafemi Awolowo Way, Ikeja, Lagos',
    category: 'landmark',
    precision: 'building',
    latitude: 6.6144,
    longitude: 3.3578,
    is_transit_stop: false,
    bus_stop_id: null,
  });

  assert.equal(mall.isTransitStop, false);
  assert.equal(mall.busStopId, null);
  assert.equal(mall.latitude, 6.6144);
  assert.equal(mall.longitude, 3.3578);

  const terminal = locationSearch.searchResultToPlannerLocation({
    id: 'lag-oshodi',
    name: 'Oshodi Transport Interchange',
    type: 'Bus Terminal',
    subtitle: 'Oshodi-Isolo, Lagos',
    category: 'bus_terminal',
    precision: 'bus_stop',
    latitude: 6.5568,
    longitude: 3.3488,
    is_transit_stop: true,
    bus_stop_id: 'lag-oshodi',
  });
  assert.equal(terminal.isTransitStop, true);
  assert.equal(terminal.busStopId, 'lag-oshodi');
});

test('reverseGeocodeCoordinate resolves map-pinned coordinates cleanly', async () => {
  const result = await locationSearch.reverseGeocodeCoordinate(6.4472, 3.462);
  assert.equal(result.location.name, '12e Admiralty Way');
  assert.equal(result.location.category, 'address');
  assert.equal(result.location.latitude, 6.4472);
  assert.equal(result.location.longitude, 3.462);
});

test('classifyEmptyRouteResponse distinguishes no_nearby_transit_stop from no_scheduled_service', () => {
  const outsideCoverage = departureTime.classifyEmptyRouteResponse({
    dataSource: 'live_graph',
    emptyReason: 'no_nearby_transit_stop',
    serverMessage:
      "We found Covenant University, but there isn't a supported nearby transit stop in Rydr's Lagos network yet.",
    departureIso: '2026-12-07T10:00:00+01:00',
  });

  assert.equal(outsideCoverage.failureReason, 'no_nearby_transit_stop');
  assert.match(outsideCoverage.message, /Covenant University/);
});

test('usePlannerStore supports origin/destination entry and swapping cleanly', () => {
  const store = plannerStoreMod.usePlannerStore;
  store.getState().resetPlanner();

  const homeAddr = locationSearch.searchResultToPlannerLocation({
    id: 'photon:W927786825',
    name: '12e Admiralty Way',
    type: 'Address',
    latitude: 6.4472,
    longitude: 3.462,
    category: 'address',
    is_transit_stop: false,
  });
  const mallAddr = locationSearch.searchResultToPlannerLocation({
    id: 'photon:W568367632',
    name: 'Ikeja City Mall',
    type: 'Landmark',
    latitude: 6.6144,
    longitude: 3.3578,
    category: 'landmark',
    is_transit_stop: false,
  });

  store.getState().setOriginLocation(homeAddr);
  store.getState().setDestinationLocation(mallAddr);
  assert.equal(store.getState().useCurrentLocation, false);
  assert.equal(store.getState().origin.name, '12e Admiralty Way');
  assert.equal(store.getState().destination.name, 'Ikeja City Mall');

  store.getState().swapEndpoints();
  assert.equal(store.getState().origin.name, 'Ikeja City Mall');
  assert.equal(store.getState().destination.name, '12e Admiralty Way');
});

test('useDashboardStore never fabricates guest saved places or recent destinations and supports full CRUD', async () => {
  const memStore = new Map();
  const dashboardMod = loadTsModule('src/store/useDashboardStore.ts', {
    '../utils/storage': {
      SafeStorage: {
        getItemAsync: async (k) => memStore.get(k) ?? null,
        setItemAsync: async (k, v) => {
          memStore.set(k, v);
        },
      },
    },
    '../api/client': { apiClient: mockApiClient },
    './useAuthStore': {
      useAuthStore: {
        getState: () => ({ user: { id: 'guest-1', is_guest: true }, token: null }),
      },
    },
    '../utils/analytics': { Analytics: { logEvent: () => {} } },
  });

  const store = dashboardMod.useDashboardStore;
  await store.getState().fetchDashboardData();
  // First-time guest user sees ZERO fake saved places or fake recent destinations
  assert.deepEqual(store.getState().savedLocations, []);
  assert.deepEqual(store.getState().recentDestinations, []);
  assert.equal(store.getState().isDemoData, false);

  // Add a real saved place ("Home")
  const created = await store.getState().savePlace({
    name: 'Home',
    address: '12e Admiralty Way, Lekki Phase 1',
    latitude: 6.4472,
    longitude: 3.462,
  });
  assert.equal(store.getState().savedLocations.length, 1);
  assert.equal(store.getState().savedLocations[0].name, 'Home');

  // Edit the saved place
  await store.getState().savePlace({
    id: created.id,
    name: 'Home',
    address: '14 Admiralty Way, Lekki Phase 1',
    latitude: 6.4475,
    longitude: 3.4625,
  });
  assert.equal(store.getState().savedLocations.length, 1);
  assert.equal(store.getState().savedLocations[0].address, '14 Admiralty Way, Lekki Phase 1');

  // Remove the saved place
  await store.getState().removeSavedPlace(created.id);
  assert.deepEqual(store.getState().savedLocations, []);
});

test('HomeDashboardScreen and RouteSelectionScreen enforce honest copy and arbitrary coordinate routing', () => {
  const homeSrc = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/screens/dashboard/HomeDashboardScreen.tsx'),
    'utf8'
  );
  assert.match(homeSrc, /Where are you going\?/);
  assert.match(homeSrc, /Plan my journey/);
  assert.match(homeSrc, /Saved places/);
  assert.match(homeSrc, /Recent destinations/);
  assert.match(homeSrc, /Stops near you/);
  assert.doesNotMatch(homeSrc, /Multi-Modal Lagos Coverage/);

  const routeSelSrc = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/screens/routing/RouteSelectionScreen.tsx'),
    'utf8'
  );
  // Regression guard: arbitrary address destinations (destinationId=null) must NOT silently default to lag-vi
  assert.doesNotMatch(routeSelSrc, /route\?\.params\?\.destinationId \?\? 'lag-vi'/);
  assert.match(routeSelSrc, /no_nearby_transit_stop/);
});

test('Door-to-door precision distinguishes entrance, building, street, neighbourhood, and never presents uncertain locations as exact', async () => {
  const entrance = locationSearch.normalizeSearchResult({
    id: 'photon:N7701',
    name: 'UNILAG Main Gate',
    type: 'Entrance / Gate',
    category: 'entrance',
    precision: 'entrance',
    is_exact: true,
    latitude: 6.5162,
    longitude: 3.3886,
  });
  assert.equal(entrance.precision, 'entrance');
  assert.equal(locationSearch.isExactLocation(entrance), true);
  assert.equal(locationSearch.needsPinConfirmation(entrance), false);
  assert.equal(locationSearch.getPrecisionLabel(entrance.precision, entrance.is_exact), 'Mapped entrance / gate');
  assert.equal(locationSearch.getCategoryBadgeMeta(entrance.category).code, 'GATE');

  // Passenger-placed manual map pin MUST stay distinct from a mapped entrance and never claim is_exact=true
  const manualPin = locationSearch.normalizeSearchResult({
    id: 'pin:6.44710,3.43620',
    name: 'Bourdillon Road',
    type: 'Map pin',
    category: 'manual_pin',
    precision: 'manual_pin',
    is_exact: true, // Even if a caller mistakenly sets true, normalizer enforces false
    latitude: 6.4471,
    longitude: 3.4362,
  });
  assert.equal(manualPin.category, 'manual_pin');
  assert.equal(manualPin.precision, 'manual_pin');
  assert.equal(manualPin.is_exact, false);
  assert.equal(manualPin.needs_pin_confirmation, false);
  assert.equal(locationSearch.isExactLocation(manualPin), false);
  assert.equal(locationSearch.needsPinConfirmation(manualPin), false);
  assert.equal(locationSearch.getPrecisionLabel(manualPin.precision, manualPin.is_exact), 'Manual map pin');
  assert.equal(locationSearch.getCategoryBadgeMeta(manualPin.category).code, 'PIN');

  const building = locationSearch.normalizeSearchResult({
    id: 'photon:W927786825',
    name: '12e Admiralty Way',
    category: 'address',
    precision: 'building',
    is_exact: true,
    latitude: 6.4472,
    longitude: 3.462,
  });
  assert.equal(locationSearch.isExactLocation(building), true);
  assert.equal(locationSearch.getPrecisionLabel(building.precision, building.is_exact), 'Building match');
  assert.equal(locationSearch.getCategoryBadgeMeta(building.category).code, 'BLDG');

  // Uncertain building (e.g. house-number miss or spelling correction) MUST NOT be presented as exact
  const uncertainBuilding = locationSearch.normalizeSearchResult({
    id: 'photon:W7705',
    name: 'Reddington Hospital - Ikeja GRA',
    category: 'landmark',
    precision: 'building',
    is_exact: false,
    needs_pin_confirmation: true,
    latitude: 6.5831,
    longitude: 3.3585,
  });
  assert.equal(locationSearch.isExactLocation(uncertainBuilding), false);
  assert.equal(locationSearch.needsPinConfirmation(uncertainBuilding), true);
  assert.equal(
    locationSearch.getPrecisionLabel(uncertainBuilding.precision, uncertainBuilding.is_exact),
    'Approximate building'
  );

  // Legacy unknown/"poi" precision MUST degrade to area_centroid (never silently "building" / exact)
  const legacyPoi = locationSearch.normalizeSearchResult({
    id: 'nom:99',
    name: 'Some Place',
    category: 'address',
    precision: 'poi',
    latitude: 6.52,
    longitude: 3.38,
  });
  assert.equal(legacyPoi.precision, 'area_centroid');
  assert.equal(locationSearch.isExactLocation(legacyPoi), false);
  assert.equal(locationSearch.needsPinConfirmation(legacyPoi), true);

  // Street match with spelling correction is never exact and requests pin confirmation
  const streetSpelling = locationSearch.normalizeSearchResult({
    id: 'photon:W111',
    name: 'Senator Akin Olasunkanmi St',
    category: 'street',
    precision: 'street',
    is_exact: false,
    spelling_corrected: true,
    latitude: 6.618,
    longitude: 3.381,
  });
  assert.equal(locationSearch.isExactLocation(streetSpelling), false);
  assert.equal(locationSearch.needsPinConfirmation(streetSpelling), true);
  assert.equal(locationSearch.getPrecisionLabel(streetSpelling.precision), 'Street-level match');

  // Offline reverse-geocode fallback MUST NOT claim building/exact
  const offlineLocationSearch = loadTsModule('src/utils/locationSearch.ts', {
    '../api/client': {
      apiClient: {
        get: async () => {
          throw new Error('Network Error');
        },
      },
    },
  });
  const revFallback = await offlineLocationSearch.reverseGeocodeCoordinate(6.618, 3.381);
  assert.equal(revFallback.location.precision, 'area_centroid');
  assert.equal(revFallback.location.is_exact, false);
  assert.equal(revFallback.location.needs_pin_confirmation, true);
});

test('Origin + destination search parity and map destination correction are wired end-to-end', () => {
  const homeSrc = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/screens/dashboard/HomeDashboardScreen.tsx'),
    'utf8'
  );
  assert.match(homeSrc, /resolveTypedFieldOnSubmit\('origin'\)/);
  assert.match(homeSrc, /resolveTypedFieldOnSubmit\('destination'\)/);
  assert.match(homeSrc, /handleFieldFocus\('origin'\)/);
  assert.match(homeSrc, /handleFieldFocus\('destination'\)/);
  assert.match(homeSrc, /Adjust starting pin on map/);
  assert.match(homeSrc, /Adjust destination pin on map/);

  const destSearchSrc = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/screens/search/DestinationSearchScreen.tsx'),
    'utf8'
  );
  assert.match(destSearchSrc, /onSubmitEditing=\{handleSubmitQuery\}/);

  const routeSelSrc = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/screens/routing/RouteSelectionScreen.tsx'),
    'utf8'
  );
  assert.match(routeSelSrc, /MapPinPickerModal/);
  assert.match(routeSelSrc, /Correct destination on map/);
  assert.match(routeSelSrc, /handleConfirmPinAdjustment/);
  assert.match(routeSelSrc, /Adjust Pin on Map/);
  assert.doesNotMatch(routeSelSrc, /precision:\s*'entrance'/);

  const pinModalSrc = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/components/map/MapPinPickerModal.tsx'),
    'utf8'
  );
  assert.match(pinModalSrc, /precision:\s*'manual_pin'/);
  assert.match(pinModalSrc, /precision:\s*revLoc\.is_transit_stop \? 'bus_stop' : 'manual_pin'/);
  assert.match(pinModalSrc, /category:\s*'manual_pin'/);
  assert.match(pinModalSrc, /Manual pickup pin \(map\)/);
  assert.match(pinModalSrc, /Manual drop-off pin \(map\)/);
  assert.doesNotMatch(pinModalSrc, /precision:\s*'entrance'/);
});

test('Stage 1: Online gateway/timeout errors never misreport offline, and GPS origins > 150m preserve real coordinates', () => {
  // 1. Web online (navigator.onLine === true) + ERR_NETWORK (e.g. CORS-less 502/504) must NOT claim offline
  const originalNavigator = globalThis.navigator;
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: { onLine: true },
      configurable: true,
    });
    assert.equal(
      locationSearch.isLikelyNetworkOfflineError({ code: 'ERR_NETWORK', message: 'Network Error' }),
      false
    );
    assert.equal(
      locationSearch.isLikelyNetworkOfflineError({ code: 'ECONNABORTED', message: 'timeout of 15000ms exceeded' }),
      false
    );

    Object.defineProperty(globalThis, 'navigator', {
      value: { onLine: false },
      configurable: true,
    });
    assert.equal(
      locationSearch.isLikelyNetworkOfflineError({ code: 'ERR_NETWORK', message: 'Network Error' }),
      true
    );

    // Native (no navigator.onLine): never automatically claim "offline" for unconfirmed transport errors
    Object.defineProperty(globalThis, 'navigator', {
      value: undefined,
      configurable: true,
    });
    assert.equal(
      locationSearch.isLikelyNetworkOfflineError({ code: 'ECONNABORTED', message: 'timeout of 15000ms exceeded' }),
      false
    );
    assert.equal(
      locationSearch.isLikelyNetworkOfflineError({ code: 'ERR_NETWORK', message: 'Network Error' }),
      false
    );
    assert.equal(
      locationSearch.classifyApiRequestError({ code: 'ERR_NETWORK', message: 'Network Error' }).kind,
      'service_unreachable'
    );
  } finally {
    Object.defineProperty(globalThis, 'navigator', {
      value: originalNavigator,
      configurable: true,
    });
  }

  // 2. GPS origin 600m from Yaba with legacy/coarse snapped originObject MUST keep passengerStartCoords
  const farGpsResolved = locationSearch.resolveInitialOriginForRouting({
    rawOrigin: {
      id: 'lag-yaba',
      bus_stop_id: 'lag-yaba',
      name: 'Yaba Bus Terminal',
      latitude: 6.5095,
      longitude: 3.3711,
      type: 'Bus Stop',
      snapped: true,
      distance_to_bus_stop: 600,
    },
    originSource: 'gps',
    passengerStartCoords: { latitude: 6.5149, longitude: 3.3711 },
  });
  assert.equal(farGpsResolved.stopId, null);
  assert.equal(farGpsResolved.lat, 6.5149);
  assert.equal(farGpsResolved.lng, 3.3711);
  assert.match(farGpsResolved.name, /Current location/);

  // 3. GPS origin 80m directly at Yaba stays snapped cleanly
  const nearGpsResolved = locationSearch.resolveInitialOriginForRouting({
    rawOrigin: {
      id: 'lag-yaba',
      bus_stop_id: 'lag-yaba',
      name: 'Yaba Bus Terminal',
      latitude: 6.5095,
      longitude: 3.3711,
      type: 'Bus Stop',
      snapped: true,
      distance_to_bus_stop: 80,
    },
    originSource: 'gps',
    passengerStartCoords: { latitude: 6.5102, longitude: 3.3711 },
  });
  assert.equal(nearGpsResolved.stopId, 'lag-yaba');
  assert.equal(nearGpsResolved.name, 'Yaba Bus Terminal');

  // 4. Manual bus stop selection preserves stopId and coordinates
  const manualStop = locationSearch.resolveInitialOriginForRouting({
    rawOrigin: {
      id: 'lag-oshodi',
      bus_stop_id: 'lag-oshodi',
      name: 'Oshodi Transport Interchange',
      latitude: 6.5568,
      longitude: 3.3488,
      type: 'Bus Stop',
      snapped: true,
    },
    originSource: 'manual',
    passengerStartCoords: null,
  });
  assert.equal(manualStop.stopId, 'lag-oshodi');
  assert.equal(manualStop.lat, 6.5568);
});

test('Phase A: Backend HTTP 500/502/timeout/CORS errors are never misclassified as offline across search, resolve, and dashboard', async () => {
  const originalNavigator = globalThis.navigator;
  const setNav = (val) => {
    Object.defineProperty(globalThis, 'navigator', {
      value: val,
      configurable: true,
      writable: true,
    });
  };

  try {
    setNav({ onLine: true });

    // 1. Direct classifier matrix checks
    assert.equal(
      locationSearch.classifyApiRequestError({ response: { status: 500 } }).kind,
      'server_error'
    );
    assert.equal(
      locationSearch.classifyApiRequestError({ response: { status: 502 } }).kind,
      'gateway_unavailable'
    );
    assert.equal(
      locationSearch.classifyApiRequestError({ response: { status: 429 } }).kind,
      'rate_limited'
    );
    assert.equal(
      locationSearch.classifyApiRequestError({ response: { status: 400 } }).kind,
      'client_error'
    );
    assert.equal(
      locationSearch.classifyApiRequestError({ code: 'ECONNABORTED', message: 'timeout' }).kind,
      'request_timeout'
    );
    assert.equal(
      locationSearch.classifyApiRequestError({ code: 'ERR_NETWORK', message: 'Network Error' }).kind,
      'service_unreachable'
    );

    // 2. resolveTypedAddressQuery on HTTP 500 vs online ERR_NETWORK vs genuine offline
    let nextReject = { response: { status: 500, data: { error: 'internal_server_error' } } };
    const failingLocationSearch = loadTsModule('src/utils/locationSearch.ts', {
      '../api/client': {
        apiClient: {
          get: async () => {
            throw nextReject;
          },
        },
      },
    });

    const res500 = await failingLocationSearch.resolveTypedAddressQuery('Allen Avenue, Ikeja');
    assert.equal(res500.offline, false);
    assert.equal(res500.errorKind, 'server_error');
    assert.doesNotMatch(res500.resolutionNote, /no internet connection/i);
    assert.match(res500.resolutionNote, /server error/i);

    nextReject = { code: 'ERR_NETWORK', message: 'Network Error' };
    const resCorsOnline = await failingLocationSearch.resolveTypedAddressQuery('Allen Avenue, Ikeja');
    assert.equal(resCorsOnline.offline, false);
    assert.equal(resCorsOnline.errorKind, 'service_unreachable');
    assert.doesNotMatch(resCorsOnline.resolutionNote, /no internet connection/i);

    setNav({ onLine: false });
    const resOffline = await failingLocationSearch.resolveTypedAddressQuery('Allen Avenue, Ikeja');
    assert.equal(resOffline.offline, true);
    assert.equal(resOffline.errorKind, 'device_offline');
    assert.match(resOffline.resolutionNote, /no internet connection/i);

    // 3. useDashboardStore: HTTP 500 and online ERR_NETWORK must NOT claim offline
    setNav({ onLine: true });
    const memStore = new Map();
    let dashError = { response: { status: 500 } };
    const dashMod = loadTsModule('src/store/useDashboardStore.ts', {
      '../utils/storage': {
        SafeStorage: {
          getItemAsync: async (k) => memStore.get(k) ?? null,
          setItemAsync: async (k, v) => {
            memStore.set(k, v);
          },
        },
      },
      '../api/client': {
        apiClient: {
          get: async () => {
            throw dashError;
          },
        },
      },
      './useAuthStore': {
        useAuthStore: {
          getState: () => ({ user: { id: 'u1', is_guest: false }, token: 'valid-token' }),
        },
      },
      '../utils/analytics': { Analytics: { logEvent: () => {} } },
    });

    const dashStore = dashMod.useDashboardStore;
    await dashStore.getState().fetchDashboardData();
    assert.equal(dashStore.getState().isOffline, false);
    assert.doesNotMatch(dashStore.getState().error || '', /no internet connection/i);

    dashError = { code: 'ERR_NETWORK', message: 'Network Error' };
    await dashStore.getState().fetchNearbyStops(6.6018, 3.3515);
    assert.doesNotMatch(dashStore.getState().nearbyStopsError || '', /while offline/i);

    setNav({ onLine: false });
    await dashStore.getState().fetchNearbyStops(6.6018, 3.3515);
    assert.match(dashStore.getState().nearbyStopsError || '', /offline/i);
  } finally {
    Object.defineProperty(globalThis, 'navigator', {
      value: originalNavigator,
      configurable: true,
    });
  }

  // 4. DestinationSearchScreen surfaces /search/resolve failure messages instead of dropping them silently
  const destSearchSrc = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/screens/search/DestinationSearchScreen.tsx'),
    'utf8'
  );
  assert.match(destSearchSrc, /setSubmitErrorMessage/);
  assert.match(destSearchSrc, /outcome\.resolutionNote/);
});

test('Phase B: frontend distinguishes outside_service_area vs unresolved vs approximate Lagos matches and enforces backend pin verdicts', async () => {
  // 1. resolveTypedAddressQuery distinguishes outside_service_area, unresolved, approximate, and exact
  let nextResolvePayload = null;
  let nextReversePayload = null;
  const phaseBApiClient = {
    get: async (url) => {
      if (url === '/search/resolve') {
        return { data: { data: nextResolvePayload } };
      }
      if (url === '/search/reverse') {
        return { data: { data: nextReversePayload } };
      }
      if (url === '/search') {
        return {
          data: {
            data: {
              suggestions: [],
              saved_locations: [],
              provider_status: 'ok',
              service_area_status: 'outside_service_area',
              service_area_message:
                "Rydr currently supports journeys within Lagos State only. 'Abuja' is outside Lagos State.",
              resolution_note:
                "Rydr currently supports journeys within Lagos State only. 'Abuja' is outside Lagos State.",
            },
          },
        };
      }
      return { data: { data: {} } };
    },
  };

  const phaseBLocSearch = loadTsModule('src/utils/locationSearch.ts', {
    '../api/client': { apiClient: phaseBApiClient },
  });

  // 1a. Outside service area (Wuse II, Abuja)
  nextResolvePayload = {
    resolved: null,
    alternatives: [],
    nearby_stops: [],
    provider: 'photon_osm',
    provider_status: 'ok',
    service_area_status: 'outside_service_area',
    service_area_message:
      "Rydr currently supports journeys within Lagos State only. 'Wuse II, Abuja' is outside Lagos State.",
    resolution_note:
      "Rydr currently supports journeys within Lagos State only. 'Wuse II, Abuja' is outside Lagos State.",
  };
  const outOutside = await phaseBLocSearch.resolveTypedAddressQuery('Wuse II, Abuja');
  assert.equal(outOutside.resolved, null);
  assert.equal(outOutside.serviceAreaStatus, 'outside_service_area');
  assert.match(outOutside.serviceAreaMessage || '', /Lagos State only/i);
  assert.equal(outOutside.offline, false);

  // 1b. Unresolved Lagos address (distinct from outside_service_area)
  nextResolvePayload = {
    resolved: null,
    alternatives: [],
    nearby_stops: [],
    provider: 'photon_osm',
    provider_status: 'ok',
    service_area_status: 'unresolved',
    service_area_message: null,
    resolution_note: 'No matching address or landmark was found in Lagos.',
  };
  const outUnresolved = await phaseBLocSearch.resolveTypedAddressQuery(
    '999 Zyxwvut Imaginary Crescent, Lagos'
  );
  assert.equal(outUnresolved.resolved, null);
  assert.equal(outUnresolved.serviceAreaStatus, 'unresolved');
  assert.equal(outUnresolved.serviceAreaMessage, null);
  assert.match(outUnresolved.resolutionNote || '', /No matching address/i);

  // 1c. Approximate Lagos neighbourhood preserves pin-confirmation requirement
  nextResolvePayload = {
    resolved: {
      id: 'photon:N14178015857',
      name: 'Agidingbi',
      type: 'Neighbourhood',
      subtitle: 'Ikeja, Lagos',
      category: 'neighbourhood',
      precision: 'neighbourhood',
      is_exact: false,
      needs_pin_confirmation: true,
      latitude: 6.62226,
      longitude: 3.35561,
      service_area_status: 'valid',
    },
    alternatives: [],
    nearby_stops: [],
    provider: 'photon_osm',
    provider_status: 'ok',
    service_area_status: 'valid',
  };
  const outApprox = await phaseBLocSearch.resolveTypedAddressQuery('Agidingbi, Ikeja, Lagos');
  assert.equal(outApprox.serviceAreaStatus, 'valid');
  assert.equal(outApprox.resolved?.is_exact, false);
  assert.equal(outApprox.resolved?.needs_pin_confirmation, true);
  assert.equal(outApprox.resolved?.service_area_status, 'valid');

  // 2. reverseGeocodeCoordinate surfaces backend-authoritative inServiceArea=false for outside pins
  nextReversePayload = {
    location: {
      id: 'pin:9.07650,7.47600',
      name: 'Outside Lagos State',
      type: 'Outside Service Area',
      latitude: 9.0765,
      longitude: 7.476,
      category: 'manual_pin',
      precision: 'manual_pin',
      service_area_status: 'outside_service_area',
    },
    provider: 'service_area_validator',
    provider_status: 'outside_service_area',
    in_service_area: false,
    service_area_status: 'outside_service_area',
    service_area_message:
      'This location is outside Lagos State. Rydr currently supports journeys within Lagos State only.',
  };
  const revOutside = await phaseBLocSearch.reverseGeocodeCoordinate(9.0765, 7.476);
  assert.equal(revOutside.inServiceArea, false);
  assert.equal(revOutside.location.service_area_status, 'outside_service_area');
  assert.match(revOutside.serviceAreaMessage || '', /outside Lagos State/i);

  // 3. classifyEmptyRouteResponse distinguishes outside_service_area from no_nearby_transit_stop
  const classifiedOutside = departureTime.classifyEmptyRouteResponse({
    dataSource: 'live_graph',
    emptyReason: 'outside_service_area',
    serverMessage: 'Destination (Wuse II) is outside Lagos State.',
    departureIso: '2026-12-16T10:00:00+01:00',
  });
  assert.equal(classifiedOutside.failureReason, 'outside_service_area');
  assert.match(classifiedOutside.message, /outside Lagos State/i);

  const classifiedCoverage = departureTime.classifyEmptyRouteResponse({
    dataSource: 'live_graph',
    emptyReason: 'no_nearby_transit_stop',
    serverMessage: 'No nearby stop in Epe.',
    departureIso: '2026-12-16T10:00:00+01:00',
  });
  assert.equal(classifiedCoverage.failureReason, 'no_nearby_transit_stop');

  // 4. useSearchStore stores backend serviceAreaStatus & serviceAreaMessage from /search
  const searchStoreMod = loadTsModule('src/store/useSearchStore.ts', {
    '../api/client': { apiClient: phaseBApiClient },
    '../utils/storage': {
      SafeStorage: { getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} },
    },
    './useAuthStore': { useAuthStore: { getState: () => ({ isAuthenticated: false, isGuest: true }) } },
    './useSettingsStore': { isDemoFallbackAllowed: () => false },
    '../utils/analytics': { Analytics: { logEvent: () => {} } },
    '../utils/mock-data': { MOCK_TRANSIT_ENV: { stops: [] } },
    '../utils/locationSearch': phaseBLocSearch,
  });
  searchStoreMod.clearSearchMemoryCache();
  searchStoreMod.useSearchStore.getState().setQuery('Wuse II, Abuja');
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(searchStoreMod.useSearchStore.getState().serviceAreaStatus, 'outside_service_area');
  assert.match(searchStoreMod.useSearchStore.getState().serviceAreaMessage || '', /Lagos State only/i);
  assert.deepEqual(searchStoreMod.useSearchStore.getState().suggestions, []);

  // 5. Source guards: MapPinPickerModal blocks confirmation for outside-area or still-resolving pins,
  //    DestinationSearchScreen & HomeDashboardScreen block confirming outside-area results,
  //    RouteSelectionScreen renders a dedicated Outside Lagos Service Area state,
  //    and frontend never duplicates Lagos polygon coordinates client-side.
  const pinModalSrc = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/components/map/MapPinPickerModal.tsx'),
    'utf8'
  );
  assert.match(pinModalSrc, /!res\.inServiceArea/);
  assert.match(pinModalSrc, /outsideAreaMessage \|\|\s*isResolvingPin/);
  assert.match(pinModalSrc, /disabled=\{[\s\S]*outsideAreaMessage[\s\S]*isResolvingPin/);
  assert.doesNotMatch(pinModalSrc, /lagos_state_adm1\.geojson|pointInPolygon/i);

  const destSrc = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/screens/search/DestinationSearchScreen.tsx'),
    'utf8'
  );
  assert.match(destSrc, /serviceAreaStatus === 'outside_service_area'/);
  assert.match(destSrc, /Outside Lagos service area/);
  assert.match(destSrc, /result\.service_area_status === 'outside_service_area'/);

  const homeSrc = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/screens/dashboard/HomeDashboardScreen.tsx'),
    'utf8'
  );
  assert.match(homeSrc, /serviceAreaStatus === 'outside_service_area'/);
  assert.match(homeSrc, /Outside Lagos service area/);

  const routeSelSrc = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/screens/routing/RouteSelectionScreen.tsx'),
    'utf8'
  );
  assert.match(routeSelSrc, /case 'outside_service_area':/);
  assert.match(routeSelSrc, /Outside Lagos Service Area/);
});


