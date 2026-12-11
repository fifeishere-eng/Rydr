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

const rnWebMock = { Platform: { OS: 'web' } };
const mapTypes = loadTsModule('src/components/map/mapTypes.ts');
const mapStyles = loadTsModule('src/components/map/mapStyles.ts');
const departureTime = loadTsModule('src/utils/departureTime.ts');
const stageEngine = loadTsModule('src/services/navigation/JourneyStageEngine.ts', {
  'react-native': rnWebMock,
  '../../api/client': { apiClient: { get: async () => ({ data: { data: { available: false } } }) } },
});
const walkingService = loadTsModule('src/services/navigation/WalkingDirectionsService.ts', {
  'react-native': rnWebMock,
  '../../api/client': { apiClient: { get: async () => ({ data: { data: { available: false } } }) } },
});
const gpsFilterMod = loadTsModule('src/services/navigation/GPSFilterLayer.ts');
const deviationMod = loadTsModule('src/services/navigation/RouteDeviationDetector.ts');
const bgRegistryMod = loadTsModule('src/services/background/BackgroundTaskRegistry.ts');

function buildSampleIkejaToViJourney() {
  const nowIso = new Date().toISOString();
  const futureIso = new Date(Date.now() + 3600_000).toISOString();
  return {
    id: 'journey-ikeja-vi-1',
    summary: 'Danfo → BRT → Walk → Danfo',
    origin_name: 'Ikeja Bus Terminal',
    destination_name: 'Victoria Island (Adeola Odeku)',
    departure_time: nowIso,
    arrival_time: futureIso,
    metrics: [],
    badges: [],
    timeline: [],
    total_duration_minutes: 66,
    total_walking_meters: 450,
    total_fare: 950,
    fare_type: 'model_estimate',
    number_of_transfers: 2,
    confidence_score: 0.85,
    explanation: '2 transfers along Lagos hubs.',
    generated_at: nowIso,
    expires_at: futureIso,
    graph_snapshot_version: 'snap_test',
    routing_algorithm_version: '2.0',
    legs: [
      {
        mode: 'danfo',
        start_name: 'Ikeja Bus Terminal',
        end_name: 'Oshodi Transport Interchange',
        start_lat: 6.6018,
        start_lng: 3.3515,
        end_lat: 6.5568,
        end_lng: 3.3488,
        departure_time: nowIso,
        arrival_time: futureIso,
        duration_minutes: 14,
        distance_meters: 5013,
        polyline: null,
        coordinates: [
          [6.6018, 3.3515],
          [6.5568, 3.3488],
        ],
        stops: [
          { id: 'lag-ikeja', name: 'Ikeja Bus Terminal', lat: 6.6018, lng: 3.3515 },
          { id: 'lag-ikeja-along', name: 'Ikeja Along', lat: 6.582, lng: 3.3501 },
          { id: 'lag-oshodi', name: 'Oshodi Transport Interchange', lat: 6.5568, lng: 3.3488 },
        ],
        geometry_source: 'corridor_direct',
        route_id: 'danfo-berger-oshodi',
        route_name: 'Berger – Ikeja – Oshodi Danfo',
        operator: 'Commercial Danfo Operators',
        wait_time_minutes: 0,
        fare_estimate: 200,
        fare_type: 'model_estimate',
      },
      {
        mode: 'brt',
        start_name: 'Oshodi Transport Interchange',
        end_name: 'CMS Bus Terminal',
        start_lat: 6.5568,
        start_lng: 3.3488,
        end_lat: 6.4531,
        end_lng: 3.3889,
        departure_time: nowIso,
        arrival_time: futureIso,
        duration_minutes: 30,
        distance_meters: 12516,
        polyline: null,
        coordinates: [
          [6.5568, 3.3488],
          [6.4972, 3.3621],
          [6.4531, 3.3889],
        ],
        stops: [
          { id: 'lag-oshodi', name: 'Oshodi Transport Interchange', lat: 6.5568, lng: 3.3488 },
          { id: 'lag-fadeyi', name: 'Fadeyi Bus Stop', lat: 6.5305, lng: 3.3672 },
          { id: 'lag-costain', name: 'Costain Bus Stop', lat: 6.482, lng: 3.3677 },
          { id: 'lag-cms', name: 'CMS Bus Terminal', lat: 6.4531, lng: 3.3889 },
        ],
        geometry_source: 'corridor_direct',
        route_id: 'brt-oshodi-tbs',
        route_name: 'Oshodi – CMS / TBS Express BRT',
        operator: 'LAMATA / Primero BRT',
        wait_time_minutes: 5,
        fare_estimate: 550,
        fare_type: 'model_estimate',
      },
      {
        mode: 'walk',
        start_name: 'CMS Bus Terminal',
        end_name: 'CMS Island Loading Bay',
        start_lat: 6.4531,
        start_lng: 3.3889,
        end_lat: 6.4501,
        end_lng: 3.3925,
        departure_time: nowIso,
        arrival_time: futureIso,
        duration_minutes: 5,
        distance_meters: 450,
        polyline: null,
        coordinates: [
          [6.4531, 3.3889],
          [6.4501, 3.3925],
        ],
        geometry_source: 'corridor_direct',
        route_id: null,
        operator: null,
        wait_time_minutes: 0,
        fare_estimate: 0,
        fare_type: 'verified',
      },
      {
        mode: 'danfo',
        start_name: 'CMS Island Loading Bay',
        end_name: 'Victoria Island (Adeola Odeku)',
        start_lat: 6.4501,
        start_lng: 3.3925,
        end_lat: 6.4281,
        end_lng: 3.4219,
        departure_time: nowIso,
        arrival_time: futureIso,
        duration_minutes: 12,
        distance_meters: 4585,
        polyline: null,
        coordinates: [
          [6.4501, 3.3925],
          [6.4281, 3.4219],
        ],
        geometry_source: 'corridor_direct',
        route_id: 'danfo-cms-vi',
        route_name: 'CMS – Victoria Island Danfo',
        operator: 'Commercial Danfo Operators',
        wait_time_minutes: 5,
        fare_estimate: 200,
        fare_type: 'model_estimate',
      },
    ],
  };
}

test('1. Map uses Liberty basemap in both light & dark themes, draws walking overlays only when road-routed, and builds GPS accuracy circle', () => {
  assert.equal(mapStyles.getOpenFreeMapStyleUrl('light'), 'https://tiles.openfreemap.org/styles/liberty');
  assert.equal(mapStyles.getOpenFreeMapStyleUrl('dark'), 'https://tiles.openfreemap.org/styles/liberty');

  const journey = buildSampleIkejaToViJourney();
  const routedWalk = {
    isRoadRouted: true,
    coordinates: [
      [6.605, 3.352],
      [6.6035, 3.3518],
      [6.6018, 3.3515],
    ],
    label: 'Walk to Ikeja Bus Terminal',
  };
  const sceneWithWalk = mapTypes.buildJourneyMapScene(
    [journey],
    journey.id,
    0,
    { latitude: 6.605, longitude: 3.352, accuracy: 25, timestamp: Date.now() },
    routedWalk
  );
  assert.equal(sceneWithWalk.selectedWalkLines.features.length, 1);
  assert.equal(sceneWithWalk.geometrySummary.hasRoutedWalkingPath, true);
  assert.ok(sceneWithWalk.userLocation.accuracyPolygon.features.length === 1);

  // Unrouted walking overlay must NOT draw a straight line
  const sceneUnrouted = mapTypes.buildJourneyMapScene(
    [journey],
    journey.id,
    0,
    { latitude: 6.605, longitude: 3.352, accuracy: 25, timestamp: Date.now() },
    { isRoadRouted: false, coordinates: [[6.605, 3.352], [6.6018, 3.3515]] }
  );
  assert.equal(sceneUnrouted.selectedWalkLines.features.length, 0);
});

test('2. GPS permission classification separates OS-level Chrome block, insecure context, Permissions-Policy, true denial, unavailable, and timeout', () => {
  const locationStoreMod = loadTsModule('src/store/useLocationStore.ts', {
    zustand: { create: (fn) => fn },
    'react-native': rnWebMock,
    'expo-location': {},
    '../utils/storage': { SafeStorage: { setItemAsync: async () => {}, getItemAsync: async () => null } },
    '../api/client': { apiClient: { get: async () => ({ data: {} }) } },
    './useSettingsStore': { isDemoFallbackAllowed: () => false },
    '../utils/analytics': { Analytics: { logEvent: () => {} } },
    '../utils/LocationQualityEvaluator': { LocationQualityEvaluator: { evaluate: () => 'ACCEPT' } },
  });

  // Chrome on macOS: site permission IS granted, yet OS Location Services rejected with code 1
  const osBlocked = locationStoreMod.classifyWebGeolocationError(
    { code: 1, message: 'User denied Geolocation' },
    { isSecureContext: true, permissionState: 'granted' }
  );
  assert.equal(osBlocked.kind, 'UNAVAILABLE');
  assert.equal(osBlocked.reason, 'os_location_blocked');
  assert.match(osBlocked.message, /operating system/i);

  // Insecure HTTP LAN origin returning code 1 must NOT show "Permission Denied"
  const insecure = locationStoreMod.classifyWebGeolocationError(
    { code: 1, message: 'Only secure origins are allowed' },
    { isSecureContext: false, permissionState: 'prompt' }
  );
  assert.equal(insecure.kind, 'UNAVAILABLE');
  assert.equal(insecure.reason, 'insecure_context');

  // Permissions-Policy block
  const policy = locationStoreMod.classifyWebGeolocationError(
    { code: 1, message: 'Geolocation has been disabled in this document by permissions policy.' },
    { isSecureContext: true, permissionState: 'prompt' }
  );
  assert.equal(policy.kind, 'UNAVAILABLE');
  assert.equal(policy.reason, 'permissions_policy');

  // Genuine user denial in browser
  const trueDenied = locationStoreMod.classifyWebGeolocationError(
    { code: 1, message: 'User denied Geolocation' },
    { isSecureContext: true, permissionState: 'denied' }
  );
  assert.equal(trueDenied.kind, 'DENIED');
  assert.equal(trueDenied.reason, 'browser_permission_denied');

  // Unavailable & Timeout
  assert.equal(
    locationStoreMod.classifyWebGeolocationError({ code: 2 }, { isSecureContext: true }).kind,
    'UNAVAILABLE'
  );
  assert.equal(
    locationStoreMod.classifyWebGeolocationError({ code: 3 }, { isSecureContext: true }).kind,
    'TIMEOUT'
  );
});

test('3. Full 5-stage active navigation (Stages A -> B -> C -> D -> E -> Arrived) + no fabricated Stage A on manual origin', () => {
  const journey = buildSampleIkejaToViJourney();

  // Case 1: Passenger has live GPS ~450m north of Ikeja Bus Terminal AND destination is ~150m beyond VI stop
  const stagesWithGps = stageEngine.buildJourneyStages(journey, {
    hasLivePassengerGps: true,
    passengerStartCoords: { latitude: 6.6058, longitude: 3.3515 },
    destinationLat: 6.4268,
    destinationLng: 3.4225,
    destinationName: 'Adeola Odeku Office',
  });

  const kinds = stagesWithGps.map((s) => s.kind);
  assert.deepEqual(kinds, [
    'access_to_boarding', // Stage A: Walk to Ikeja Bus Terminal
    'boarding',           // Stage B: Board Danfo at Ikeja
    'in_transit',         // Stage C: Ride Danfo to Oshodi
    'boarding',           // Transfer Boarding: Board BRT at Oshodi
    'in_transit',         // Stage C: Ride BRT to CMS
    'transfer_walk',      // Stage D: Walk CMS -> CMS Island Loading Bay
    'boarding',           // Transfer Boarding: Board Danfo to VI
    'in_transit',         // Stage C: Ride Danfo to VI
    'final_walk',         // Stage E: Final walk to Adeola Odeku Office
    'arrived',            // Journey Completed
  ]);

  assert.equal(stagesWithGps[0].primaryActionLabel, "I've arrived at the stop");
  assert.equal(stagesWithGps[1].primaryActionLabel, "I've boarded");
  assert.equal(stagesWithGps[2].primaryActionLabel, "I've alighted");
  assert.equal(stagesWithGps[5].primaryActionLabel, "I've reached the next stop");
  assert.equal(stagesWithGps[8].primaryActionLabel, "I've arrived at my destination");

  // Stage C intermediate stops preserved from backend data
  assert.equal(stagesWithGps[4].intermediateStops.length, 2); // Fadeyi, Costain

  // Approaching Oshodi during Stage C triggers timely alighting cue WITHOUT auto-alighting
  const progressApproaching = stageEngine.evaluateStageProgress(stagesWithGps, 2, {
    latitude: 6.5605,
    longitude: 3.3490,
    accuracy: 15,
    timestamp: Date.now(),
  });
  assert.equal(progressApproaching.isApproachingTarget, true);
  assert.match(progressApproaching.approachAnnouncement, /approaching Oshodi/i);

  // Case 2: Passenger chose a manual starting stop with NO live GPS -> MUST NOT fabricate Stage A
  const stagesManual = stageEngine.buildJourneyStages(journey, {
    hasLivePassengerGps: false,
    passengerStartCoords: null,
  });
  assert.equal(stagesManual[0].kind, 'boarding', 'Manual start without GPS must not fabricate an access walk');

  // Verify BackgroundTaskRegistry contains NO mock coordinate generator
  const reg = bgRegistryMod.BackgroundTaskRegistry.getInstance();
  assert.equal(typeof reg.startMockBackgroundLocation, 'undefined');
  assert.equal(reg.isBackgroundTaskActive(), false);
});

test('4. GPSFilterLayer accepts accuracy === 0, rejects stale fixes, and RouteDeviationDetector uses polyline distance', () => {
  const filter = new gpsFilterMod.GPSFilterLayer();
  const now = Date.now();
  assert.equal(
    filter.process({ latitude: 6.5568, longitude: 3.3488, accuracy: 0, timestamp: now }, now),
    true
  );
  // Stale fix (> 60s old) rejected
  assert.equal(
    filter.process({ latitude: 6.5570, longitude: 3.3490, accuracy: 10, timestamp: now - 120_000 }, now),
    false
  );

  // Passenger right in the middle of the 12.5 km Oshodi -> CMS leg must NOT be flagged off-route
  const journey = buildSampleIkejaToViJourney();
  const detector = new deviationMod.RouteDeviationDetector(journey);
  const midLeg = detector.evaluatePosition(
    { latitude: 6.4972, longitude: 3.3621, accuracy: 15, timestamp: now },
    1
  );
  assert.equal(midLeg.severity, deviationMod.DeviationSeverity.NONE);

  // Passenger 4 km away from the leg IS flagged MAJOR
  const farAway = detector.evaluatePosition(
    { latitude: 6.5100, longitude: 3.4100, accuracy: 15, timestamp: now },
    1
  );
  assert.equal(farAway.severity, deviationMod.DeviationSeverity.MAJOR);
});

test('5. NavigationController cleans up GPS subscription on stop(), requires passenger confirmation, and avoids speech overlap', () => {
  const spokenCalls = [];
  let stopSpeechCount = 0;
  let trackerStopped = false;
  let gpsCallback = null;

  const fakeTracker = {
    tracking: false,
    async startTracking(onLoc) {
      this.tracking = true;
      gpsCallback = onLoc;
    },
    stopTracking() {
      this.tracking = false;
      trackerStopped = true;
    },
    isTracking() {
      return this.tracking;
    },
  };

  const controllerMod = loadTsModule('src/services/navigation/NavigationController.ts', {
    'react-native': rnWebMock,
    'expo-location': {},
    zustand: { create: (fn) => fn },
    '../../store/useLocationStore': { classifyWebGeolocationError: () => ({ kind: 'UNAVAILABLE', reason: 'position_unavailable', message: 'unavailable' }) },
    '../background/BackgroundExecutionManager': { BackgroundExecutionManager: { getInstance: () => ({ startExecution: () => {}, stopExecution: () => {} }) } },
    '../../api/client': { apiClient: { get: async () => ({ data: {} }) } },
    '../voice/VoiceGuidanceService': {
      VoiceGuidanceService: {
        getInstance: () => ({
          speak: (text, opts) => spokenCalls.push({ text, opts }),
          stop: () => {
            stopSpeechCount++;
          },
        }),
      },
    },
  });

  const journey = buildSampleIkejaToViJourney();
  const ctrl = new controllerMod.NavigationController(
    journey,
    { hasLivePassengerGps: false },
    fakeTracker
  );

  // Zero announcements before journey starts
  assert.equal(spokenCalls.length, 0);

  ctrl.start();
  assert.equal(spokenCalls.length, 1);
  assert.match(spokenCalls[0].text, /Ikeja Bus Terminal|Oshodi/i);

  // GPS updates while in boarding stage MUST NOT auto-board the passenger
  gpsCallback({ latitude: 6.5900, longitude: 3.3505, accuracy: 10, timestamp: Date.now() });
  assert.equal(ctrl.getCurrentStageIndex(), 0, 'Must never auto-board on GPS movement');

  // Passenger confirms boarding -> prior speech canceled, Stage C spoken
  ctrl.confirmCurrentStage();
  assert.equal(ctrl.getCurrentStageIndex(), 1);
  assert.ok(stopSpeechCount >= 1);
  assert.match(spokenCalls[spokenCalls.length - 1].text, /You've boarded/i);

  // Stopping navigation cleans up GPS tracker & cancels speech
  ctrl.stop();
  assert.equal(trackerStopped, true);
});

test('6. WalkingDirectionsService returns road-routed geometry when available and clean non-straight-line fallback when unavailable', async () => {
  // Available routed pedestrian path
  const okRes = await walkingService.fetchWalkingDirections(6.605, 3.352, 6.6018, 3.3515, {
    platformOS: 'web',
    client: {
      get: async () => ({
        data: {
          data: {
            available: true,
            provider: 'openrouteservice_heigit',
            distance_meters: 420,
            duration_minutes: 6,
            coordinates: [
              [6.605, 3.352],
              [6.6034, 3.3519],
              [6.6018, 3.3515],
            ],
            steps: [{ instruction: 'Head south on Obafemi Awolowo Way', distance_meters: 420, duration_seconds: 340 }],
            attribution: '© OpenStreetMap contributors',
          },
        },
      }),
    },
  });
  assert.equal(okRes.isRoadRouted, true);
  assert.equal(okRes.coordinates.length, 3);
  assert.equal(okRes.steps.length, 1);

  // Unavailable fallback -> MUST NOT fabricate coordinates, MUST provide external walking URL
  const fbRes = await walkingService.fetchWalkingDirections(6.605, 3.352, 6.6018, 3.3515, {
    platformOS: 'web',
    client: {
      get: async () => ({ data: { data: { available: false } } }),
    },
  });
  assert.equal(fbRes.isRoadRouted, false);
  assert.deepEqual(fbRes.coordinates, []);
  assert.ok(fbRes.distanceMeters > 300);
  assert.ok(fbRes.estimatedMinutes >= 4);
  assert.match(fbRes.externalDirectionsUrl, /openstreetmap\.org\/directions/);
});

test('7. VoiceGuidanceService excludes harsh novelty voices, prefers natural English voices, and normalizes transit speech', () => {
  const voiceMod = loadTsModule('src/services/voice/VoiceGuidanceService.ts', {
    'react-native': rnWebMock,
    '../../store/useSettingsStore': {
      DEFAULT_VOICE_RATE: 0.94,
      DEFAULT_VOICE_VOLUME: 0.92,
      useSettingsStore: { getState: () => ({ voiceGuidanceEnabled: true, voiceRate: 0.94, voiceVolume: 0.92, voiceIdentifier: null }) },
    },
  });

  const sampleDeviceVoices = [
    { id: 'zarvox', name: 'Zarvox', language: 'en-US' },
    { id: 'bells', name: 'Bells', language: 'en-US' },
    { id: 'fred', name: 'Fred', language: 'en-US' },
    { id: 'fr', name: 'Thomas', language: 'fr-FR' },
    { id: 'daniel', name: 'Daniel (Enhanced)', language: 'en-GB', quality: 'Enhanced', isLocal: true },
    { id: 'samantha', name: 'Samantha', language: 'en-US', isLocal: true },
  ];

  const { best, rankedEnglishVoices } = voiceMod.selectBestNavigationVoice(sampleDeviceVoices, null);
  assert.equal(best.id, 'daniel');
  assert.equal(rankedEnglishVoices.some((v) => v.id === 'zarvox' || v.id === 'fred' || v.id === 'bells'), false);
  assert.equal(rankedEnglishVoices.some((v) => v.id === 'fr'), false);

  const normalized = voiceMod.normalizeTextForSpeech('Board BRT at CMS · ~₦550 · 20 min');
  assert.equal(normalized, 'Board B R T at C M S , about 550 naira , 20 minutes');
});

test('8. Late-night no-service helper computes next service window from actual route schedule without a universal 7 PM cutoff', () => {
  // 11:10 PM WAT -> next service is Tomorrow at route opening
  const lateNight = departureTime.buildLagosDate(2026, 12, 7, 23, 10);
  const nextFromBackend = departureTime.computeNextServiceWindow(
    lateNight,
    '06:00–21:30 WAT',
    '2026-12-08T06:00:00+01:00'
  );
  assert.equal(nextFromBackend.isTomorrow, true);
  assert.equal(nextFromBackend.buttonLabel, 'Try Tomorrow');
  assert.equal(departureTime.formatLagosIsoTimestamp(nextFromBackend.date), '2026-12-08T06:00:00+01:00');

  // 8:30 PM WAT (20:30) is STILL inside primary Lagos service hours (no fake 7 PM cutoff!)
  const evening830 = departureTime.buildLagosDate(2026, 12, 7, 20, 30);
  assert.equal(departureTime.isOutsidePrimaryLagosServiceHours(evening830), false);
});

test('9. RouteDeviationDetector detects sustained wrong-direction travel while ignoring minor drift and inaccurate GPS spikes', () => {
  const busMock = {
    publish: () => {},
    subscribe: () => () => {},
  };
  const detectorMod = loadTsModule('src/services/navigation/RouteDeviationDetector.ts', {
    './NavigationEventBus': {
      NavigationEventBus: busMock,
      NavigationEventType: { OffRouteDetected: 'OffRouteDetected' },
    },
    '../../components/map/mapTypes': mapTypes,
  });

  const journey = {
    id: 'j-dir',
    origin_name: 'Yaba',
    destination_name: 'CMS',
    total_duration_minutes: 30,
    total_fare: 500,
    fare_type: 'verified',
    fare_confidence: 1,
    summary: 'Yaba to CMS',
    legs: [
      {
        mode: 'brt',
        start_name: 'Yaba Terminal',
        end_name: 'CMS Terminal',
        start_lat: 6.5105,
        start_lng: 3.3710,
        end_lat: 6.4531,
        end_lng: 3.3895,
        duration_minutes: 25,
        geometry_source: 'corridor_direct',
        coordinates: [
          [6.5105, 3.3710],
          [6.4531, 3.3895],
        ],
      },
    ],
  };

  const detector = new detectorMod.RouteDeviationDetector(journey);
  const target = { latitude: 6.4531, longitude: 3.3895 };

  // Low accuracy (> 150m) spike must NOT trigger away warning
  const noisy = detector.evaluatePosition(
    { latitude: 6.535, longitude: 3.368, accuracy: 240, timestamp: 1 },
    0,
    null,
    target
  );
  assert.equal(noisy.isMovingAwayFromTarget, false);

  // 4 consecutive steps moving > 1 km progressively NORTH off the corridor away from CMS (South)
  const stepsAway = [
    { latitude: 6.5105, longitude: 3.3710, accuracy: 18, timestamp: 10 },
    { latitude: 6.5135, longitude: 3.3710, accuracy: 18, timestamp: 20 },
    { latitude: 6.5168, longitude: 3.3710, accuracy: 18, timestamp: 30 },
    { latitude: 6.5202, longitude: 3.3710, accuracy: 18, timestamp: 40 },
  ];
  let lastEval = null;
  for (const pos of stepsAway) {
    lastEval = detector.evaluatePosition(pos, 0, null, target);
  }
  assert.equal(lastEval.isMovingAwayFromTarget, true);
  assert.match(lastEval.awayMovementReason, /detours/);

  // Reversing back South toward CMS clears away state cleanly
  const backTowardTarget = detector.evaluatePosition(
    { latitude: 6.5165, longitude: 3.3710, accuracy: 18, timestamp: 50 },
    0,
    null,
    target
  );
  assert.equal(backTowardTarget.isMovingAwayFromTarget, false);
  assert.equal(backTowardTarget.awayMovementReason, null);
});

test('10. NavigationController fires optional vibration cues when enabled, suppresses when disabled, and surfaces movingAwayWarning', () => {
  const spoken = [];
  const fakeEvents = [];
  const haptics = [];
  let posHandler = null;

  const ctrlMod = loadTsModule('src/services/navigation/NavigationController.ts', {
    './GPSFilterLayer': {
      GPSFilterLayer: class {
        process(loc) {
          if (posHandler) posHandler({ payload: loc });
        }
        reset() {}
      },
    },
    './NavigationEventBus': {
      NavigationEventBus: {
        publish: (type, payload) => fakeEvents.push({ type, payload }),
        subscribe: (type, fn) => {
          if (type === 'PositionUpdated') posHandler = fn;
          return () => {};
        },
      },
      NavigationEventType: {
        PositionUpdated: 'PositionUpdated',
        GPSDegraded: 'GPSDegraded',
        OffRouteDetected: 'OffRouteDetected',
        StopApproaching: 'StopApproaching',
        JourneyCompleted: 'JourneyCompleted',
      },
    },
    './JourneyStageEngine': stageEngine,
    '../voice/VoiceGuidanceService': {
      VoiceGuidanceService: {
        getInstance: () => ({
          speak: (text) => spoken.push(text),
          stop: () => {},
        }),
      },
    },
    './LocationTrackingProvider': {
      ProfileAwareLocationTracker: class {
        async startTracking() {}
        stopTracking() {}
      },
    },
    '../../components/map/mapTypes': mapTypes,
    './WalkingDirectionsService': walkingService,
  });

  const journey = {
    id: 'j-haptic',
    origin_name: 'Origin',
    destination_name: 'Destination',
    total_duration_minutes: 15,
    total_fare: 0,
    fare_type: 'verified',
    fare_confidence: 1,
    summary: 'Walk',
    legs: [
      {
        mode: 'walk',
        start_name: 'Start',
        end_name: 'Stop',
        start_lat: 6.5100,
        start_lng: 3.3710,
        end_lat: 6.5140,
        end_lng: 3.3710,
        duration_minutes: 8,
        coordinates: [
          [6.5100, 3.3710],
          [6.5140, 3.3710],
        ],
      },
    ],
  };

  const controller = new ctrlMod.NavigationController(journey, {
    hasLivePassengerGps: true,
    passengerStartCoords: { latitude: 6.5100, longitude: 3.3710 },
  });
  controller.setAlertOptions({
    vibrationEnabled: true,
    onHapticAlert: (kind) => haptics.push(kind),
  });
  controller.start();

  // Walk away south (4 steps increasing distance to north stop by >120m)
  posHandler({ payload: { latitude: 6.5095, longitude: 3.3710, accuracy: 12, timestamp: 1 } });
  posHandler({ payload: { latitude: 6.5090, longitude: 3.3710, accuracy: 12, timestamp: 2 } });
  posHandler({ payload: { latitude: 6.5084, longitude: 3.3710, accuracy: 12, timestamp: 3 } });
  posHandler({ payload: { latitude: 6.5078, longitude: 3.3710, accuracy: 12, timestamp: 4 } });

  const snapAway = controller.getSnapshot();
  assert.ok(snapAway.movingAwayWarning);
  assert.equal(haptics.includes('warning'), true);
  assert.equal(spoken.some((s) => /moving farther/i.test(s)), true);

  // Confirm disabling vibration prevents further haptic triggers
  const countBeforeDisable = haptics.length;
  controller.setAlertOptions({ vibrationEnabled: false });
  posHandler({ payload: { latitude: 6.5137, longitude: 3.3710, accuracy: 10, timestamp: 5 } }); // approaching cue
  assert.equal(haptics.length, countBeforeDisable);
  controller.stop();
});

test('11. Safety guidance & Trusted Journey Share helpers avoid invented emergency numbers and respect opt-in stop sharing', () => {
  const safetyMod = loadTsModule('src/utils/safetySharing.ts');

  const withCoordsMsg = safetyMod.buildTrustedJourneyShareMessage({
    originName: '15 Bourdillon Road, Ikoyi',
    destinationName: 'CMS Terminal',
    currentStageTitle: 'Ride BRT towards CMS',
    currentModeLabel: 'BRT bus',
    boardingOrAlightingStop: 'CMS Terminal',
    passengerCoords: { latitude: 6.4531, longitude: 3.3895, accuracy: 18 },
    timestampIso: '2026-12-08T10:15:00Z',
  });
  assert.match(withCoordsMsg, /Rydr Trip Update/);
  assert.match(withCoordsMsg, /6\.45310, 3\.38950 \(±18m\)/);
  assert.match(withCoordsMsg, /openstreetmap\.org/);
  assert.match(withCoordsMsg, /manual trip snapshot/i);

  const withoutCoordsMsg = safetyMod.buildTrustedJourneyShareMessage({
    originName: 'Yaba',
    destinationName: 'Oshodi',
    currentStageTitle: 'Head to Yaba Terminal',
    passengerCoords: null,
    timestampIso: '2026-12-08T10:15:00Z',
  });
  assert.match(withoutCoordsMsg, /Unavailable on device right now/);

  // Must NOT claim fabricated emergency numbers as Rydr service guarantees
  const combinedSafety = safetyMod.SAFETY_GUIDANCE_ITEMS.map((i) => `${i.title} ${i.detail}`).join(' ');
  assert.equal(/\b(911|767|112)\b/.test(combinedSafety), false);
  assert.match(combinedSafety, /tracks your own device location only/i);

  const stopped = safetyMod.createStoppedShareSession();
  assert.equal(stopped.isActive, false);
  assert.equal(stopped.lastSharedMessage, null);

  // Check settings store persists vibration + 3 presentation modes cleanly
  const settingsSrc = fs.readFileSync(path.join(FRONTEND_ROOT, 'src/store/useSettingsStore.ts'), 'utf8');
  assert.match(settingsSrc, /@rydr_vibration_alerts_enabled/);
  assert.match(settingsSrc, /@rydr_nav_presentation_mode/);
  assert.match(settingsSrc, /'standard' \| 'audio_first' \| 'immersive'/);
});

test('12. Curved bus corridor & VoiceGuidanceService priority alert protection prevent false alarms and speech cutoffs', () => {
  const detectorMod = loadTsModule('src/services/navigation/RouteDeviationDetector.ts', {
    './NavigationEventBus': {
      NavigationEventBus: { publish: () => {}, subscribe: () => () => {} },
      NavigationEventType: { OffRouteDetected: 'OffRouteDetected' },
    },
    '../../components/map/mapTypes': mapTypes,
  });

  // Curved corridor_direct transit leg where bus swings 350m outward along an interchange
  const journey = {
    id: 'j-curve',
    origin_name: 'Yaba',
    destination_name: 'CMS',
    total_duration_minutes: 30,
    total_fare: 500,
    fare_type: 'verified',
    fare_confidence: 1,
    summary: 'Yaba to CMS',
    legs: [
      {
        mode: 'brt',
        start_name: 'Yaba Terminal',
        end_name: 'CMS Terminal',
        start_lat: 6.5105,
        start_lng: 3.3710,
        end_lat: 6.4531,
        end_lng: 3.3895,
        duration_minutes: 25,
        geometry_source: 'corridor_direct',
        coordinates: [
          [6.5105, 3.3710],
          [6.4531, 3.3895],
        ],
      },
    ],
  };

  const detector = new detectorMod.RouteDeviationDetector(journey);
  const target = { latitude: 6.4531, longitude: 3.3895 };
  // 4 moves curving 350m northeast along Third Mainland / Ikorodu entrance ramp (stays well inside corridor tolerance)
  const rampPoints = [
    { latitude: 6.5105, longitude: 3.3710, accuracy: 18, timestamp: 1 },
    { latitude: 6.5112, longitude: 3.3722, accuracy: 18, timestamp: 2 },
    { latitude: 6.5121, longitude: 3.3733, accuracy: 18, timestamp: 3 },
    { latitude: 6.5130, longitude: 3.3742, accuracy: 18, timestamp: 4 },
  ];
  let evalOut = null;
  for (const pt of rampPoints) {
    evalOut = detector.evaluatePosition(pt, 0, null, target);
  }
  assert.equal(evalOut.isMovingAwayFromTarget, false);

  // VoiceGuidanceService web priority alert MUST NOT be cancelled mid-speech by non-priority turn cue
  const canceledCalls = [];
  const spokenUtterances = [];
  const prevWindow = globalThis.window;
  const prevUtterance = globalThis.SpeechSynthesisUtterance;
  try {
    globalThis.SpeechSynthesisUtterance = class {
      constructor(text) {
        this.text = text;
        this.lang = '';
        this.rate = 1;
        this.pitch = 1;
        this.volume = 1;
      }
    };
    globalThis.window = {
      speechSynthesis: {
        speaking: true,
        pending: false,
        getVoices: () => [],
        cancel: () => canceledCalls.push('cancel'),
        speak: (u) => spokenUtterances.push(u.text),
      },
    };
    const voiceMod = loadTsModule('src/services/voice/VoiceGuidanceService.ts', {
      'react-native': rnWebMock,
      '../../store/useSettingsStore': {
        DEFAULT_VOICE_RATE: 0.94,
        DEFAULT_VOICE_VOLUME: 0.92,
        useSettingsStore: { getState: () => ({ voiceGuidanceEnabled: true, voiceRate: 0.94, voiceVolume: 0.92, voiceIdentifier: null }) },
      },
    });
    const svc = voiceMod.VoiceGuidanceService.getInstance();
    svc.speak('Get ready to alight at CMS Terminal.', { priority: true, force: true });
    const cancelsAfterPriority = canceledCalls.length;
    svc.speak('In 40 metres, turn left.', { priority: false });
    assert.equal(canceledCalls.length, cancelsAfterPriority);
    assert.equal(spokenUtterances.length, 1);
  } finally {
    globalThis.window = prevWindow;
    globalThis.SpeechSynthesisUtterance = prevUtterance;
  }
});
