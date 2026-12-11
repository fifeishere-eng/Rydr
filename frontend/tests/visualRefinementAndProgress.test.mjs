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
      jsx: ts.JsxEmit.React,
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

function createFakeZustandStore(initializer) {
  let state = {};
  const set = (partial) => {
    const patch = typeof partial === 'function' ? partial(state) : partial;
    state = { ...state, ...patch };
  };
  const get = () => state;
  state = initializer(set, get);
  const useStore = () => state;
  useStore.getState = get;
  useStore.setState = set;
  return useStore;
}

const rnMock = {
  Platform: { OS: 'web' },
  StyleSheet: { create: (s) => s, absoluteFillObject: {} },
  View: 'View',
  Text: 'Text',
  TouchableOpacity: 'TouchableOpacity',
  ScrollView: 'ScrollView',
  Pressable: 'Pressable',
  Modal: 'Modal',
  useWindowDimensions: () => ({ width: 1440, height: 900 }),
};

test('1. Desktop portrait frame enforces 9:16 proportions on desktop web and full-screen on mobile web & native', () => {
  const viewportMod = loadTsModule('src/components/layout/AppViewport.tsx', {
    react: {
      default: {},
      createContext: () => ({ Provider: 'Provider' }),
      useCallback: (f) => f,
      useContext: () => ({}),
      useEffect: () => {},
      useMemo: (f) => f(),
      useState: (v) => [v, () => {}],
    },
    'react-native': rnMock,
    '../ThemeProvider': { useAppTheme: () => ({ theme: {}, isDark: false }) },
  });

  // Laptop / desktop viewport -> centred 9:16 portrait frame
  const desktop = viewportMod.computeDesktopFrameMetrics(1440, 900, 'web');
  assert.equal(desktop.isDesktopFrame, true);
  assert.ok(desktop.frameWidth >= 360 && desktop.frameWidth <= 430);
  assert.ok(desktop.frameHeight >= 720 && desktop.frameHeight <= 844);
  const aspect = desktop.frameWidth / desktop.frameHeight;
  assert.ok(aspect >= 0.48 && aspect <= 0.6, `Expected portrait 9:16-like aspect ratio, got ${aspect}`);

  // Mobile web viewport (e.g. iPhone 390x844) -> full viewport, no outer desktop frame
  const mobileWeb = viewportMod.computeDesktopFrameMetrics(390, 844, 'web');
  assert.equal(mobileWeb.isDesktopFrame, false);
  assert.equal(mobileWeb.frameWidth, 390);
  assert.equal(mobileWeb.frameHeight, 844);

  // Native iOS / Android -> always full screen
  const ios = viewportMod.computeDesktopFrameMetrics(820, 1180, 'ios');
  assert.equal(ios.isDesktopFrame, false);
  const android = viewportMod.computeDesktopFrameMetrics(820, 1180, 'android');
  assert.equal(android.isDesktopFrame, false);
});

test('2. All modals use in-frame AppModal instead of raw React Native Modal (no document.body viewport escape)', () => {
  const filesToCheck = [
    'src/components/map/MapPinPickerModal.tsx',
    'src/components/dashboard/SavedPlaceModal.tsx',
    'src/components/dashboard/ProfileMenuModal.tsx',
    'src/components/routing/DepartureTimeModal.tsx',
    'src/screens/navigation/ActiveNavigationScreen.tsx',
  ];

  for (const rel of filesToCheck) {
    const content = fs.readFileSync(path.join(FRONTEND_ROOT, rel), 'utf8');
    assert.equal(
      /<Modal[\s>]/.test(content),
      false,
      `${rel} must not use raw <Modal> (breaks desktop portrait frame on web)`
    );
    assert.equal(
      content.includes('<AppModal'),
      true,
      `${rel} should use <AppModal> for desktop frame containment`
    );
  }
});

test('3. Light mode is the default theme preference while Dark and System remain selectable', async () => {
  const storageMap = new Map();
  const settingsMod = loadTsModule('src/store/useSettingsStore.ts', {
    zustand: { create: createFakeZustandStore },
    '../utils/storage': {
      SafeStorage: {
        getItemAsync: async (k) => storageMap.get(k) ?? null,
        setItemAsync: async (k, v) => storageMap.set(k, v),
      },
    },
  });

  // Initial default must be light
  assert.equal(settingsMod.useSettingsStore.getState().themePreference, 'light');

  // Hydration with empty storage stays light
  await settingsMod.useSettingsStore.getState().hydrateSettings();
  assert.equal(settingsMod.useSettingsStore.getState().themePreference, 'light');

  // Switching to dark and system persists cleanly
  await settingsMod.useSettingsStore.getState().setThemePreference('dark');
  assert.equal(settingsMod.useSettingsStore.getState().themePreference, 'dark');
  await settingsMod.useSettingsStore.getState().setThemePreference('system');
  assert.equal(settingsMod.useSettingsStore.getState().themePreference, 'system');
});

test('4. In-app walking progress tracks turn-by-turn steps and emits approaching-turn cues', () => {
  const walkMod = loadTsModule('src/services/navigation/WalkingDirectionsService.ts', {
    'react-native': rnMock,
    '../../api/client': { apiClient: { get: async () => ({ data: { data: { available: false } } }) } },
  });

  const steps = [
    {
      instruction: 'Head west on Admiralty Way',
      distanceMeters: 280,
      durationSeconds: 210,
      lat: 6.4478,
      lng: 3.4744,
      streetName: 'Admiralty Way',
      maneuverType: 'depart',
    },
    {
      instruction: 'Turn left onto Victoria Arobieke Street',
      distanceMeters: 180,
      durationSeconds: 135,
      lat: 6.4472,
      lng: 3.4730,
      streetName: 'Victoria Arobieke Street',
      maneuverType: 'turn',
    },
    {
      instruction: 'Arrive at Lekki Phase 1 Bus Stop',
      distanceMeters: 0,
      durationSeconds: 0,
      lat: 6.4474,
      lng: 3.4723,
      streetName: null,
      maneuverType: 'arrive',
    },
  ];

  // Passenger ~35m away from the Victoria Arobieke turn -> triggers calm spoken turn cue
  const progress = walkMod.evaluateWalkingStepProgress(
    steps,
    { latitude: 6.44745, longitude: 3.4732, accuracy: 12, timestamp: Date.now() },
    0
  );
  assert.equal(progress.activeStepIndex, 0);
  assert.equal(progress.nextTurnStep?.instruction, 'Turn left onto Victoria Arobieke Street');
  assert.ok(progress.distanceToNextTurnMeters !== null && progress.distanceToNextTurnMeters <= 65);
  assert.match(progress.turnSpokenAnnouncement || '', /Turn left onto Victoria Arobieke Street/i);

  // Passenger right on top of the turn point (< 22m) -> advances active step to index 1
  const advanced = walkMod.evaluateWalkingStepProgress(
    steps,
    { latitude: 6.44721, longitude: 3.47301, accuracy: 10, timestamp: Date.now() },
    0
  );
  assert.equal(advanced.activeStepIndex, 1);
});

test('5. Lagos progression starts honestly at zero and unlocks badges only from real completed journeys', async () => {
  const storageMap = new Map();
  const progressMod = loadTsModule('src/store/useProgressStore.ts', {
    zustand: { create: createFakeZustandStore },
    '../utils/storage': {
      SafeStorage: {
        getItemAsync: async (k) => storageMap.get(k) ?? null,
        setItemAsync: async (k, v) => storageMap.set(k, v),
      },
    },
  });

  const store = progressMod.useProgressStore;
  await store.getState().hydrateProgress();

  // Zero fake trips, zero fake unlocked badges on a clean slate
  assert.equal(store.getState().completedTripsCount, 0);
  assert.equal(store.getState().badges.filter((b) => b.unlocked).length, 0);

  const realCrossLagoonTrip = {
    id: 'real-journey-lekki-ikeja-1',
    origin_name: '12 Admiralty Way, Lekki Phase 1',
    destination_name: 'Ikeja City Mall, Alausa',
    number_of_transfers: 2,
    legs: [
      {
        mode: 'walk',
        start_name: '12 Admiralty Way, Lekki Phase 1',
        end_name: 'Lekki Phase 1 Bus Stop',
        start_lat: 6.4478,
        start_lng: 3.4744,
        end_lat: 6.4474,
        end_lng: 3.4723,
      },
      {
        mode: 'danfo',
        start_name: 'Lekki Phase 1 Bus Stop',
        end_name: 'CMS Bus Terminal',
        start_lat: 6.4474,
        start_lng: 3.4723,
        end_lat: 6.4531,
        end_lng: 3.3889,
      },
      {
        mode: 'brt',
        start_name: 'CMS Bus Terminal',
        end_name: 'Oshodi Transport Interchange',
        start_lat: 6.4531,
        start_lng: 3.3889,
        end_lat: 6.5568,
        end_lng: 3.3488,
      },
      {
        mode: 'danfo',
        start_name: 'Oshodi Transport Interchange',
        end_name: 'Ikeja Bus Terminal',
        start_lat: 6.5568,
        start_lng: 3.3488,
        end_lat: 6.6018,
        end_lng: 3.3515,
      },
    ],
  };

  const firstResult = await store.getState().recordCompletedJourney(realCrossLagoonTrip);
  assert.equal(firstResult.recorded, true);
  assert.equal(store.getState().completedTripsCount, 1);

  const newlyIds = firstResult.newlyUnlockedBadges.map((b) => b.id).sort();
  assert.deepEqual(newlyIds, ['bridge_crosser', 'first_ride', 'island_explorer', 'transfer_pro']);

  // Duplicate completion of the exact same journey.id must NOT double-count
  const dupResult = await store.getState().recordCompletedJourney(realCrossLagoonTrip);
  assert.equal(dupResult.recorded, false);
  assert.equal(store.getState().completedTripsCount, 1);

  // Second real journey adding a 3rd Mainland area (Yaba) unlocks Mainland Explorer
  const secondTrip = {
    id: 'real-journey-yaba-oshodi-2',
    origin_name: 'Yaba Bus Stop',
    destination_name: 'Oshodi Transport Interchange',
    number_of_transfers: 0,
    legs: [
      {
        mode: 'danfo',
        start_name: 'Yaba Bus Stop',
        end_name: 'Oshodi Transport Interchange',
        start_lat: 6.5095,
        start_lng: 3.3711,
        end_lat: 6.5568,
        end_lng: 3.3488,
      },
    ],
  };
  const secondResult = await store.getState().recordCompletedJourney(secondTrip);
  assert.equal(secondResult.recorded, true);
  assert.equal(store.getState().completedTripsCount, 2);
  assert.deepEqual(
    secondResult.newlyUnlockedBadges.map((b) => b.id),
    ['mainland_explorer']
  );
});

test('6. Avatar initials helper displays G for guest sessions and real initials for signed-in users', () => {
  const profileMod = loadTsModule('src/components/dashboard/ProfileMenuModal.tsx', {
    react: { default: {}, useEffect: () => {} },
    'react-native': rnMock,
    '../layout/AppModal': { AppModal: 'AppModal' },
    '../ThemeProvider': { useAppTheme: () => ({ theme: {}, themePreference: 'light', setThemePreference: () => {} }) },
    '../../constants/theme': {},
    '../../store/useAuthStore': { useAuthStore: () => ({ user: null, logout: async () => {} }) },
    '../../store/useSettingsStore': { useSettingsStore: () => ({ voiceGuidanceEnabled: true }) },
    '../../store/useProgressStore': { useProgressStore: () => ({}) },
    '../brand/RydrLogo': { RydrLogo: 'RydrLogo' },
  });

  assert.equal(profileMod.getUserAvatarInitials('Guest Explorer', null, true), 'G');
  assert.equal(profileMod.getUserAvatarInitials('Tunde Bakare', 'tunde@example.com', false), 'TB');
  assert.equal(profileMod.getUserAvatarInitials(null, 'ada@rydr.ng', false), 'A');
});

test('7. Walking route recalculation suppresses routine GPS ticks and triggers only on meaningful off-path deviation', () => {
  const walkMod = loadTsModule('src/services/navigation/WalkingDirectionsService.ts', {
    'react-native': rnMock,
    '../../api/client': { apiClient: { get: async () => ({ data: { data: { available: false } } }) } },
  });

  // Real Lagos footpath segment along Admiralty Way -> Lekki Phase 1 Gate
  const activeFootpath = [
    [6.44716, 3.46204],
    [6.44725, 3.46600],
    [6.44740, 3.47230],
  ];
  const baseTime = 1_700_000_000_000;
  const lastOrigin = { latitude: 6.44716, longitude: 3.46204 };

  // 1. Passenger walking along the existing footpath (~6m off line) after 40s -> ZERO recalculation
  const onPath = walkMod.shouldRecalculateWalkingRoute({
    currentLocation: { latitude: 6.44729, longitude: 3.46700 },
    activeRouteCoords: activeFootpath,
    destinationLat: 6.44740,
    destinationLng: 3.47230,
    lastFetchTimestampMs: baseTime,
    lastFetchOrigin: lastOrigin,
    nowMs: baseTime + 40_000,
  });
  assert.equal(onPath.shouldRecalculate, false);
  assert.ok(onPath.offPathDistanceMeters !== null && onPath.offPathDistanceMeters < 20);

  // 2. Passenger off-path by ~90m, BUT still inside 25s cooldown -> suppressed to protect ORS quota
  const insideCooldown = walkMod.shouldRecalculateWalkingRoute({
    currentLocation: { latitude: 6.44805, longitude: 3.46600 },
    activeRouteCoords: activeFootpath,
    destinationLat: 6.44740,
    destinationLng: 3.47230,
    lastFetchTimestampMs: baseTime,
    lastFetchOrigin: lastOrigin,
    nowMs: baseTime + 10_000,
  });
  assert.equal(insideCooldown.shouldRecalculate, false);

  // 3. Passenger genuinely deviated ~90m north off Admiralty Way after cooldown -> recalculates
  const deviated = walkMod.shouldRecalculateWalkingRoute({
    currentLocation: { latitude: 6.44805, longitude: 3.46600 },
    activeRouteCoords: activeFootpath,
    destinationLat: 6.44740,
    destinationLng: 3.47230,
    lastFetchTimestampMs: baseTime,
    lastFetchOrigin: lastOrigin,
    nowMs: baseTime + 35_000,
  });
  assert.equal(deviated.shouldRecalculate, true);
  assert.equal(deviated.reason, 'path_deviation');
  assert.ok(deviated.offPathDistanceMeters >= 45);

  // 4. Passenger within 20m of target stop -> arrival suppresses recalculation
  const nearArrival = walkMod.shouldRecalculateWalkingRoute({
    currentLocation: { latitude: 6.44745, longitude: 3.47225 },
    activeRouteCoords: activeFootpath,
    destinationLat: 6.44740,
    destinationLng: 3.47230,
    lastFetchTimestampMs: baseTime,
    lastFetchOrigin: lastOrigin,
    nowMs: baseTime + 60_000,
  });
  assert.equal(nearArrival.shouldRecalculate, false);
});

test('8. WalkingDirectionsService distinguishes ORS primary, OSRM fallback, and estimated fallback without exposing API keys in frontend', async () => {
  const walkMod = loadTsModule('src/services/navigation/WalkingDirectionsService.ts', {
    'react-native': rnMock,
    '../../api/client': { apiClient: { get: async () => ({ data: { data: { available: false } } }) } },
  });

  // Primary OpenRouteService response
  const orsRes = await walkMod.fetchWalkingDirections(6.44716, 3.46204, 6.4474, 3.4723, {
    platformOS: 'web',
    client: {
      get: async () => ({
        data: {
          data: {
            available: true,
            provider: 'openrouteservice_heigit',
            provider_label: 'OpenRouteService (HeiGIT)',
            fallback_used: false,
            cached: false,
            distance_meters: 1153,
            duration_minutes: 14,
            coordinates: [
              [6.44716, 3.46204],
              [6.44725, 3.467],
              [6.4474, 3.4723],
            ],
            steps: [
              {
                instruction: 'Head east on Admiralty Way',
                distance_meters: 1153,
                duration_seconds: 830,
                lat: 6.44716,
                lng: 3.46204,
                street_name: 'Admiralty Way',
                maneuver_type: 'depart',
              },
            ],
            attribution: '© OpenStreetMap contributors · Pedestrian routing via OpenRouteService (HeiGIT)',
          },
        },
      }),
    },
  });
  assert.equal(orsRes.isRoadRouted, true);
  assert.equal(orsRes.provider, 'openrouteservice_heigit');
  assert.equal(orsRes.fallbackUsed, false);
  assert.equal(orsRes.routeOriginLabel, 'pedestrian_route');

  // Fallback OSRM Foot response
  const osrmRes = await walkMod.fetchWalkingDirections(6.44716, 3.46204, 6.4474, 3.4723, {
    platformOS: 'web',
    client: {
      get: async () => ({
        data: {
          data: {
            available: true,
            provider: 'osrm_foot_osm',
            provider_label: 'OSRM Foot (Fallback)',
            fallback_used: true,
            cached: true,
            distance_meters: 1204,
            duration_minutes: 16,
            coordinates: [
              [6.44716, 3.46204],
              [6.4473, 3.468],
              [6.4474, 3.4723],
            ],
            steps: [],
            attribution: '© OpenStreetMap contributors · Pedestrian routing via OSRM',
          },
        },
      }),
    },
  });
  assert.equal(osrmRes.isRoadRouted, true);
  assert.equal(osrmRes.provider, 'osrm_foot_osm');
  assert.equal(osrmRes.fallbackUsed, true);
  assert.equal(osrmRes.cached, true);
  assert.equal(osrmRes.routeOriginLabel, 'pedestrian_route');

  // Estimated fallback when both routers are unavailable
  const estRes = await walkMod.fetchWalkingDirections(6.44716, 3.46204, 6.4474, 3.4723, {
    platformOS: 'web',
    client: {
      get: async () => ({ data: { data: { available: false } } }),
    },
  });
  assert.equal(estRes.isRoadRouted, false);
  assert.equal(estRes.routeOriginLabel, 'estimated_fallback');
  assert.deepEqual(estRes.coordinates, []);

  // Verify frontend source never references OPENROUTESERVICE_API_KEY or api.heigit.org
  const walkSrc = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/services/navigation/WalkingDirectionsService.ts'),
    'utf8'
  );
  assert.equal(/OPENROUTESERVICE_API_KEY|api\.heigit\.org/i.test(walkSrc), false);
});

test('10. GPS status state helper covers all 5 states and NEVER shows permission denied alongside GPS ready', () => {
  const searchUtils = loadTsModule('src/utils/locationSearch.ts', {
    '../api/client': {
      apiClient: {
        get: async () => ({
          data: {
            data: {
              resolved: {
                id: 'photon:allen',
                name: 'Allen Avenue',
                type: 'Street',
                latitude: 6.6015,
                longitude: 3.3522,
                subtitle: 'Ikeja, Lagos',
                category: 'street',
                precision: 'street',
              },
              alternatives: [],
              nearby_stops: [
                {
                  id: 'lag-ikeja',
                  name: 'Ikeja Along Terminal',
                  latitude: 6.6018,
                  longitude: 3.3515,
                  distance_meters: 110,
                  walk_time_minutes: 2,
                  is_terminal: true,
                  has_transit_routes: true,
                  modes: ['brt', 'danfo'],
                },
              ],
              provider: 'photon_osm',
              provider_status: 'ok',
              resolution_note: "No exact building number was found on OpenStreetMap for '15'; showing street match.",
            },
          },
        }),
      },
    },
  });

  // State 1: Granted & acquired accurately
  const s1 = searchUtils.resolveGpsBannerState({
    permissionState: 'granted',
    gpsStatus: 'SUCCESS',
    coords: { latitude: 6.5244, longitude: 3.3792, accuracy: 18 },
    errorMessage: null,
  });
  assert.equal(s1.kind, 'granted_acquired');
  assert.equal(s1.originPlaceholder, 'Current location (GPS ready)');
  assert.equal(s1.showPermissionWarning, false);
  assert.equal(s1.statusWarningText, null);

  // State 2: Approximate GPS (low accuracy > 100m)
  const s2 = searchUtils.resolveGpsBannerState({
    permissionState: 'granted',
    gpsStatus: 'SUCCESS',
    coords: { latitude: 6.5244, longitude: 3.3792, accuracy: 260 },
    errorMessage: null,
  });
  assert.equal(s2.kind, 'approximate_acquired');
  assert.equal(s2.originPlaceholder, 'Current location (approximate GPS)');
  assert.equal(s2.showPermissionWarning, false);
  assert.match(s2.statusWarningText, /±260 m/);

  // State 3: Checking / Acquiring
  const s3 = searchUtils.resolveGpsBannerState({
    permissionState: 'checking',
    gpsStatus: 'ACQUIRING',
    coords: null,
    errorMessage: null,
  });
  assert.equal(s3.kind, 'acquiring');
  assert.equal(s3.showPermissionWarning, false);

  // State 4: Permission granted, signal unavailable
  const s4 = searchUtils.resolveGpsBannerState({
    permissionState: 'unavailable',
    gpsStatus: 'UNAVAILABLE',
    coords: null,
    errorMessage: 'Could not acquire GPS signal right now.',
  });
  assert.equal(s4.kind, 'granted_unavailable');
  assert.equal(s4.originPlaceholder, 'Current location or address');
  assert.equal(s4.showPermissionWarning, false);
  assert.match(s4.statusWarningText, /Could not acquire GPS/);

  // State 5: Permission explicitly denied (must NEVER say GPS ready even if stale cached coords exist)
  const s5 = searchUtils.resolveGpsBannerState({
    permissionState: 'denied',
    gpsStatus: 'DENIED',
    coords: { latitude: 6.5244, longitude: 3.3792, accuracy: 20 },
    errorMessage: 'Location permission was denied.',
  });
  assert.equal(s5.kind, 'denied');
  assert.notEqual(s5.originPlaceholder, 'Current location (GPS ready)');
  assert.equal(s5.showPermissionWarning, true);
  assert.match(s5.permissionWarningText, /Location permission isn't enabled/);
  assert.equal(s5.statusWarningText, null); // avoid double warning

  // Recovery: stale 'denied' UI permissionState or stale permission error once fallback GPS succeeds
  const recovered = searchUtils.resolveGpsBannerState({
    permissionState: 'denied',
    gpsStatus: 'SUCCESS',
    coords: { latitude: 6.4472, longitude: 3.4620, accuracy: 22 },
    errorMessage: 'Location permission was denied earlier.',
  });
  assert.equal(recovered.kind, 'granted_acquired');
  assert.equal(recovered.showPermissionWarning, false);
  assert.equal(recovered.statusWarningText, null);
  assert.equal(recovered.originPlaceholder, 'Current location (GPS ready)');

  // Fresh UNAVAILABLE / TIMEOUT acquisition failure must surface even if stale coords existed earlier
  const freshFailWithStaleCoords = searchUtils.resolveGpsBannerState({
    permissionState: 'granted',
    gpsStatus: 'TIMEOUT',
    coords: { latitude: 6.4472, longitude: 3.4620, accuracy: 22 },
    errorMessage: 'GPS timed out while locking onto your position.',
  });
  assert.equal(freshFailWithStaleCoords.kind, 'granted_unavailable');
  assert.notEqual(freshFailWithStaleCoords.originPlaceholder, 'Current location (GPS ready)');
  assert.match(freshFailWithStaleCoords.statusWarningText, /timed out/i);
});

test('11. Separate /search/resolve lookup returns address precision note & connected nearby stops, and rate_limited UI is distinct', async () => {
  const searchUtils = loadTsModule('src/utils/locationSearch.ts', {
    '../api/client': {
      apiClient: {
        get: async () => ({
          data: {
            data: {
              resolved: {
                id: 'photon:allen',
                name: 'Allen Avenue',
                type: 'Street',
                latitude: 6.6015,
                longitude: 3.3522,
                subtitle: 'Ikeja, Lagos',
                category: 'street',
                precision: 'street',
              },
              alternatives: [],
              nearby_stops: [
                {
                  id: 'lag-ikeja',
                  name: 'Ikeja Along Terminal',
                  latitude: 6.6018,
                  longitude: 3.3515,
                  distance_meters: 110,
                  walk_time_minutes: 2,
                  is_terminal: true,
                  has_transit_routes: true,
                  modes: ['brt'],
                },
              ],
              provider: 'photon_osm',
              provider_status: 'ok',
              resolution_note: "No exact building number was found on OpenStreetMap for '15'; showing street match.",
            },
          },
        }),
      },
    },
  });

  const out = await searchUtils.resolveTypedAddressQuery('15 Allen Avenue, Ikeja');
  assert.equal(out.resolved.name, 'Allen Avenue');
  assert.equal(out.nearbyStops.length, 1);
  assert.equal(out.nearbyStops[0].id, 'lag-ikeja');
  assert.match(out.resolutionNote, /No exact building number/);
  assert.match(out.resolved.precision_note, /No exact building number/);

  const homeSrc = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/screens/dashboard/HomeDashboardScreen.tsx'),
    'utf8'
  );
  const destSrc = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/screens/search/DestinationSearchScreen.tsx'),
    'utf8'
  );
  assert.match(homeSrc, /providerStatus === 'rate_limited'/);
  assert.match(homeSrc, /Search temporarily rate limited/);
  assert.match(destSrc, /providerStatus === 'rate_limited'/);
  assert.match(destSrc, /Search temporarily rate limited/);
});

test('Test 12: WelcomeScreen surfaces inline guest-auth errors on Web without relying solely on Alert.alert', () => {
  const welcomeSrc = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/screens/auth/WelcomeScreen.tsx'),
    'utf8'
  );
  assert.match(welcomeSrc, /const \[guestError, setGuestError\] = useState\(''\)/);
  assert.match(welcomeSrc, /setGuestError\(msg\)/);
  assert.match(welcomeSrc, /accessibilityRole="alert"/);
  assert.match(welcomeSrc, /\{guestError\}/);
});

test('Test 13: ActiveNavigationScreen resets sheet scroll on mode switch and avoids duplicate Audio-First Safety button', () => {
  const navSrc = fs.readFileSync(
    path.join(FRONTEND_ROOT, 'src/screens/navigation/ActiveNavigationScreen.tsx'),
    'utf8'
  );
  assert.match(navSrc, /sheetScrollRef\.current\?\.scrollTo\(\{ y: 0, animated: false \}\)/);
  assert.match(navSrc, /<ScrollView ref=\{sheetScrollRef\}/);

  const audioBarMatch = navSrc.match(/styles\.audioTopBar[\s\S]*?\{showInteractiveMap && \(/);
  assert.ok(audioBarMatch, 'Expected audioTopBar block before showInteractiveMap block');
  assert.match(audioBarMatch[0], /accessibilityLabel="Peek live map"/);
  assert.doesNotMatch(audioBarMatch[0], /accessibilityLabel="Open safety guidance and trusted trip sharing"/);
});
