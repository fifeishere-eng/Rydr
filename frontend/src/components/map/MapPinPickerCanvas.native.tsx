import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator } from 'react-native';
import { WebView, WebViewMessageEvent } from 'react-native-webview';
import { useAppTheme } from '../ThemeProvider';
import {
  MAPLIBRE_CDN_CSS,
  MAPLIBRE_CDN_CSS_FALLBACK,
  MAPLIBRE_CDN_JS,
  MAPLIBRE_CDN_JS_FALLBACK,
  OPENFREEMAP_LIBERTY_STYLE_URL,
} from './mapStyles';

export interface MapPinPickerCanvasProps {
  latitude: number;
  longitude: number;
  pinColor?: string;
  onPinChange: (latitude: number, longitude: number) => void;
}

function buildPinPickerHtml(lat: number, lng: number, pinColor: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
<link rel="stylesheet" href="${MAPLIBRE_CDN_CSS}" onerror="this.href='${MAPLIBRE_CDN_CSS_FALLBACK}'" />
<style>
  html, body, #map { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }
  .rydr-pick-pin {
    width: 34px; height: 34px; border-radius: 999px;
    background: ${pinColor}; border: 4px solid #fff;
    box-shadow: 0 4px 14px rgba(15,23,42,0.35);
    display: flex; align-items: center; justify-content: center;
  }
  .rydr-pick-pin::after {
    content: ""; width: 10px; height: 10px; border-radius: 999px; background: #fff;
  }
</style>
</head>
<body>
<div id="map"></div>
<script src="${MAPLIBRE_CDN_JS}" onerror="var s=document.createElement('script');s.src='${MAPLIBRE_CDN_JS_FALLBACK}';s.onload=boot;document.head.appendChild(s);"></script>
<script>
function post(msg) {
  if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
    window.ReactNativeWebView.postMessage(JSON.stringify(msg));
  }
}
function boot() {
  if (!window.maplibregl) { post({ type: 'ERROR' }); return; }
  var map = new maplibregl.Map({
    container: 'map',
    style: '${OPENFREEMAP_LIBERTY_STYLE_URL}',
    center: [${lng}, ${lat}],
    zoom: 15.2
  });
  var el = document.createElement('div');
  el.className = 'rydr-pick-pin';
  var marker = new maplibregl.Marker({ element: el, draggable: true })
    .setLngLat([${lng}, ${lat}])
    .addTo(map);
  marker.on('dragend', function() {
    var p = marker.getLngLat();
    post({ type: 'PIN', lat: p.lat, lng: p.lng });
  });
  map.on('click', function(ev) {
    marker.setLngLat(ev.lngLat);
    post({ type: 'PIN', lat: ev.lngLat.lat, lng: ev.lngLat.lng });
  });
  map.on('load', function() { post({ type: 'READY' }); });
  window.__setRydrPin = function(nextLat, nextLng) {
    marker.setLngLat([nextLng, nextLat]);
    map.easeTo({ center: [nextLng, nextLat], duration: 280 });
  };
}
if (window.maplibregl) { boot(); }
</script>
</body>
</html>`;
}

export const MapPinPickerCanvas: React.FC<MapPinPickerCanvasProps> = ({
  latitude,
  longitude,
  pinColor = '#0F9D68',
  onPinChange,
}) => {
  const { theme } = useAppTheme();
  const webViewRef = useRef<WebView | null>(null);
  const initialCoordsRef = useRef({ latitude, longitude, pinColor });
  const [isReady, setIsReady] = useState(false);
  const [hasError, setHasError] = useState(false);

  const html = useMemo(
    () =>
      buildPinPickerHtml(
        initialCoordsRef.current.latitude,
        initialCoordsRef.current.longitude,
        initialCoordsRef.current.pinColor
      ),
    []
  );

  useEffect(() => {
    if (!isReady || !webViewRef.current) return;
    webViewRef.current.injectJavaScript(
      `window.__setRydrPin && window.__setRydrPin(${latitude}, ${longitude}); true;`
    );
  }, [latitude, longitude, isReady]);

  const handleMessage = (event: WebViewMessageEvent) => {
    try {
      const msg = JSON.parse(event.nativeEvent.data);
      if (msg.type === 'READY') {
        setIsReady(true);
      } else if (msg.type === 'PIN' && typeof msg.lat === 'number' && typeof msg.lng === 'number') {
        onPinChange(msg.lat, msg.lng);
      } else if (msg.type === 'ERROR') {
        setHasError(true);
      }
    } catch {
      // Ignore malformed bridge messages
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.mapBg }]}>
      <WebView
        ref={webViewRef}
        source={{ html, baseUrl: 'https://tiles.openfreemap.org' }}
        originWhitelist={['*']}
        javaScriptEnabled
        domStorageEnabled
        onMessage={handleMessage}
        onError={() => setHasError(true)}
        style={styles.webview}
      />
      {!isReady && !hasError && (
        <View style={[styles.overlay, { backgroundColor: theme.colors.mapBg }]}>
          <ActivityIndicator size="large" color={theme.colors.primary} />
          <Text style={[styles.label, { color: theme.colors.textSecondary }]}>
            Loading Lagos map...
          </Text>
        </View>
      )}
      {hasError && (
        <View style={[styles.overlay, { backgroundColor: theme.colors.surfaceSubtle }]}>
          <Text style={[styles.label, { color: theme.colors.textSecondary }]}>
            Map preview is unavailable right now. You can still confirm the coordinates below.
          </Text>
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, position: 'relative' },
  webview: { flex: 1, backgroundColor: 'transparent' },
  overlay: {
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
  label: { fontSize: 13, textAlign: 'center', lineHeight: 19 },
});
