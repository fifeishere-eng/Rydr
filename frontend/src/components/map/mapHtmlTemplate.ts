import { ResolvedThemeMode } from '../../constants/theme';
import {
  LAGOS_DEFAULT_CENTER,
  LAGOS_DEFAULT_ZOOM,
  MAPLIBRE_CDN_CSS,
  MAPLIBRE_CDN_CSS_FALLBACK,
  MAPLIBRE_CDN_JS,
  MAPLIBRE_CDN_JS_FALLBACK,
  getOpenFreeMapStyleUrl,
} from './mapStyles';

/**
 * Generates the self-contained MapLibre GL JS HTML runtime hosted inside
 * `react-native-webview` on Android and iOS (Expo Go + EAS builds, zero API keys).
 */
export function buildJourneyMapHtml(initialTheme: ResolvedThemeMode): string {
  const initialStyleUrl = getOpenFreeMapStyleUrl(initialTheme);
  // Consistent light geographic canvas matching OpenFreeMap Liberty in both app themes
  const bg = '#E7EEF2';
  const textColor = '#0F172A';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <link href="${MAPLIBRE_CDN_CSS}" rel="stylesheet" onerror="this.onerror=null;this.href='${MAPLIBRE_CDN_CSS_FALLBACK}'" />
  <style>
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body, #map {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: ${bg};
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .rydr-pin-wrap {
      display: flex;
      flex-direction: column;
      align-items: center;
      pointer-events: auto;
      cursor: pointer;
    }
    .rydr-pin-origin {
      width: 26px;
      height: 26px;
      border-radius: 999px;
      background: #0F9D68;
      border: 3px solid #FFFFFF;
      color: #FFFFFF;
      font-size: 11px;
      font-weight: 800;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
    }
    .rydr-pin-dest {
      width: 28px;
      height: 28px;
      border-radius: 999px;
      background: #DC2626;
      border: 3px solid #FFFFFF;
      color: #FFFFFF;
      font-size: 11px;
      font-weight: 800;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.38);
    }
    .rydr-pin-transfer {
      width: 24px;
      height: 24px;
      border-radius: 999px;
      background: #FFFFFF;
      border: 3px solid #D97706;
      color: #0F172A;
      font-size: 11px;
      font-weight: 800;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 2px 6px rgba(0, 0, 0, 0.32);
    }
    .rydr-pin-label {
      margin-top: 3px;
      padding: 2px 7px;
      border-radius: 7px;
      background: rgba(255, 255, 255, 0.95);
      color: #0F172A;
      font-size: 11px;
      font-weight: 700;
      line-height: 1.25;
      max-width: 170px;
      text-align: center;
      border: 1px solid rgba(15, 23, 42, 0.14);
      box-shadow: 0 2px 6px rgba(0, 0, 0, 0.18);
      white-space: normal;
      word-break: break-word;
    }
    body.dark .rydr-pin-label {
      background: rgba(19, 30, 36, 0.94);
      color: #F8FAFC;
      border-color: rgba(248, 250, 252, 0.18);
    }
    .rydr-user-loc {
      position: relative;
      width: 22px;
      height: 22px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .rydr-user-pulse {
      position: absolute;
      width: 28px;
      height: 28px;
      border-radius: 999px;
      background: rgba(37, 99, 235, 0.25);
      animation: rydrPulse 2s ease-out infinite;
    }
    .rydr-user-dot {
      position: relative;
      width: 14px;
      height: 14px;
      border-radius: 999px;
      background: #2563EB;
      border: 2.5px solid #FFFFFF;
      box-shadow: 0 1px 6px rgba(37, 99, 235, 0.65);
    }
    @keyframes rydrPulse {
      0% { transform: scale(0.75); opacity: 0.9; }
      100% { transform: scale(1.65); opacity: 0; }
    }
    .maplibregl-popup-content {
      border-radius: 10px;
      padding: 8px 10px;
      font-size: 12px;
      color: #0F172A;
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.22);
    }
    body.dark .maplibregl-popup-content {
      background: #131E24;
      color: #F8FAFC;
    }
    body.dark .maplibregl-popup-tip {
      border-top-color: #131E24;
    }
    .maplibregl-ctrl-attrib.maplibregl-compact {
      margin: 0 6px 6px 0;
      font-size: 10px;
    }
    #fallback-msg {
      display: none;
      position: absolute;
      inset: 0;
      align-items: center;
      justify-content: center;
      text-align: center;
      padding: 24px;
      color: ${textColor};
      font-size: 14px;
      font-weight: 600;
    }
  </style>
</head>
<body class="${initialTheme === 'dark' ? 'dark' : 'light'}">
  <div id="map"></div>
  <div id="fallback-msg"></div>
  <script>
    (function () {
      function postToHost(payload) {
        try {
          if (window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === 'function') {
            window.ReactNativeWebView.postMessage(JSON.stringify(payload));
          }
        } catch (e) {}
      }

      function showFallback(message) {
        var el = document.getElementById('fallback-msg');
        if (el) {
          el.style.display = 'flex';
          el.textContent = message;
        }
        postToHost({ type: 'MAP_ERROR', message: message });
      }

      window.addEventListener('error', function (ev) {
        if (ev && ev.message && /maplibre|webgl|worker/i.test(ev.message)) {
          postToHost({ type: 'MAP_ERROR', message: ev.message });
        }
      });

      function hasWebGL() {
        try {
          var canvas = document.createElement('canvas');
          return !!(window.WebGLRenderingContext && (canvas.getContext('webgl2') || canvas.getContext('webgl') || canvas.getContext('experimental-webgl')));
        } catch (e) {
          return false;
        }
      }

      function loadScript(src, onLoad, onError) {
        var s = document.createElement('script');
        s.src = src;
        s.async = false;
        s.onload = onLoad;
        s.onerror = onError;
        document.head.appendChild(s);
      }

      function bootstrapMap() {
        if (!window.maplibregl) {
          showFallback('Unable to load MapLibre map engine. Check your network connection.');
          return;
        }
        if (!hasWebGL()) {
          showFallback('WebGL is unavailable on this device WebView.');
          return;
        }

        var currentTheme = '${initialTheme}';
        var currentScene = null;
        var currentPadding = { top: 96, right: 56, bottom: 260, left: 32 };
        var styleReady = false;
        var activeMarkers = [];
        var userMarker = null;

        var map;
        try {
          map = new maplibregl.Map({
            container: 'map',
            style: '${initialStyleUrl}',
            center: [${LAGOS_DEFAULT_CENTER[0]}, ${LAGOS_DEFAULT_CENTER[1]}],
            zoom: ${LAGOS_DEFAULT_ZOOM},
            attributionControl: { compact: true },
            dragRotate: false,
            pitchWithRotate: false,
          });
        } catch (e) {
          showFallback((e && e.message) ? e.message : 'Unable to initialise WebGL map context.');
          return;
        }

        var canvas = map.getCanvas();
        if (canvas) {
          canvas.addEventListener('webglcontextlost', function (ev) {
            ev.preventDefault();
            postToHost({ type: 'MAP_ERROR', message: 'WebGL rendering context was lost.' });
          }, false);
          canvas.addEventListener('webglcontextrestored', function () {
            try { map.resize(); map.triggerRepaint(); } catch (e) {}
          }, false);
        }

      function emptyFC() {
        return { type: 'FeatureCollection', features: [] };
      }

      function ensureLayers() {
        var casingColor = '#FFFFFF';
        var altColor = '#64748B';

        if (!map.getSource('rydr-user-accuracy')) {
          map.addSource('rydr-user-accuracy', { type: 'geojson', data: emptyFC() });
          map.addLayer({
            id: 'rydr-user-accuracy-fill',
            type: 'fill',
            source: 'rydr-user-accuracy',
            paint: { 'fill-color': '#2563EB', 'fill-opacity': 0.12 },
          });
          map.addLayer({
            id: 'rydr-user-accuracy-ring',
            type: 'line',
            source: 'rydr-user-accuracy',
            paint: { 'line-color': '#2563EB', 'line-width': 1.5, 'line-opacity': 0.38 },
          });
        }

        if (!map.getSource('rydr-alt')) {
          map.addSource('rydr-alt', { type: 'geojson', data: emptyFC() });
          map.addLayer({
            id: 'rydr-alt-lines',
            type: 'line',
            source: 'rydr-alt',
            layout: { 'line-join': 'round', 'line-cap': 'round' },
            paint: {
              'line-color': altColor,
              'line-width': 4,
              'line-opacity': 0.36,
            },
          });
          map.on('click', 'rydr-alt-lines', function (ev) {
            var feat = ev.features && ev.features[0];
            if (feat && feat.properties && feat.properties.journeyId) {
              postToHost({ type: 'SELECT_JOURNEY', journeyId: String(feat.properties.journeyId) });
            }
          });
        }

        if (!map.getSource('rydr-solid')) {
          map.addSource('rydr-solid', { type: 'geojson', data: emptyFC() });
          map.addLayer({
            id: 'rydr-solid-casing',
            type: 'line',
            source: 'rydr-solid',
            layout: { 'line-join': 'round', 'line-cap': 'round' },
            paint: {
              'line-color': casingColor,
              'line-width': ['+', ['get', 'width'], 3],
              'line-opacity': ['case', ['get', 'isActiveLeg'], 0.92, 0.32],
            },
          });
          map.addLayer({
            id: 'rydr-solid-lines',
            type: 'line',
            source: 'rydr-solid',
            layout: { 'line-join': 'round', 'line-cap': 'round' },
            paint: {
              'line-color': ['get', 'color'],
              'line-width': ['get', 'width'],
              'line-opacity': ['case', ['get', 'isActiveLeg'], 0.98, 0.42],
            },
          });
        }

        if (!map.getSource('rydr-dashed')) {
          map.addSource('rydr-dashed', { type: 'geojson', data: emptyFC() });
          map.addLayer({
            id: 'rydr-dashed-casing',
            type: 'line',
            source: 'rydr-dashed',
            layout: { 'line-join': 'round', 'line-cap': 'butt' },
            paint: {
              'line-color': casingColor,
              'line-width': ['+', ['get', 'width'], 2.5],
              'line-opacity': ['case', ['get', 'isActiveLeg'], 0.72, 0.25],
              'line-dasharray': [2.4, 1.8],
            },
          });
          map.addLayer({
            id: 'rydr-dashed-lines',
            type: 'line',
            source: 'rydr-dashed',
            layout: { 'line-join': 'round', 'line-cap': 'butt' },
            paint: {
              'line-color': ['get', 'color'],
              'line-width': ['get', 'width'],
              'line-opacity': ['case', ['get', 'isActiveLeg'], 0.94, 0.4],
              'line-dasharray': [2.4, 1.8],
            },
          });
        }

        if (!map.getSource('rydr-walk')) {
          map.addSource('rydr-walk', { type: 'geojson', data: emptyFC() });
          map.addLayer({
            id: 'rydr-walk-casing',
            type: 'line',
            source: 'rydr-walk',
            layout: { 'line-join': 'round', 'line-cap': 'round' },
            paint: {
              'line-color': '#FFFFFF',
              'line-width': 7,
              'line-opacity': 0.88,
              'line-dasharray': [0.25, 1.55],
            },
          });
          map.addLayer({
            id: 'rydr-walk-lines',
            type: 'line',
            source: 'rydr-walk',
            layout: { 'line-join': 'round', 'line-cap': 'round' },
            paint: {
              'line-color': '#4338CA',
              'line-width': 4.5,
              'line-opacity': ['case', ['get', 'isActiveLeg'], 0.96, 0.5],
              'line-dasharray': [0.25, 1.55],
            },
          });
        }
      }

      function clearMarkers() {
        for (var i = 0; i < activeMarkers.length; i++) {
          activeMarkers[i].remove();
        }
        activeMarkers = [];
      }

      function escapeHtml(str) {
        return String(str || '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');
      }

      function renderMarkers(markers) {
        clearMarkers();
        if (!Array.isArray(markers)) return;
        for (var i = 0; i < markers.length; i++) {
          (function (m) {
            var wrap = document.createElement('div');
            wrap.className = 'rydr-pin-wrap';

            var dot = document.createElement('div');
            var stepLabel = String(m.stepNumber || (m.kind === 'origin' ? 1 : m.transferNumber || ''));
            if (m.kind === 'origin') {
              dot.className = 'rydr-pin-origin';
              dot.textContent = stepLabel;
            } else if (m.kind === 'destination') {
              dot.className = 'rydr-pin-dest';
              dot.textContent = stepLabel;
            } else {
              dot.className = 'rydr-pin-transfer';
              dot.textContent = stepLabel;
              if (m.modeColor) {
                dot.style.borderColor = m.modeColor;
              }
            }
            if (m.isActive) {
              dot.style.transform = 'scale(1.16)';
              dot.style.boxShadow = '0 0 0 4px rgba(15, 157, 104, 0.32), 0 3px 10px rgba(0, 0, 0, 0.35)';
            }
            if (m.kind === 'destination') {
              var destLbl = document.createElement('div');
              destLbl.className = 'rydr-pin-label';
              destLbl.style.marginTop = '0px';
              destLbl.style.marginBottom = '3px';
              destLbl.textContent = m.label || '';
              wrap.appendChild(destLbl);
              wrap.appendChild(dot);
            } else {
              wrap.appendChild(dot);
              if (m.kind === 'origin' || m.isActive) {
                var lbl = document.createElement('div');
                lbl.className = 'rydr-pin-label';
                lbl.textContent = m.label || '';
                wrap.appendChild(lbl);
              }
            }

            var popupHtml =
              '<div style="font-weight:800;margin-bottom:2px;">' + escapeHtml(m.label) + '</div>' +
              (m.subtitle ? '<div style="opacity:0.78;font-size:11px;">' + escapeHtml(m.subtitle) + '</div>' : '');
            var popup = new maplibregl.Popup({ offset: 18, closeButton: false }).setHTML(popupHtml);

            wrap.addEventListener('click', function () {
              postToHost({ type: 'SELECT_MARKER', markerId: m.id, label: m.label });
            });

            var anchor = m.kind === 'destination' ? 'bottom' : (m.kind === 'transfer' ? 'center' : 'top');
            var marker = new maplibregl.Marker({ element: wrap, anchor: anchor })
              .setLngLat(m.lngLat)
              .setPopup(popup)
              .addTo(map);
            activeMarkers.push(marker);
          })(markers[i]);
        }
      }

      function renderUserLocation(userLoc) {
        if (!userLoc || !userLoc.lngLat) {
          if (userMarker) {
            userMarker.remove();
            userMarker = null;
          }
          return;
        }
        if (!userMarker) {
          var el = document.createElement('div');
          el.className = 'rydr-user-loc';
          el.innerHTML = '<div class="rydr-user-pulse"></div><div class="rydr-user-dot"></div>';
          userMarker = new maplibregl.Marker({ element: el, anchor: 'center' })
            .setLngLat(userLoc.lngLat)
            .addTo(map);
        } else {
          userMarker.setLngLat(userLoc.lngLat);
        }
      }

      function fitToBounds(bounds, pad) {
        if (!bounds || !Array.isArray(bounds) || bounds.length !== 2) return;
        var p = pad || currentPadding;
        try {
          map.fitBounds(bounds, {
            padding: {
              top: Number(p.top || 80),
              right: Number(p.right || 48),
              bottom: Number(p.bottom || 220),
              left: Number(p.left || 32),
            },
            maxZoom: 15.2,
            duration: 550,
          });
        } catch (e) {}
      }

      function applyScene(scene, shouldFit, pad) {
        currentScene = scene;
        if (pad) currentPadding = pad;
        if (!styleReady || !scene) return;
        ensureLayers();

        var accSrc = map.getSource('rydr-user-accuracy');
        var altSrc = map.getSource('rydr-alt');
        var solidSrc = map.getSource('rydr-solid');
        var dashedSrc = map.getSource('rydr-dashed');
        var walkSrc = map.getSource('rydr-walk');

        if (accSrc) accSrc.setData((scene.userLocation && scene.userLocation.accuracyPolygon) || emptyFC());
        if (altSrc) altSrc.setData(scene.alternativeLines || emptyFC());
        if (solidSrc) solidSrc.setData(scene.selectedSolidLines || emptyFC());
        if (dashedSrc) dashedSrc.setData(scene.selectedDashedLines || emptyFC());
        if (walkSrc) walkSrc.setData(scene.selectedWalkLines || emptyFC());

        renderMarkers(scene.markers || []);
        renderUserLocation(scene.userLocation || null);

        if (shouldFit && scene.bounds) {
          fitToBounds(scene.bounds, currentPadding);
        }
      }

      map.on('style.load', function () {
        styleReady = true;
        ensureLayers();
        if (currentScene) {
          applyScene(currentScene, true, currentPadding);
        }
      });

      map.on('load', function () {
        styleReady = true;
        ensureLayers();
        if (currentScene) {
          applyScene(currentScene, true, currentPadding);
        }
        postToHost({ type: 'MAP_LOADED' });
      });

      map.on('dragstart', function () {
        postToHost({ type: 'USER_MAP_INTERACT' });
      });

      map.on('zoomstart', function (ev) {
        if (ev && ev.originalEvent) {
          postToHost({ type: 'USER_MAP_INTERACT' });
        }
      });

      map.on('error', function (ev) {
        var msg = (ev && ev.error && ev.error.message) ? ev.error.message : 'Map tile or rendering error';
        postToHost({ type: 'MAP_ERROR', message: msg });
      });

      if (typeof ResizeObserver !== 'undefined') {
        var ro = new ResizeObserver(function () {
          try { map.resize(); } catch (e) {}
        });
        ro.observe(document.getElementById('map'));
      }

      function handleHostMessage(raw) {
        var msg = null;
        try {
          msg = typeof raw === 'string' ? JSON.parse(raw) : raw;
        } catch (e) {
          return;
        }
        if (!msg || !msg.type) return;

        switch (msg.type) {
          case 'SET_SCENE':
            applyScene(msg.scene, Boolean(msg.fitBounds), msg.padding);
            break;
          case 'SET_THEME':
            // OpenFreeMap Liberty basemap remains unchanged across light & dark app themes
            if (msg.themeMode) {
              currentTheme = msg.themeMode;
            }
            break;
          case 'FIT_BOUNDS':
            if (msg.padding) currentPadding = msg.padding;
            fitToBounds(msg.bounds || (currentScene && currentScene.bounds), currentPadding);
            break;
          case 'RECENTER_USER':
            if (msg.lngLat && Array.isArray(msg.lngLat) && msg.lngLat.length === 2) {
              map.easeTo({ center: msg.lngLat, zoom: Math.max(map.getZoom(), 14.5), duration: 450 });
            }
            break;
          case 'ZOOM_IN':
            map.zoomIn({ duration: 220 });
            break;
          case 'ZOOM_OUT':
            map.zoomOut({ duration: 220 });
            break;
          case 'RESIZE':
            map.resize();
            break;
        }
      }

      window.__rydrReceiveMessage = handleHostMessage;
      window.addEventListener('message', function (ev) { handleHostMessage(ev.data); });
      document.addEventListener('message', function (ev) { handleHostMessage(ev.data); });

      postToHost({ type: 'BRIDGE_READY' });
      }

      loadScript('${MAPLIBRE_CDN_JS}', bootstrapMap, function () {
        loadScript('${MAPLIBRE_CDN_JS_FALLBACK}', bootstrapMap, function () {
          showFallback('Unable to load MapLibre map engine. Check your network connection.');
        });
      });
    })();
  </script>
</body>
</html>`;
}
