import React, { useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator, TouchableOpacity } from 'react-native';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useAppTheme } from '../ThemeProvider';
import {
  LAGOS_DEFAULT_CENTER,
  MAPLIBRE_WEB_WORKER_PATH,
  OPENFREEMAP_LIBERTY_STYLE_URL,
} from './mapStyles';
import { detectWebGLSupport, ensureMapLibreWebWorker } from './webWorkerLoader';

export interface MapPinPickerCanvasProps {
  latitude: number;
  longitude: number;
  pinColor?: string;
  onPinChange: (latitude: number, longitude: number) => void;
}

export const MapPinPickerCanvas: React.FC<MapPinPickerCanvasProps> = ({
  latitude,
  longitude,
  pinColor = '#0F9D68',
  onPinChange,
}) => {
  const { theme } = useAppTheme();
  const containerRef = useRef<any>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
  const onPinChangeRef = useRef(onPinChange);
  onPinChangeRef.current = onPinChange;

  const [isLoaded, setIsLoaded] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    let disposed = false;
    let rafId: number | null = null;

    const initMap = async () => {
      const container = containerRef.current as HTMLElement | null;
      if (!container) return;

      if (!detectWebGLSupport()) {
        setMapError('WebGL is unavailable in this browser. You can still confirm the selected coordinates below.');
        return;
      }

      setMapError(null);
      setIsLoaded(false);

      try {
        let workerUrl: string | null = null;
        try {
          workerUrl = await ensureMapLibreWebWorker(MAPLIBRE_WEB_WORKER_PATH);
        } catch {
          // One automatic retry handles transient cold-server aborts on first modal mount
          if (!disposed) {
            workerUrl = await ensureMapLibreWebWorker(MAPLIBRE_WEB_WORKER_PATH);
          }
        }
        if (disposed) return;
        const mlAny = maplibregl as any;
        if (workerUrl && typeof mlAny.setWorkerUrl === 'function') {
          mlAny.setWorkerUrl(workerUrl);
        }

        const initialLng = Number.isFinite(longitude) ? longitude : LAGOS_DEFAULT_CENTER[0];
        const initialLat = Number.isFinite(latitude) ? latitude : LAGOS_DEFAULT_CENTER[1];

        const map = new maplibregl.Map({
          container,
          style: OPENFREEMAP_LIBERTY_STYLE_URL,
          center: [initialLng, initialLat],
          zoom: 15.2,
          attributionControl: { compact: true },
        });
        mapRef.current = map;

        const pinEl = document.createElement('div');
        pinEl.style.width = '34px';
        pinEl.style.height = '34px';
        pinEl.style.borderRadius = '999px';
        pinEl.style.background = pinColor;
        pinEl.style.border = '4px solid #FFFFFF';
        pinEl.style.boxShadow = '0 4px 14px rgba(15, 23, 42, 0.35)';
        pinEl.style.cursor = 'grab';
        pinEl.style.display = 'flex';
        pinEl.style.alignItems = 'center';
        pinEl.style.justifyContent = 'center';
        pinEl.innerHTML =
          '<div style="width:10px;height:10px;border-radius:999px;background:#FFFFFF;"></div>';

        const marker = new maplibregl.Marker({ element: pinEl, draggable: true })
          .setLngLat([initialLng, initialLat])
          .addTo(map);
        markerRef.current = marker;

        marker.on('dragend', () => {
          const pos = marker.getLngLat();
          onPinChangeRef.current(pos.lat, pos.lng);
        });

        map.on('click', (ev) => {
          marker.setLngLat(ev.lngLat);
          onPinChangeRef.current(ev.lngLat.lat, ev.lngLat.lng);
        });

        map.on('load', () => {
          if (disposed) return;
          setIsLoaded(true);
          map.resize();
        });

        map.on('error', () => {
          if (disposed) return;
          // Non-fatal tile errors should not tear down an already loaded map
          if (!map.loaded()) {
            setMapError('Map tiles could not load right now. You can retry or confirm the coordinates below.');
          }
        });
      } catch {
        if (!disposed) {
          setMapError('Interactive map preview could not initialize. You can retry or confirm the coordinates below.');
        }
      }
    };

    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(() => {
        initMap();
      });
    } else {
      initMap();
    }

    return () => {
      disposed = true;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      markerRef.current?.remove();
      markerRef.current = null;
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, [retryToken]);

  // Sync external coordinate changes (e.g. reset / recenter) into marker & map camera
  useEffect(() => {
    const map = mapRef.current;
    const marker = markerRef.current;
    if (!map || !marker) return;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;

    const current = marker.getLngLat();
    const movedEnough =
      Math.abs(current.lat - latitude) > 0.00003 || Math.abs(current.lng - longitude) > 0.00003;
    if (movedEnough) {
      marker.setLngLat([longitude, latitude]);
      map.easeTo({ center: [longitude, latitude], duration: 300 });
    }
  }, [latitude, longitude]);

  const handleZoom = (delta: number) => {
    const map = mapRef.current;
    if (!map) return;
    map.easeTo({ zoom: map.getZoom() + delta, duration: 200 });
  };

  const handleRecenter = () => {
    const map = mapRef.current;
    if (!map) return;
    map.easeTo({ center: [longitude, latitude], zoom: Math.max(map.getZoom(), 15), duration: 260 });
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.mapBg }]}>
      <div
        ref={containerRef}
        style={{ width: '100%', height: '100%', position: 'relative' }}
        aria-label="Interactive Lagos location pin map"
      />

      {!isLoaded && !mapError && (
        <View style={[styles.overlayCenter, { backgroundColor: theme.colors.mapBg }]}>
          <ActivityIndicator size="large" color={theme.colors.primary} />
          <Text style={[styles.statusText, { color: theme.colors.textSecondary }]}>
            Loading Lagos map...
          </Text>
        </View>
      )}

      {mapError && (
        <View style={[styles.overlayCenter, { backgroundColor: theme.colors.surfaceSubtle }]}>
          <Text style={[styles.statusText, { color: theme.colors.textSecondary }]}>{mapError}</Text>
          <TouchableOpacity
            onPress={() => setRetryToken((t) => t + 1)}
            style={[
              styles.retryMapBtn,
              { backgroundColor: theme.colors.surface, borderColor: theme.colors.primary },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Retry loading map preview"
          >
            <Text style={[styles.retryMapText, { color: theme.colors.primary }]}>Retry map</Text>
          </TouchableOpacity>
        </View>
      )}

      {!mapError && (
        <View style={styles.controls}>
          <TouchableOpacity
            onPress={() => handleZoom(1)}
            style={[styles.ctrlBtn, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}
            accessibilityRole="button"
            accessibilityLabel="Zoom in map"
          >
            <Text style={[styles.ctrlText, { color: theme.colors.text }]}>+</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => handleZoom(-1)}
            style={[styles.ctrlBtn, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}
            accessibilityRole="button"
            accessibilityLabel="Zoom out map"
          >
            <Text style={[styles.ctrlText, { color: theme.colors.text }]}>−</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={handleRecenter}
            style={[styles.ctrlBtn, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}
            accessibilityRole="button"
            accessibilityLabel="Center map on pin"
          >
            <Text style={[styles.recenterText, { color: theme.colors.primary }]}>Pin</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, position: 'relative', overflow: 'hidden' },
  overlayCenter: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
    gap: 10,
  },
  statusText: { fontSize: 13, textAlign: 'center', lineHeight: 19 },
  controls: {
    position: 'absolute',
    right: 12,
    bottom: 34,
    gap: 8,
  },
  ctrlBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  ctrlText: { fontSize: 20, fontWeight: '700' },
  recenterText: { fontSize: 11, fontWeight: '800' },
  retryMapBtn: {
    marginTop: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  retryMapText: { fontSize: 13, fontWeight: '700' },
});
