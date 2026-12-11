import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ActivityIndicator } from 'react-native';
import { WebView, WebViewMessageEvent } from 'react-native-webview';
import { JourneyObject } from '../../types/routing';
import { useAppTheme } from '../ThemeProvider';
import {
  JourneyMapAdapterRef,
  JourneyMapProps,
  MapPadding,
  buildJourneyMapScene,
} from './mapTypes';
import { getOpenFreeMapStyleUrl } from './mapStyles';
import { buildJourneyMapHtml } from './mapHtmlTemplate';
import {
  HostToMapMessage,
  parseMapMessage,
  serializeHostMessage,
} from './mapWebViewBridge';

/**
 * Native (Android & iOS) MapLibre GL JS renderer hosted inside `react-native-webview`.
 * Preserves Expo SDK 57 + Expo Go compatibility and zero-API-key OpenFreeMap vector tiles.
 */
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

    const webViewRef = useRef<WebView | null>(null);
    const bridgeReadyRef = useRef(false);
    const queuedMessagesRef = useRef<HostToMapMessage[]>([]);
    const initialThemeRef = useRef(resolvedTheme);
    const lastThemeSentRef = useRef(resolvedTheme);
    const lastFittedJourneyRef = useRef<string | null>(null);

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

    // Keep initial HTML stable across theme/scene changes; push updates over the bridge
    const htmlSource = useMemo(
      () => buildJourneyMapHtml(initialThemeRef.current),
      [reloadKey]
    );

    const deliverMessage = useCallback((message: HostToMapMessage) => {
      const serialized = serializeHostMessage(message);
      if (!bridgeReadyRef.current || !webViewRef.current) {
        // Keep only the latest SET_SCENE in queue so we never replay stale snapshots
        if (message.type === 'SET_SCENE') {
          queuedMessagesRef.current = queuedMessagesRef.current.filter(
            (m) => m.type !== 'SET_SCENE'
          );
        }
        queuedMessagesRef.current.push(message);
        return;
      }
      const js = `window.__rydrReceiveMessage && window.__rydrReceiveMessage(${JSON.stringify(
        serialized
      )}); true;`;
      webViewRef.current.injectJavaScript(js);
    }, []);

    const flushQueue = useCallback(() => {
      if (!bridgeReadyRef.current || !webViewRef.current) return;
      const pending = queuedMessagesRef.current.splice(0);
      for (const msg of pending) {
        const serialized = serializeHostMessage(msg);
        webViewRef.current.injectJavaScript(
          `window.__rydrReceiveMessage && window.__rydrReceiveMessage(${JSON.stringify(
            serialized
          )}); true;`
        );
      }
    }, []);

    useImperativeHandle(
      ref,
      () => ({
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
          deliverMessage({
            type: 'FIT_BOUNDS',
            bounds: scene.bounds,
            padding,
          });
        },
        recenterToUser: () => {
          deliverMessage({
            type: 'RECENTER_USER',
            lngLat: scene.userLocation?.lngLat ?? null,
          });
        },
        zoomIn: () => {
          deliverMessage({ type: 'ZOOM_IN' });
        },
        zoomOut: () => {
          deliverMessage({ type: 'ZOOM_OUT' });
        },
        clear: () => {
          setImpJourneys([]);
          setImpSelectedId(null);
        },
      }),
      [deliverMessage, padding, scene.bounds, scene.userLocation?.lngLat]
    );

    // Keep OpenFreeMap Liberty basemap consistent across light & dark app themes
    useEffect(() => {
      lastThemeSentRef.current = resolvedTheme;
    }, [resolvedTheme]);

    useEffect(() => {
      if (followUser && scene.userLocation?.lngLat) {
        deliverMessage({
          type: 'RECENTER_USER',
          lngLat: scene.userLocation.lngLat,
        });
      }
    }, [followUser, scene.userLocation?.lngLat?.[0], scene.userLocation?.lngLat?.[1], deliverMessage]);

    useEffect(() => {
      const journeyChanged = scene.selectedJourneyId !== lastFittedJourneyRef.current;
      deliverMessage({
        type: 'SET_SCENE',
        scene,
        fitBounds: journeyChanged,
        padding,
      });
      if (journeyChanged) {
        lastFittedJourneyRef.current = scene.selectedJourneyId;
      }
    }, [scene, padding, deliverMessage]);

    const handleWebViewMessage = useCallback(
      (event: WebViewMessageEvent) => {
        const parsed = parseMapMessage(event.nativeEvent.data);
        if (!parsed) return;
        switch (parsed.type) {
          case 'BRIDGE_READY':
            bridgeReadyRef.current = true;
            flushQueue();
            break;
          case 'MAP_LOADED':
            bridgeReadyRef.current = true;
            setIsLoaded(true);
            setMapError(null);
            flushQueue();
            deliverMessage({ type: 'SET_SCENE', scene, fitBounds: true, padding });
            onMapReady?.();
            break;
          case 'SELECT_JOURNEY':
            onSelectJourney?.(parsed.journeyId);
            break;
          case 'USER_MAP_INTERACT':
            onUserMapInteract?.();
            break;
          case 'MAP_ERROR':
            setMapError(parsed.message);
            onMapError?.(parsed.message);
            break;
          default:
            break;
        }
      },
      [deliverMessage, flushQueue, onMapError, onMapReady, onSelectJourney, onUserMapInteract, padding, scene]
    );

    const handleRetry = useCallback(() => {
      bridgeReadyRef.current = false;
      setIsLoaded(false);
      setMapError(null);
      initialThemeRef.current = resolvedTheme;
      lastThemeSentRef.current = resolvedTheme;
      setReloadKey((k) => k + 1);
    }, [resolvedTheme]);

    // Surface an actionable error if the WebView map fails to initialize within 15 seconds
    useEffect(() => {
      if (isLoaded || mapError) return;
      const watchdog = setTimeout(() => {
        if (!bridgeReadyRef.current) {
          const msg = 'Lagos map took too long to load. Check your connection and tap Retry Map.';
          setMapError(msg);
          onMapError?.(msg);
        }
      }, 15000);
      return () => clearTimeout(watchdog);
    }, [isLoaded, mapError, reloadKey, onMapError]);

    return (
      <View
        style={[styles.container, { backgroundColor: theme.colors.mapBg }]}
        onLayout={() => {
          if (bridgeReadyRef.current) {
            deliverMessage({ type: 'RESIZE' });
          }
        }}
      >
        <WebView
          key={reloadKey}
          ref={webViewRef}
          source={{ html: htmlSource, baseUrl: 'https://tiles.openfreemap.org' }}
          originWhitelist={['*']}
          javaScriptEnabled
          domStorageEnabled
          mixedContentMode="compatibility"
          allowsInlineMediaPlayback
          scrollEnabled={false}
          bounces={false}
          overScrollMode="never"
          setBuiltInZoomControls={false}
          setDisplayZoomControls={false}
          onMessage={handleWebViewMessage}
          onContentProcessDidTerminate={handleRetry}
          onRenderProcessGone={() => {
            handleRetry();
          }}
          onError={(syntheticEvent) => {
            const msg = syntheticEvent.nativeEvent?.description || 'Unable to render Lagos map.';
            setMapError(msg);
            onMapError?.(msg);
          }}
          style={styles.webview}
        />

        {!isLoaded && !mapError && (
          <View
            pointerEvents="none"
            style={[styles.loadingOverlay, { backgroundColor: theme.colors.mapBg }]}
          >
            <ActivityIndicator size="small" color={theme.colors.primary} />
            <Text style={[styles.loadingText, { color: theme.colors.textSecondary }]}>
              Loading Lagos street map...
            </Text>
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
              onPress={handleRetry}
              style={[styles.retryBtn, { backgroundColor: theme.colors.primary }]}
              accessibilityRole="button"
              accessibilityLabel="Retry loading map"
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
  webview: {
    flex: 1,
    backgroundColor: 'transparent',
  },
  loadingOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 8,
  },
  loadingText: {
    fontSize: 12,
    fontWeight: '600',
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
