import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ActivityIndicator } from 'react-native';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { JourneyObject } from '../../types/routing';
import { useAppTheme } from '../ThemeProvider';
import {
  JourneyMapAdapterRef,
  JourneyMapProps,
  MapMarkerItem,
  MapPadding,
  MapScenePayload,
  buildJourneyMapScene,
} from './mapTypes';
import {
  LAGOS_DEFAULT_CENTER,
  LAGOS_DEFAULT_ZOOM,
  MAPLIBRE_WEB_WORKER_PATH,
  getOpenFreeMapStyleUrl,
} from './mapStyles';
import { detectWebGLSupport, ensureMapLibreWebWorker } from './webWorkerLoader';

const WEB_MARKER_CSS_ID = 'rydr-maplibre-marker-styles';

function ensureWebMarkerCss() {
  if (typeof document === 'undefined') return;
  if (document.getElementById(WEB_MARKER_CSS_ID)) return;
  const style = document.createElement('style');
  style.id = WEB_MARKER_CSS_ID;
  style.textContent = `
    .rydr-pin-wrap {
      display: flex;
      flex-direction: column;
      align-items: center;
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
      box-shadow: 0 2px 8px rgba(0,0,0,0.35);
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
      box-shadow: 0 2px 8px rgba(0,0,0,0.38);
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
      box-shadow: 0 2px 6px rgba(0,0,0,0.32);
    }
    .rydr-pin-label {
      margin-top: 3px;
      padding: 2px 7px;
      border-radius: 7px;
      background: rgba(255,255,255,0.95);
      color: #0F172A;
      font-size: 11px;
      font-weight: 700;
      line-height: 1.25;
      max-width: 190px;
      text-align: center;
      border: 1px solid rgba(15,23,42,0.14);
      box-shadow: 0 2px 6px rgba(0,0,0,0.18);
      white-space: normal;
      word-break: break-word;
    }
    .rydr-pin-label.dark {
      background: rgba(19,30,36,0.95);
      color: #F8FAFC;
      border-color: rgba(248,250,252,0.18);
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
      background: rgba(37,99,235,0.26);
      animation: rydrWebPulse 2s ease-out infinite;
    }
    .rydr-user-dot {
      position: relative;
      width: 14px;
      height: 14px;
      border-radius: 999px;
      background: #2563EB;
      border: 2.5px solid #FFFFFF;
      box-shadow: 0 1px 6px rgba(37,99,235,0.65);
    }
    @keyframes rydrWebPulse {
      0% { transform: scale(0.75); opacity: 0.9; }
      100% { transform: scale(1.65); opacity: 0; }
    }
  `;
  document.head.appendChild(style);
}

function emptyFC() {
  return { type: 'FeatureCollection' as const, features: [] as any[] };
}

function escapeHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export const JourneyMap = forwardRef<JourneyMapAdapterRef, JourneyMapProps>(
  (
    {
      journeys: propJourneys,
      selectedJourneyId: propSelectedId,
      currentLocation,
      activeLegIndex,
      walkingOverlay,
      followUser = false,
      themeMode: propThemeMode,
      padding: propPadding,
      onSelectJourney,
      onUserMapInteract,
      onMapReady,
      onMapError,
    },
    ref
  ) => {
    const { theme } = useAppTheme();
    const resolvedTheme = propThemeMode ?? theme.mode;

    const [impJourneys, setImpJourneys] = useState<JourneyObject[]>([]);
    const [impSelectedId, setImpSelectedId] = useState<string | null>(null);
    const [isLoaded, setIsLoaded] = useState(false);
    const [mapError, setMapError] = useState<string | null>(null);
    const [reloadKey, setReloadKey] = useState(0);

    const containerRef = useRef<HTMLDivElement | null>(null);
    const mapRef = useRef<maplibregl.Map | null>(null);
    const styleReadyRef = useRef(false);
    const appliedThemeRef = useRef(resolvedTheme);
    const markersRef = useRef<maplibregl.Marker[]>([]);
    const userMarkerRef = useRef<maplibregl.Marker | null>(null);
    const sceneRef = useRef<MapScenePayload | null>(null);
    const lastFittedJourneyRef = useRef<string | null>(null);
    const onSelectJourneyRef = useRef(onSelectJourney);
    onSelectJourneyRef.current = onSelectJourney;
    const onUserMapInteractRef = useRef(onUserMapInteract);
    onUserMapInteractRef.current = onUserMapInteract;
    const onMapReadyRef = useRef(onMapReady);
    onMapReadyRef.current = onMapReady;
    const onMapErrorRef = useRef(onMapError);
    onMapErrorRef.current = onMapError;
    const followUserRef = useRef(followUser);
    followUserRef.current = followUser;

    const journeys = propJourneys && propJourneys.length > 0 ? propJourneys : impJourneys;
    const activeJourneyId = propSelectedId ?? impSelectedId ?? journeys[0]?.id ?? null;

    const padding: MapPadding = useMemo(
      () => ({
        top: propPadding?.top ?? 96,
        right: propPadding?.right ?? 56,
        bottom: propPadding?.bottom ?? 260,
        left: propPadding?.left ?? 32,
      }),
      [propPadding?.top, propPadding?.right, propPadding?.bottom, propPadding?.left]
    );
    const paddingRef = useRef(padding);
    paddingRef.current = padding;

    const scene = useMemo(
      () =>
        buildJourneyMapScene(
          journeys,
          activeJourneyId,
          activeLegIndex,
          currentLocation,
          walkingOverlay
        ),
      [journeys, activeJourneyId, activeLegIndex, currentLocation, walkingOverlay]
    );
    sceneRef.current = scene;

    const fitSceneBounds = (boundsOverride?: [[number, number], [number, number]] | null) => {
      const m = mapRef.current;
      const targetBounds = boundsOverride ?? sceneRef.current?.bounds;
      if (!m || !targetBounds) return;
      try {
        m.fitBounds(targetBounds, {
          padding: paddingRef.current,
          maxZoom: 15.2,
          duration: 550,
        });
      } catch {
        // Ignore transient resize/bounds errors
      }
    };

    const ensureLayers = (m: maplibregl.Map, _mode: 'light' | 'dark') => {
      // OpenFreeMap Liberty basemap is always used, so white casing provides optimal road contrast
      const casingColor = '#FFFFFF';
      const altColor = '#64748B';

      if (!m.getSource('rydr-user-accuracy')) {
        m.addSource('rydr-user-accuracy', { type: 'geojson', data: emptyFC() });
        m.addLayer({
          id: 'rydr-user-accuracy-fill',
          type: 'fill',
          source: 'rydr-user-accuracy',
          paint: {
            'fill-color': '#2563EB',
            'fill-opacity': 0.12,
          },
        });
        m.addLayer({
          id: 'rydr-user-accuracy-ring',
          type: 'line',
          source: 'rydr-user-accuracy',
          paint: {
            'line-color': '#2563EB',
            'line-width': 1.5,
            'line-opacity': 0.38,
          },
        });
      }

      if (!m.getSource('rydr-alt')) {
        m.addSource('rydr-alt', { type: 'geojson', data: emptyFC() });
        m.addLayer({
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
        m.on('click', 'rydr-alt-lines', (ev) => {
          const feat = ev.features?.[0];
          const jId = feat?.properties?.journeyId;
          if (typeof jId === 'string' && onSelectJourneyRef.current) {
            onSelectJourneyRef.current(jId);
          }
        });
        m.on('mouseenter', 'rydr-alt-lines', () => {
          m.getCanvas().style.cursor = 'pointer';
        });
        m.on('mouseleave', 'rydr-alt-lines', () => {
          m.getCanvas().style.cursor = '';
        });
      }

      if (!m.getSource('rydr-solid')) {
        m.addSource('rydr-solid', { type: 'geojson', data: emptyFC() });
        m.addLayer({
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
        m.addLayer({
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

      if (!m.getSource('rydr-dashed')) {
        m.addSource('rydr-dashed', { type: 'geojson', data: emptyFC() });
        m.addLayer({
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
        m.addLayer({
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

      if (!m.getSource('rydr-walk')) {
        m.addSource('rydr-walk', { type: 'geojson', data: emptyFC() });
        m.addLayer({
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
        m.addLayer({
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
    };

    const applySceneToMap = (m: maplibregl.Map, nextScene: MapScenePayload, shouldFit: boolean) => {
      if (!styleReadyRef.current) return;
      ensureLayers(m, appliedThemeRef.current);

      (m.getSource('rydr-user-accuracy') as maplibregl.GeoJSONSource | undefined)?.setData(
        (nextScene.userLocation?.accuracyPolygon ?? emptyFC()) as any
      );
      (m.getSource('rydr-alt') as maplibregl.GeoJSONSource | undefined)?.setData(
        nextScene.alternativeLines as any
      );
      (m.getSource('rydr-solid') as maplibregl.GeoJSONSource | undefined)?.setData(
        nextScene.selectedSolidLines as any
      );
      (m.getSource('rydr-dashed') as maplibregl.GeoJSONSource | undefined)?.setData(
        nextScene.selectedDashedLines as any
      );
      (m.getSource('rydr-walk') as maplibregl.GeoJSONSource | undefined)?.setData(
        nextScene.selectedWalkLines as any
      );

      // Rebuild markers cleanly with sequential 1-based step numbers synchronized with instruction cards
      markersRef.current.forEach((mk) => mk.remove());
      markersRef.current = [];

      nextScene.markers.forEach((item: MapMarkerItem) => {
        const wrap = document.createElement('div');
        wrap.className = 'rydr-pin-wrap';

        const dot = document.createElement('div');
        const stepNum = String(item.stepNumber);
        if (item.kind === 'origin') {
          dot.className = 'rydr-pin-origin';
          dot.textContent = stepNum;
        } else if (item.kind === 'destination') {
          dot.className = 'rydr-pin-dest';
          dot.textContent = stepNum;
        } else {
          dot.className = 'rydr-pin-transfer';
          dot.textContent = stepNum;
          if (item.modeColor) {
            dot.style.borderColor = item.modeColor;
          }
        }
        if (item.isActive) {
          dot.style.transform = 'scale(1.16)';
          dot.style.boxShadow = '0 0 0 4px rgba(15, 157, 104, 0.32), 0 3px 10px rgba(0,0,0,0.35)';
        }

        if (item.kind === 'destination') {
          const lbl = document.createElement('div');
          lbl.className = 'rydr-pin-label';
          lbl.style.marginTop = '0px';
          lbl.style.marginBottom = '3px';
          lbl.textContent = item.label;
          wrap.appendChild(lbl);
          wrap.appendChild(dot);
        } else {
          wrap.appendChild(dot);
          if (item.kind === 'origin' || item.isActive) {
            const lbl = document.createElement('div');
            lbl.className = 'rydr-pin-label';
            lbl.textContent = item.label;
            wrap.appendChild(lbl);
          }
        }

        const popupHtml =
          `<div style="font-weight:800;margin-bottom:2px;color:#0F172A;">${escapeHtml(item.label)}</div>` +
          `<div style="color:#475569;font-size:11px;font-weight:600;">${escapeHtml(
            item.subtitle || item.roleLabel
          )}</div>`;
        const popup = new maplibregl.Popup({ offset: 18, closeButton: false }).setHTML(popupHtml);

        const anchor =
          item.kind === 'destination' ? 'bottom' : item.kind === 'transfer' ? 'center' : 'top';
        const mk = new maplibregl.Marker({ element: wrap, anchor })
          .setLngLat(item.lngLat)
          .setPopup(popup)
          .addTo(m);
        markersRef.current.push(mk);
      });

      // Live user location dot
      if (nextScene.userLocation) {
        if (!userMarkerRef.current) {
          const el = document.createElement('div');
          el.className = 'rydr-user-loc';
          el.innerHTML = '<div class="rydr-user-pulse"></div><div class="rydr-user-dot"></div>';
          userMarkerRef.current = new maplibregl.Marker({ element: el, anchor: 'center' })
            .setLngLat(nextScene.userLocation.lngLat)
            .addTo(m);
        } else {
          userMarkerRef.current.setLngLat(nextScene.userLocation.lngLat);
        }
      } else if (userMarkerRef.current) {
        userMarkerRef.current.remove();
        userMarkerRef.current = null;
      }

      if (shouldFit && nextScene.bounds) {
        fitSceneBounds(nextScene.bounds);
      }
    };

    useImperativeHandle(ref, () => ({
      renderJourneys: (newJourneys: JourneyObject[]) => {
        setImpJourneys(newJourneys);
      },
      highlightJourney: (journeyId: string) => {
        setImpSelectedId(journeyId);
      },
      fitJourneyBounds: (journeyId?: string) => {
        if (journeyId) {
          setImpSelectedId(journeyId);
        }
        fitSceneBounds();
      },
      recenterToUser: () => {
        const m = mapRef.current;
        const userLngLat = sceneRef.current?.userLocation?.lngLat;
        if (m && userLngLat) {
          m.easeTo({ center: userLngLat, zoom: Math.max(m.getZoom(), 14.5), duration: 450 });
        }
      },
      zoomIn: () => {
        mapRef.current?.zoomIn({ duration: 220 });
      },
      zoomOut: () => {
        mapRef.current?.zoomOut({ duration: 220 });
      },
      clear: () => {
        setImpJourneys([]);
        setImpSelectedId(null);
      },
    }));

    // Mount MapLibre GL JS instance once after verifying WebGL and pre-caching the Web Worker
    useEffect(() => {
      ensureWebMarkerCss();
      const container = containerRef.current;
      if (!container) return;

      let cancelled = false;
      let m: maplibregl.Map | null = null;
      let ro: ResizeObserver | null = null;
      let rafId: number | null = null;
      let loadWatchdog: ReturnType<typeof setTimeout> | null = null;
      let canvasEl: HTMLCanvasElement | null = null;

      const handleContextLost = (ev: Event) => {
        ev.preventDefault();
        if (!cancelled) {
          setMapError('WebGL rendering context was interrupted. Tap Retry Map to restore.');
          onMapErrorRef.current?.('WebGL context lost');
        }
      };

      const handleContextRestored = () => {
        if (!cancelled && m) {
          setMapError(null);
          try {
            m.resize();
            m.triggerRepaint();
          } catch {
            // ignore transient restore errors
          }
        }
      };

      const handleWindowResize = () => {
        if (!cancelled && m) {
          try {
            m.resize();
          } catch {
            // ignore
          }
        }
      };

      setMapError(null);
      setIsLoaded(false);
      styleReadyRef.current = false;
      appliedThemeRef.current = resolvedTheme;

      const initMap = async () => {
        if (!detectWebGLSupport()) {
          const msg = 'WebGL is unavailable in this browser. Enable hardware acceleration to view the Lagos map.';
          if (!cancelled) {
            setMapError(msg);
            onMapErrorRef.current?.(msg);
          }
          return;
        }

        // Load `/maplibre-gl-worker.mjs` once into a validated same-origin Blob URL so workers
        // never hang on repeated uncached Metro HTTP requests.
        try {
          const workerBlobUrl = await ensureMapLibreWebWorker(MAPLIBRE_WEB_WORKER_PATH);
          if (cancelled) return;
          if (typeof maplibregl.setWorkerCount === 'function') {
            const currentCount =
              typeof maplibregl.getWorkerCount === 'function' ? maplibregl.getWorkerCount() : 2;
            maplibregl.setWorkerCount(Math.min(Math.max(currentCount, 1), 2));
          }
          if (typeof maplibregl.setWorkerUrl === 'function') {
            maplibregl.setWorkerUrl(workerBlobUrl);
          }
        } catch (err: any) {
          if (cancelled) return;
          const msg =
            err?.message || 'Unable to load the MapLibre map worker script. Tap Retry Map.';
          setMapError(msg);
          onMapErrorRef.current?.(msg);
          return;
        }

        if (cancelled) return;

        try {
          m = new maplibregl.Map({
            container,
            style: getOpenFreeMapStyleUrl(appliedThemeRef.current),
            center: LAGOS_DEFAULT_CENTER,
            zoom: LAGOS_DEFAULT_ZOOM,
            attributionControl: { compact: true },
            dragRotate: false,
            pitchWithRotate: false,
          });
        } catch (err: any) {
          const msg = err?.message || 'WebGL is unavailable in this browser.';
          if (!cancelled) {
            setMapError(msg);
            onMapErrorRef.current?.(msg);
          }
          return;
        }

        mapRef.current = m;
        canvasEl = m.getCanvas();
        canvasEl.addEventListener('webglcontextlost', handleContextLost, false);
        canvasEl.addEventListener('webglcontextrestored', handleContextRestored, false);

        loadWatchdog = setTimeout(() => {
          if (!cancelled && !styleReadyRef.current) {
            const msg = 'Lagos map tiles are taking longer than expected to load. Check your network and retry.';
            setMapError(msg);
            onMapErrorRef.current?.(msg);
          }
        }, 15000);

        const clearWatchdog = () => {
          if (loadWatchdog) {
            clearTimeout(loadWatchdog);
            loadWatchdog = null;
          }
        };

        m.on('style.load', () => {
          if (cancelled || !m) return;
          clearWatchdog();
          styleReadyRef.current = true;
          setMapError(null);
          ensureLayers(m, appliedThemeRef.current);
          if (sceneRef.current) {
            applySceneToMap(m, sceneRef.current, true);
            lastFittedJourneyRef.current = sceneRef.current.selectedJourneyId;
          }
          try {
            m.resize();
          } catch {
            // ignore
          }
        });

        m.on('load', () => {
          if (cancelled || !m) return;
          clearWatchdog();
          styleReadyRef.current = true;
          setIsLoaded(true);
          setMapError(null);
          ensureLayers(m, appliedThemeRef.current);
          if (sceneRef.current) {
            applySceneToMap(m, sceneRef.current, true);
            lastFittedJourneyRef.current = sceneRef.current.selectedJourneyId;
          }
          try {
            m.resize();
          } catch {
            // ignore
          }
          onMapReadyRef.current?.();
        });

        m.on('dragstart', () => {
          onUserMapInteractRef.current?.();
        });
        m.on('zoomstart', (ev: any) => {
          if (ev?.originalEvent) {
            onUserMapInteractRef.current?.();
          }
        });

        m.on('error', (ev) => {
          if (cancelled) return;
          const msg = ev?.error?.message;
          if (!msg) return;
          onMapErrorRef.current?.(msg);
          if (/worker failed to load|webgl|failed to fetch.*style/i.test(msg)) {
            clearWatchdog();
            setMapError(msg);
          }
        });

        if (typeof ResizeObserver !== 'undefined') {
          ro = new ResizeObserver(() => {
            if (cancelled || !m) return;
            try {
              m.resize();
            } catch {
              // ignore
            }
          });
          ro.observe(container);
        }

        if (typeof window !== 'undefined') {
          window.addEventListener('resize', handleWindowResize);
          rafId = window.requestAnimationFrame(() => {
            if (!cancelled && m) {
              try {
                m.resize();
              } catch {
                // ignore
              }
            }
          });
        }
      };

      initMap();

      return () => {
        cancelled = true;
        if (loadWatchdog) {
          clearTimeout(loadWatchdog);
          loadWatchdog = null;
        }
        if (rafId !== null && typeof window !== 'undefined') {
          window.cancelAnimationFrame(rafId);
        }
        if (typeof window !== 'undefined') {
          window.removeEventListener('resize', handleWindowResize);
        }
        if (canvasEl) {
          canvasEl.removeEventListener('webglcontextlost', handleContextLost, false);
          canvasEl.removeEventListener('webglcontextrestored', handleContextRestored, false);
        }
        ro?.disconnect();
        markersRef.current.forEach((mk) => mk.remove());
        markersRef.current = [];
        userMarkerRef.current?.remove();
        userMarkerRef.current = null;
        styleReadyRef.current = false;
        if (m) {
          try {
            m.remove();
          } catch {
            // ignore
          }
        }
        mapRef.current = null;
      };
    }, [reloadKey]);

    // Resize WebGL viewport cleanly when sheet snap padding changes
    useEffect(() => {
      const m = mapRef.current;
      if (!m || !styleReadyRef.current) return;
      try {
        m.resize();
      } catch {
        // ignore
      }
    }, [padding.top, padding.right, padding.bottom, padding.left]);

    // Keep OpenFreeMap Liberty basemap consistent across light and dark app themes
    // (UI controls and overlays adapt to app theme, while geographic map stays Liberty)
    useEffect(() => {
      appliedThemeRef.current = resolvedTheme;
    }, [resolvedTheme]);

    // Follow passenger GPS smoothly only when followUser is explicitly enabled
    useEffect(() => {
      const m = mapRef.current;
      const userLngLat = scene.userLocation?.lngLat;
      if (!m || !styleReadyRef.current || !followUserRef.current || !userLngLat) return;
      try {
        m.easeTo({
          center: userLngLat,
          zoom: Math.max(m.getZoom(), 14.2),
          duration: 500,
        });
      } catch {
        // ignore
      }
    }, [scene.userLocation?.lngLat?.[0], scene.userLocation?.lngLat?.[1], followUser]);

    // Sync scene updates (selected journey, legs, markers, GPS)
    useEffect(() => {
      const m = mapRef.current;
      if (!m || !styleReadyRef.current) return;
      const journeyChanged = scene.selectedJourneyId !== lastFittedJourneyRef.current;
      applySceneToMap(m, scene, journeyChanged);
      if (journeyChanged) {
        lastFittedJourneyRef.current = scene.selectedJourneyId;
      }
    }, [scene]);

    return (
      <View
        style={[styles.container, { backgroundColor: theme.colors.mapBg }]}
        accessibilityLabel={
          scene.selectedJourneyId
            ? 'Interactive Lagos transit map showing selected journey'
            : 'Interactive Lagos transit map'
        }
      >
        <div
          ref={containerRef}
          style={{ width: '100%', height: '100%', position: 'relative' }}
        />

        {!isLoaded && !mapError && (
          <View
            pointerEvents="none"
            style={[styles.loadingOverlay, { backgroundColor: 'transparent' }]}
          >
            <View
              style={[
                styles.loadingPill,
                { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
              ]}
            >
              <ActivityIndicator size="small" color={theme.colors.primary} />
              <Text style={[styles.loadingText, { color: theme.colors.textSecondary }]}>
                Loading Lagos street map...
              </Text>
            </View>
          </View>
        )}

        {mapError && (
          <View style={[styles.errorOverlay, { backgroundColor: theme.colors.surface }]}>
            <Text style={[styles.errorTitle, { color: theme.colors.text }]}>
              Map Display Unavailable
            </Text>
            <Text style={[styles.errorBody, { color: theme.colors.textSecondary }]}>
              {mapError}
            </Text>
            <TouchableOpacity
              onPress={() => setReloadKey((k) => k + 1)}
              style={[styles.retryBtn, { backgroundColor: theme.colors.primary }]}
            >
              <Text style={[styles.retryText, { color: theme.colors.textOnPrimary }]}>
                Retry Map
              </Text>
            </TouchableOpacity>
          </View>
        )}
      </View>
    );
  }
);

const styles = StyleSheet.create({
  container: {
    flex: 1,
    width: '100%',
    height: '100%',
    overflow: 'hidden',
    position: 'relative',
  },
  errorOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
    gap: 8,
  },
  loadingOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    justifyContent: 'center',
    alignItems: 'center',
    paddingBottom: 120,
  },
  loadingPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  loadingText: {
    fontSize: 12,
    fontWeight: '700',
  },
  errorTitle: {
    fontSize: 16,
    fontWeight: '800',
  },
  errorBody: {
    fontSize: 13,
    textAlign: 'center',
  },
  retryBtn: {
    marginTop: 8,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 10,
  },
  retryText: {
    fontSize: 13,
    fontWeight: '700',
  },
});
