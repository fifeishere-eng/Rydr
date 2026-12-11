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

const mapStyles = loadTsModule('src/components/map/mapStyles.ts');
const mapTypes = loadTsModule('src/components/map/mapTypes.ts');
const mapBridge = loadTsModule('src/components/map/mapWebViewBridge.ts');
const mapHtml = loadTsModule('src/components/map/mapHtmlTemplate.ts');
const vmMapper = loadTsModule('src/viewmodels/RouteCardViewModel.ts');

/**
 * Actual 5 candidate journeys for Ikeja Bus Terminal (`lag-ikeja`) ->
 * Victoria Island (Adeola Odeku) (`lag-vi`) under snapshot `snap_f79d590e`.
 */
function buildStagingIkejaToViJourneys(withEnrichedPolylines = false) {
  const futureIso = new Date(Date.now() + 15 * 60_000).toISOString();
  const nowIso = new Date().toISOString();
  const roadPoly = (pts) => (withEnrichedPolylines ? mapTypes.encodePolyline(pts) : null);
  const roadSrc = withEnrichedPolylines ? 'osm_road_approx' : 'corridor_direct';

  const makeLeg = (mode, startName, endName, coords, dur, dist, fare, routeId, routeName, operator) => ({
    mode,
    start_name: startName,
    end_name: endName,
    start_lat: coords[0][0],
    start_lng: coords[0][1],
    end_lat: coords[coords.length - 1][0],
    end_lng: coords[coords.length - 1][1],
    departure_time: nowIso,
    arrival_time: futureIso,
    duration_minutes: dur,
    distance_meters: dist,
    polyline: mode === 'walk' ? null : roadPoly(coords),
    coordinates: coords,
    geometry_source: mode === 'walk' ? 'corridor_direct' : roadSrc,
    route_id: routeId,
    route_name: routeName,
    operator,
    wait_time_minutes: 0,
    fare_estimate: fare,
    fare_type: mode === 'walk' ? 'verified' : 'model_estimate',
    duration_type: 'model_estimate',
  });

  const makeJourney = (id, summary, dur, fare, transfers, badges, legs) => ({
    id,
    summary,
    origin_name: 'Ikeja Bus Terminal',
    destination_name: 'Victoria Island (Adeola Odeku)',
    transport_modes: Array.from(new Set(legs.map((l) => l.mode))),
    departure_time: nowIso,
    arrival_time: futureIso,
    metrics: [
      { type: 'duration', value: `${dur} min`, label: 'Est. Time' },
      { type: 'fare', value: `~₦${fare}`, label: 'Est. Fare' },
    ],
    badges,
    timeline: legs.map((l) => ({ mode: l.mode, duration_minutes: l.duration_minutes })),
    legs,
    total_duration_minutes: dur,
    total_walking_meters: legs.filter((l) => l.mode === 'walk').reduce((a, b) => a + b.distance_meters, 0),
    total_fare: fare,
    fare_type: 'model_estimate',
    duration_type: 'model_estimate',
    number_of_transfers: transfers,
    confidence_score: 0.85,
    explanation: `${transfers} transfer(s) along major Lagos hubs. Fares and travel times are modelled estimates.`,
    generated_at: nowIso,
    expires_at: futureIso,
    graph_snapshot_version: 'snap_f79d590e',
    routing_algorithm_version: '2.0',
  });

  return [
    makeJourney(
      'j1-recommended',
      'Danfo → Bus → Danfo',
      60,
      900,
      2,
      [
        { label: 'RECOMMENDED', color: '#0F766E' },
        { label: 'FASTEST', color: '#2563EB' },
        { label: 'CHEAPEST', color: '#059669' },
      ],
      [
        makeLeg('danfo', 'Ikeja Bus Terminal', 'Oshodi Transport Interchange', [[6.6018, 3.3515], [6.58, 3.3501], [6.5568, 3.3488]], 14, 5013, 200, 'danfo-berger-oshodi', 'Berger – Ikeja – Oshodi Danfo', 'Commercial Danfo Operators'),
        makeLeg('bus', 'Oshodi Transport Interchange', 'Obalende Bus Park', [[6.5568, 3.3488], [6.503, 3.389], [6.4494, 3.4126]], 26, 13867, 500, 'bus-oshodi-ajah', 'Oshodi – Lekki / Ajah Regulated Bus', 'Lagos Bus Services Ltd (LBSL)'),
        makeLeg('danfo', 'Obalende Bus Park', 'Victoria Island (Adeola Odeku)', [[6.4494, 3.4126], [6.438, 3.418], [6.4281, 3.4219]], 10, 2582, 200, 'danfo-cms-lekki-ajah', 'CMS / Obalende – Victoria Island – Lekki – Ajah Danfo', 'Commercial Danfo Operators'),
      ]
    ),
    makeJourney('j2-brt', 'Danfo → BRT → Danfo', 66, 950, 2, [], [
      makeLeg('danfo', 'Ikeja Bus Terminal', 'Oshodi Transport Interchange', [[6.6018, 3.3515], [6.5568, 3.3488]], 14, 5013, 200, 'danfo-berger-oshodi', 'Berger – Ikeja – Oshodi Danfo', 'Commercial Danfo Operators'),
      makeLeg('brt', 'Oshodi Transport Interchange', 'CMS Bus Terminal', [[6.5568, 3.3488], [6.4972, 3.3621], [6.4531, 3.3889]], 30, 12516, 550, 'brt-oshodi-tbs', 'Oshodi – CMS / TBS Express BRT', 'LAMATA / Primero BRT'),
      makeLeg('danfo', 'CMS Bus Terminal', 'Victoria Island (Adeola Odeku)', [[6.4531, 3.3889], [6.4281, 3.4219]], 12, 4585, 200, 'danfo-cms-lekki-ajah', 'CMS / Obalende – Victoria Island – Lekki – Ajah Danfo', 'Commercial Danfo Operators'),
    ]),
    makeJourney('j3-keke-brt', 'Keke Napep → BRT → Danfo → Danfo', 75, 1000, 3, [], [
      makeLeg('keke', 'Ikeja Bus Terminal', 'Maryland Bus Stop', [[6.6018, 3.3515], [6.5742, 3.3672]], 10, 3525, 200, 'keke-maryland-ikeja', 'Maryland – Ikeja Keke Feeder', 'Local Keke Napep Operators'),
      makeLeg('brt', 'Maryland Bus Stop', 'Costain Bus Stop', [[6.5742, 3.3672], [6.5305, 3.3672], [6.5198, 3.3688], [6.482, 3.3677]], 26, 10267, 400, 'brt-ikorodu-cms', 'Ikorodu – CMS BRT Corridor', 'LAMATA / Primero BRT'),
      makeLeg('danfo', 'Costain Bus Stop', 'CMS Bus Terminal', [[6.482, 3.3677], [6.4531, 3.3889]], 12, 3977, 200, 'danfo-yaba-cms', 'Yaba – Costain – CMS Danfo', 'Commercial Danfo Operators'),
      makeLeg('danfo', 'CMS Bus Terminal', 'Victoria Island (Adeola Odeku)', [[6.4531, 3.3889], [6.4281, 3.4219]], 12, 4585, 200, 'danfo-cms-lekki-ajah', 'CMS / Obalende – Victoria Island – Lekki – Ajah Danfo', 'Commercial Danfo Operators'),
    ]),
    makeJourney('j4-danfo-chain', 'Danfo → Danfo → Danfo → Danfo', 95, 1250, 3, [], [
      makeLeg('danfo', 'Ikeja Bus Terminal', 'Oshodi Transport Interchange', [[6.6018, 3.3515], [6.5568, 3.3488]], 14, 5013, 200, 'danfo-berger-oshodi', 'Berger – Ikeja – Oshodi Danfo', 'Commercial Danfo Operators'),
      makeLeg('danfo', 'Oshodi Transport Interchange', 'Costain Bus Stop', [[6.5568, 3.3488], [6.4638, 3.3156], [6.482, 3.3677]], 42, 17074, 650, 'danfo-mile2-oshodi-cms', 'Festac – Mile 2 – Oshodi / CMS Danfo', 'Commercial Danfo Operators'),
      makeLeg('danfo', 'Costain Bus Stop', 'CMS Bus Terminal', [[6.482, 3.3677], [6.4531, 3.3889]], 12, 3977, 200, 'danfo-yaba-cms', 'Yaba – Costain – CMS Danfo', 'Commercial Danfo Operators'),
      makeLeg('danfo', 'CMS Bus Terminal', 'Victoria Island (Adeola Odeku)', [[6.4531, 3.3889], [6.4281, 3.4219]], 12, 4585, 200, 'danfo-cms-lekki-ajah', 'CMS / Obalende – Victoria Island – Lekki – Ajah Danfo', 'Commercial Danfo Operators'),
    ]),
    makeJourney('j5-walk-multi', 'Keke Napep → BRT → Walk → Danfo → Bus → Danfo', 111, 1400, 4, [], [
      makeLeg('keke', 'Ikeja Bus Terminal', 'Maryland Bus Stop', [[6.6018, 3.3515], [6.5742, 3.3672]], 10, 3525, 200, 'keke-maryland-ikeja', 'Maryland – Ikeja Keke Feeder', 'Local Keke Napep Operators'),
      makeLeg('brt', 'Maryland Bus Stop', 'Jibowu Bus Stop', [[6.5742, 3.3672], [6.5305, 3.3672], [6.5198, 3.3688]], 16, 6062, 250, 'brt-ikorodu-cms', 'Ikorodu – CMS BRT Corridor', 'LAMATA / Primero BRT'),
      makeLeg('walk', 'Jibowu Bus Stop', 'Yaba Bus Terminal', [[6.5198, 3.3688], [6.5095, 3.3711]], 12, 950, 0, null, null, null),
      makeLeg('danfo', 'Yaba Bus Terminal', 'Obalende Bus Park', [[6.5095, 3.3711], [6.4494, 3.4126]], 20, 8104, 300, 'danfo-oshodi-yaba-obalende', 'Oshodi – Yaba – Obalende Danfo', 'Commercial Danfo Operators'),
      makeLeg('bus', 'Obalende Bus Park', 'Lekki Phase 1 (Admiralty Way)', [[6.4494, 3.4126], [6.4474, 3.4723]], 18, 6600, 400, 'bus-oshodi-ajah', 'Oshodi – Lekki / Ajah Regulated Bus', 'Lagos Bus Services Ltd (LBSL)'),
      makeLeg('danfo', 'Lekki Phase 1 (Admiralty Way)', 'Victoria Island (Adeola Odeku)', [[6.4474, 3.4723], [6.4281, 3.4219]], 15, 5968, 250, 'danfo-cms-lekki-ajah', 'CMS / Obalende – Victoria Island – Lekki – Ajah Danfo', 'Commercial Danfo Operators'),
    ]),
  ];
}

test('1. Polyline encode/decode and [lat, lng] -> GeoJSON [lng, lat] order consistency', () => {
  const input = [
    [6.6018, 3.3515],
    [6.5568, 3.3488],
    [6.4494, 3.4126],
    [6.4281, 3.4219],
  ];
  const encoded = mapTypes.encodePolyline(input);
  assert.ok(encoded.length > 5);

  const decoded = mapTypes.decodePolyline(encoded);
  assert.equal(decoded.length, input.length);
  for (let i = 0; i < input.length; i++) {
    assert.ok(Math.abs(decoded[i][0] - input[i][0]) < 1e-5);
    assert.ok(Math.abs(decoded[i][1] - input[i][1]) < 1e-5);
  }

  const lngLat = mapTypes.latLngToLngLat([...input, [0, 0]]);
  assert.equal(lngLat.length, 4); // [0, 0] filtered out
  assert.deepEqual(lngLat[0], [3.3515, 6.6018]); // [lng, lat]
});

test('2. Actual 5 Ikeja -> Victoria Island journeys: no misleading straight lines for corridor_direct, solid road paths when enriched', () => {
  // Unenriched staging payload -> NO misleading straight-line road strokes across water/buildings;
  // ordered numbered stops (1..N) still show clearly with honest corridor_direct provenance.
  const unenriched = buildStagingIkejaToViJourneys(false);
  assert.equal(unenriched.length, 5);

  for (const target of unenriched) {
    const scene = mapTypes.buildJourneyMapScene(unenriched, target.id);
    assert.equal(scene.selectedJourneyId, target.id);
    assert.equal(scene.selectedSolidLines.features.length, 0);
    assert.equal(scene.selectedDashedLines.features.length, 0, 'Unenriched corridor_direct legs must NOT draw straight lines across buildings/water');
    assert.equal(scene.alternativeLines.features.length, 0, 'Unenriched alternatives must NOT draw straight-line spider webs');
    assert.equal(scene.geometrySummary.hasCorridorDirect, true);
    assert.equal(scene.geometrySummary.hasRoadAligned, false);

    // Non-truncating origin/destination + sequential numbered stops (1..N) synchronized with cards
    const originMarker = scene.markers.find((m) => m.kind === 'origin');
    const destMarker = scene.markers.find((m) => m.kind === 'destination');
    const transferMarkers = scene.markers.filter((m) => m.kind === 'transfer');

    assert.equal(originMarker.label, 'Ikeja Bus Terminal');
    assert.equal(originMarker.stepNumber, 1);
    assert.equal(destMarker.label, 'Victoria Island (Adeola Odeku)');
    assert.equal(destMarker.stepNumber, target.legs.length + 1);
    assert.equal(transferMarkers.length, target.legs.length - 1);
    assert.deepEqual(
      scene.markers.map((m) => m.stepNumber),
      Array.from({ length: target.legs.length + 1 }, (_, i) => i + 1)
    );

    // Bounds cover Lagos coordinates in [lng, lat] order
    assert.ok(scene.bounds !== null);
    const [[minLng, minLat], [maxLng, maxLat]] = scene.bounds;
    assert.ok(minLng >= 3.2 && maxLng <= 3.6);
    assert.ok(minLat >= 6.35 && maxLat <= 6.65);
  }

  // Enriched staging payload -> road-following transit legs render as solid lines; unrouted walk stays un-drawn unless road-routed
  const enriched = buildStagingIkejaToViJourneys(true);
  const sceneJ5 = mapTypes.buildJourneyMapScene(enriched, 'j5-walk-multi');
  assert.equal(sceneJ5.selectedSolidLines.features.length, 5);
  assert.equal(sceneJ5.selectedWalkLines.features.length, 0, 'Corridor-direct walk leg must not draw straight line');
  assert.equal(sceneJ5.selectedDashedLines.features.length, 0);
  assert.equal(sceneJ5.geometrySummary.hasRoadAligned, true);

  // Non-selected 4 enriched alternatives DO render as clickable dimmed road-following lines
  const altJourneyIds = new Set(sceneJ5.alternativeLines.features.map((f) => f.properties.journeyId));
  assert.equal(altJourneyIds.size, 4);
  assert.equal(altJourneyIds.has('j5-walk-multi'), false);

  // Mode colors strictly differentiated
  const colorByMode = Object.fromEntries(
    sceneJ5.selectedSolidLines.features.map((f) => [f.properties.mode, f.properties.color])
  );
  assert.equal(colorByMode.keke, '#059669');
  assert.equal(colorByMode.brt, '#1D4ED8');
  assert.equal(colorByMode.danfo, '#D97706');
  assert.equal(colorByMode.bus, '#0F766E');
});

test('3. Active navigation leg highlighting and optional GPS current-location marker', () => {
  const enriched = buildStagingIkejaToViJourneys(true);
  const sceneNoGps = mapTypes.buildJourneyMapScene(enriched, 'j1-recommended', 1, null);
  assert.equal(sceneNoGps.userLocation, null);
  assert.deepEqual(
    sceneNoGps.selectedSolidLines.features.map((f) => f.properties.isActiveLeg),
    [false, true, false]
  );

  const sceneWithGps = mapTypes.buildJourneyMapScene(enriched, 'j1-recommended', 2, {
    latitude: 6.451,
    longitude: 3.41,
    accuracy: 12,
    timestamp: Date.now(),
  });
  assert.deepEqual(sceneWithGps.userLocation.lngLat, [3.41, 6.451]);
  assert.deepEqual(
    sceneWithGps.selectedSolidLines.features.map((f) => f.properties.isActiveLeg),
    [false, false, true]
  );
});

test('4. WebView bridge serialization, parsing, and MapLibre HTML template (no Google/Mapbox)', () => {
  const encodedMsg = mapBridge.serializeHostMessage({ type: 'ZOOM_IN' });
  assert.equal(encodedMsg, '{"type":"ZOOM_IN"}');

  assert.deepEqual(mapBridge.parseMapMessage('{"type":"BRIDGE_READY"}'), { type: 'BRIDGE_READY' });
  assert.deepEqual(mapBridge.parseMapMessage('{"type":"MAP_LOADED"}'), { type: 'MAP_LOADED' });
  assert.deepEqual(
    mapBridge.parseMapMessage('{"type":"SELECT_JOURNEY","journeyId":"j2-brt"}'),
    { type: 'SELECT_JOURNEY', journeyId: 'j2-brt' }
  );
  assert.deepEqual(
    mapBridge.parseMapMessage('{"type":"MAP_ERROR","message":"WebGL unavailable"}'),
    { type: 'MAP_ERROR', message: 'WebGL unavailable' }
  );
  assert.equal(mapBridge.parseMapMessage('not-json'), null);
  assert.equal(mapBridge.parseMapMessage('{"type":"UNKNOWN"}'), null);

  const lightHtml = mapHtml.buildJourneyMapHtml('light');
  const darkHtml = mapHtml.buildJourneyMapHtml('dark');

  // Same OpenFreeMap Liberty basemap across both Light and Dark app themes
  assert.equal(mapStyles.getOpenFreeMapStyleUrl('light'), 'https://tiles.openfreemap.org/styles/liberty');
  assert.equal(mapStyles.getOpenFreeMapStyleUrl('dark'), 'https://tiles.openfreemap.org/styles/liberty');
  assert.ok(lightHtml.includes('https://tiles.openfreemap.org/styles/liberty'));
  assert.ok(darkHtml.includes('https://tiles.openfreemap.org/styles/liberty'));
  assert.ok(!darkHtml.includes('styles/dark'));
  assert.ok(lightHtml.includes('maplibre-gl'));
  assert.ok(lightHtml.includes('window.__rydrReceiveMessage'));
  assert.ok(lightHtml.includes('ReactNativeWebView.postMessage'));
  assert.ok(lightHtml.includes('ResizeObserver'));
  assert.ok(lightHtml.includes('rydr-dashed-lines'));
  assert.ok(!lightHtml.toLowerCase().includes('googleapis.com/maps'));
  assert.ok(!lightHtml.toLowerCase().includes('mapbox'));
});

test('5. Existing RouteCardViewModel comparison behavior, fare estimates, and transfer counts preserved', () => {
  const journeys = buildStagingIkejaToViJourneys(false);
  const vms = journeys.map((j) => vmMapper.RouteCardViewModelMapper.fromDomain(j));
  assert.equal(vms.length, 5);
  assert.equal(vms[0].totalDurationMinutes, 60);
  assert.equal(vms[0].totalFare, 900);
  assert.equal(vms[0].fareType, 'model_estimate');
  assert.equal(vms[0].numberOfTransfers, 2);
  assert.deepEqual(
    vms[0].badges.map((b) => b.label),
    ['RECOMMENDED', 'FASTEST', 'CHEAPEST']
  );
  assert.equal(vms[0].legs[0].geometry_source, 'corridor_direct');
});
