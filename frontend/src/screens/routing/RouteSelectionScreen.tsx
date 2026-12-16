import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  ActivityIndicator,
  TouchableOpacity,
  Alert,
  SafeAreaView,
  PanResponder,
  useWindowDimensions,
  Platform,
} from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import * as Location from 'expo-location';
import { RoutingRepository } from '../../repositories/RoutingRepository';
import {
  DepartureTimeMode,
  JourneyObject,
  RouteFailureReason,
  RoutingPreferences,
} from '../../types/routing';
import { RouteCardViewModelMapper, RouteCardViewModel } from '../../viewmodels/RouteCardViewModel';
import { RouteCard } from '../../components/routing/RouteCard';
import {
  DepartureTimeModal,
  DepartureTimeSelection,
} from '../../components/routing/DepartureTimeModal';
import { MapPinPickerModal } from '../../components/map/MapPinPickerModal';
import type { SearchResult } from '../../store/useSearchStore';
import { usePlannerStore } from '../../store/usePlannerStore';
import {
  normalizeSearchResult,
  resolveInitialOriginForRouting,
  searchResultToPlannerLocation,
} from '../../utils/locationSearch';
import {
  JourneyMapAdapter,
  JourneyMapAdapterRef,
} from '../../components/map/JourneyMapAdapter';
import { buildJourneyMapScene } from '../../components/map/mapTypes';
import { AnalyticsTracker } from '../../utils/analytics';
import { JourneyLifecycleManager } from '../../services/lifecycle/JourneyLifecycleManager';
import { LocationData } from '../../services/navigation/LocationTrackingProvider';
import { useAppTheme } from '../../components/ThemeProvider';
import { useAppViewport } from '../../components/layout/AppViewport';
import {
  buildRouteRequestKey,
  classifyRoutingRequestError,
  computeNextServiceWindow,
  formatDepartureChipLabel,
  formatDepartureSummary,
  formatLagosIsoTimestamp,
  getLagosClockParts,
} from '../../utils/departureTime';

type UIState = 'LOADING' | 'LOADED' | 'EMPTY' | 'ERROR';
type SortFilter = 'recommended' | 'fastest' | 'cheapest' | 'least_walk';
type SheetSnap = 'collapsed' | 'balanced' | 'expanded';

export const RouteSelectionScreen: React.FC = () => {
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const { theme } = useAppTheme();
  const { frameHeight } = useAppViewport();
  const { height: rawWindowHeight } = useWindowDimensions();
  const windowHeight = frameHeight > 0 ? frameHeight : rawWindowHeight;

  const rawOrigin = route?.params?.origin;
  const originSource: 'gps' | 'manual' | 'cached' | null = route?.params?.originSource ?? null;
  const passengerStartCoords: { latitude: number; longitude: number } | null =
    route?.params?.passengerStartCoords ?? null;
  const resolvedInitialOrigin = resolveInitialOriginForRouting({
    rawOrigin,
    originSource,
    passengerStartCoords,
  });
  const initialOriginStopId: string | null = resolvedInitialOrigin.stopId;
  const initialOriginName: string = resolvedInitialOrigin.name;
  const initialOriginLat: number = resolvedInitialOrigin.lat;
  const initialOriginLng: number = resolvedInitialOrigin.lng;

  const hasDestCoords =
    typeof route?.params?.destinationLat === 'number' &&
    typeof route?.params?.destinationLng === 'number';
  const initialDestinationId: string | null =
    route?.params?.destinationId !== undefined
      ? route.params.destinationId
      : hasDestCoords
        ? null
        : 'lag-vi';
  const initialDestinationName: string =
    route?.params?.destinationName ?? 'Victoria Island (Adeola Odeku)';
  const initialDestinationLat: number | null =
    route?.params?.destinationLat !== undefined ? route.params.destinationLat : 6.4281;
  const initialDestinationLng: number | null =
    route?.params?.destinationLng !== undefined ? route.params.destinationLng : 3.4219;

  const {
    origin: plannerOrigin,
    destination: plannerDestination,
    setOriginLocation,
    setDestinationLocation,
  } = usePlannerStore();

  const [originOverride, setOriginOverride] = useState<{
    stopId: string | null;
    name: string;
    lat: number;
    lng: number;
  } | null>(null);
  const [destOverride, setDestOverride] = useState<{
    id: string | null;
    name: string;
    lat: number;
    lng: number;
  } | null>(null);
  const [pinAdjustRole, setPinAdjustRole] = useState<'origin' | 'destination' | null>(null);

  const originStopId = originOverride ? originOverride.stopId : initialOriginStopId;
  const originName = originOverride ? originOverride.name : initialOriginName;
  const originLat = originOverride ? originOverride.lat : initialOriginLat;
  const originLng = originOverride ? originOverride.lng : initialOriginLng;
  const destinationId = destOverride ? destOverride.id : initialDestinationId;
  const destinationName = destOverride ? destOverride.name : initialDestinationName;
  const destinationLat = destOverride ? destOverride.lat : initialDestinationLat;
  const destinationLng = destOverride ? destOverride.lng : initialDestinationLng;

  const handleConfirmPinAdjustment = useCallback(
    (confirmed: SearchResult) => {
      const normalized = normalizeSearchResult(confirmed);
      const plannerLoc = searchResultToPlannerLocation(normalized, 'map_pin');
      lastCompletedKeyRef.current = null;

      if (pinAdjustRole === 'origin') {
        setOriginOverride({
          stopId: plannerLoc.isTransitStop ? plannerLoc.busStopId : null,
          name: plannerLoc.name,
          lat: plannerLoc.latitude,
          lng: plannerLoc.longitude,
        });
        setOriginLocation(plannerLoc);
      } else if (pinAdjustRole === 'destination') {
        setDestOverride({
          id: plannerLoc.isTransitStop ? plannerLoc.busStopId : null,
          name: plannerLoc.name,
          lat: plannerLoc.latitude,
          lng: plannerLoc.longitude,
        });
        setDestinationLocation(plannerLoc);
      }
      setPinAdjustRole(null);
    },
    [pinAdjustRole, setOriginLocation, setDestinationLocation]
  );

  const pinAdjustSeed: SearchResult | null = useMemo(() => {
    if (pinAdjustRole === 'origin') {
      const preservedPrec =
        originStopId
          ? 'bus_stop'
          : plannerOrigin &&
              Math.abs(plannerOrigin.latitude - originLat) < 0.0005 &&
              Math.abs(plannerOrigin.longitude - originLng) < 0.0005
            ? plannerOrigin.precision
            : 'manual_pin';
      const preservedCat =
        originStopId
          ? 'bus_stop'
          : preservedPrec === 'manual_pin'
            ? 'manual_pin'
            : plannerOrigin?.category || 'place';
      return normalizeSearchResult({
        id: originStopId || `pin:${originLat.toFixed(5)},${originLng.toFixed(5)}`,
        name: originName,
        type: originStopId ? 'Bus Stop' : preservedPrec === 'manual_pin' ? 'Map pin' : 'Location',
        subtitle: 'Drag the pin on the map to adjust your starting point',
        latitude: originLat,
        longitude: originLng,
        category: preservedCat,
        precision: preservedPrec,
        is_exact: Boolean(originStopId || plannerOrigin?.isExact),
        is_transit_stop: Boolean(originStopId),
        bus_stop_id: originStopId,
      });
    }
    if (pinAdjustRole === 'destination') {
      const lat = destinationLat ?? 6.5244;
      const lng = destinationLng ?? 3.3792;
      const preservedPrec =
        destinationId
          ? 'bus_stop'
          : plannerDestination &&
              Math.abs(plannerDestination.latitude - lat) < 0.0005 &&
              Math.abs(plannerDestination.longitude - lng) < 0.0005
            ? plannerDestination.precision
            : 'manual_pin';
      const preservedCat =
        destinationId
          ? 'bus_stop'
          : preservedPrec === 'manual_pin'
            ? 'manual_pin'
            : plannerDestination?.category || 'place';
      return normalizeSearchResult({
        id: destinationId || `pin:${lat.toFixed(5)},${lng.toFixed(5)}`,
        name: destinationName,
        type: destinationId ? 'Bus Stop' : preservedPrec === 'manual_pin' ? 'Map pin' : 'Location',
        subtitle: 'Drag the pin on the map to correct your destination',
        latitude: lat,
        longitude: lng,
        category: preservedCat,
        precision: preservedPrec,
        is_exact: Boolean(destinationId || plannerDestination?.isExact),
        is_transit_stop: Boolean(destinationId),
        bus_stop_id: destinationId,
      });
    }
    return null;
  }, [
    pinAdjustRole,
    originStopId,
    originName,
    originLat,
    originLng,
    destinationId,
    destinationName,
    destinationLat,
    destinationLng,
    plannerOrigin,
    plannerDestination,
  ]);

  const [uiState, setUiState] = useState<UIState>('LOADING');
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [failureReason, setFailureReason] = useState<RouteFailureReason | null>(null);
  const [serviceWindowHint, setServiceWindowHint] = useState<string | null>(null);
  const [nextServiceIso, setNextServiceIso] = useState<string | null>(null);
  const [dataSource, setDataSource] = useState<'live_graph' | 'demo_preview' | 'unavailable'>(
    'live_graph'
  );
  const [candidateJourneys, setCandidateJourneys] = useState<JourneyObject[]>([]);
  const [selectedJourneyId, setSelectedJourneyId] = useState<string | null>(null);
  const [departureMode, setDepartureMode] = useState<DepartureTimeMode>('now');
  const [departureTime, setDepartureTime] = useState<Date>(() => new Date());
  const [timeModalVisible, setTimeModalVisible] = useState<boolean>(false);
  const [activeFilter, setActiveFilter] = useState<SortFilter>('recommended');
  const [sheetSnap, setSheetSnap] = useState<SheetSnap>('balanced');
  const [liveLocation, setLiveLocation] = useState<LocationData | null>(null);

  const mapRef = useRef<JourneyMapAdapterRef>(null);
  const repository = useMemo(() => new RoutingRepository(), []);
  const abortControllerRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef<number>(0);
  const inFlightKeyRef = useRef<string | null>(null);
  const lastCompletedKeyRef = useRef<string | null>(null);

  // Opportunistically read current location if permission is already granted (never prompts intrusively)
  useEffect(() => {
    let active = true;
    const syncCurrentGps = async () => {
      try {
        if (Platform.OS === 'web') {
          if (typeof navigator === 'undefined' || !navigator.geolocation) return;
          if (navigator.permissions?.query) {
            try {
              const perm = await navigator.permissions.query({
                name: 'geolocation' as PermissionName,
              });
              if (perm.state !== 'granted' || !active) return;
            } catch {
              return;
            }
          } else {
            return;
          }
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              if (!active) return;
              setLiveLocation({
                latitude: pos.coords.latitude,
                longitude: pos.coords.longitude,
                accuracy: pos.coords.accuracy ?? 25,
                timestamp: pos.timestamp,
              });
            },
            () => {
              // Silent opportunistic check
            },
            { enableHighAccuracy: false, timeout: 6000, maximumAge: 30000 }
          );
          return;
        }
        const perm = await Location.getForegroundPermissionsAsync();
        if (perm.status !== 'granted' || !active) return;
        const pos = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });
        if (!active) return;
        setLiveLocation({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy ?? 25,
          timestamp: pos.timestamp,
        });
      } catch {
        // Location unavailable — map continues normally without GPS indicator
      }
    };
    syncCurrentGps();
    return () => {
      active = false;
    };
  }, []);

  const buildPreferences = (filter: SortFilter): RoutingPreferences => ({
    prefer_fastest: filter === 'fastest' || filter === 'recommended',
    prefer_cheapest: filter === 'cheapest',
    minimize_walking: filter === 'least_walk',
    max_transfers: null,
  });

  const departureTimeIso = useMemo(
    () => formatLagosIsoTimestamp(departureTime),
    [departureTime]
  );

  const routeRequestKey = useMemo(
    () =>
      buildRouteRequestKey({
        originStopId,
        originLat,
        originLng,
        destinationId,
        destLat: destinationLat,
        destLng: destinationLng,
        departureTimeIso,
        filter: activeFilter,
      }),
    [
      originStopId,
      originLat,
      originLng,
      destinationId,
      destinationLat,
      destinationLng,
      departureTimeIso,
      activeFilter,
    ]
  );

  const fetchRoutes = useCallback(
    async (options?: { force?: boolean; overrideDepartureDate?: Date }) => {
      const effectiveDate = options?.overrideDepartureDate ?? departureTime;
      const effectiveIso = formatLagosIsoTimestamp(effectiveDate);
      const effectiveKey = buildRouteRequestKey({
        originStopId,
        originLat,
        originLng,
        destinationId,
        destLat: destinationLat,
        destLng: destinationLng,
        departureTimeIso: effectiveIso,
        filter: activeFilter,
      });

      if (!options?.force) {
        if (inFlightKeyRef.current === effectiveKey || lastCompletedKeyRef.current === effectiveKey) {
          return;
        }
      }

      // Cancel any previous stale routing request before dispatching the next one
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      abortControllerRef.current = controller;

      const seq = ++requestSeqRef.current;
      inFlightKeyRef.current = effectiveKey;

      setUiState('LOADING');
      setErrorMsg('');
      setFailureReason(null);
      setServiceWindowHint(null);
      setNextServiceIso(null);

      try {
        const result = await repository.generateRoutes(
          originLat,
          originLng,
          destinationId,
          buildPreferences(activeFilter),
          effectiveIso,
          {
            originStopId,
            originName,
            destName: destinationName,
            destLat: destinationLat,
            destLng: destinationLng,
            signal: controller?.signal,
          }
        );

        // Ignore aborted or superseded responses
        if (seq !== requestSeqRef.current || result.failureReason === 'canceled') {
          return;
        }

        inFlightKeyRef.current = null;
        setDataSource(result.dataSource);

        if (result.journeys.length === 0) {
          // Allow Retry on errors, but avoid duplicate re-fetches of identical empty schedule state
          if (
            result.failureReason === 'no_scheduled_service' ||
            result.failureReason === 'no_nearby_transit_stop' ||
            result.failureReason === 'no_connecting_route' ||
            result.failureReason === 'transit_data_unverified' ||
            result.failureReason === 'outside_service_area'
          ) {
            lastCompletedKeyRef.current = effectiveKey;
          } else {
            lastCompletedKeyRef.current = null;
          }
          setCandidateJourneys([]);
          setSelectedJourneyId(null);
          setFailureReason(result.failureReason ?? 'no_connecting_route');
          setServiceWindowHint(result.serviceWindowHint ?? null);
          setNextServiceIso(result.nextServiceDepartureTime ?? null);
          setErrorMsg(
            result.errorMessage || 'No public transit routes were found for this trip.'
          );
          setUiState(
            result.failureReason === 'graph_unavailable' ||
              result.failureReason === 'backend_error' ||
              result.failureReason === 'timeout_error' ||
              result.failureReason === 'service_unreachable' ||
              result.failureReason === 'network_error' ||
              result.dataSource === 'unavailable'
              ? 'ERROR'
              : 'EMPTY'
          );
          return;
        }

        lastCompletedKeyRef.current = effectiveKey;
        setCandidateJourneys(result.journeys);
        const firstId = result.journeys[0].id;
        setSelectedJourneyId(firstId);
        setFailureReason(null);
        setServiceWindowHint(null);
        setUiState('LOADED');

        AnalyticsTracker.trackEvent('Route_Comparison_Viewed', {
          routeCount: result.journeys.length,
          dataSource: result.dataSource,
        });

        mapRef.current?.renderJourneys(result.journeys);
        mapRef.current?.highlightJourney(firstId);
      } catch (err: any) {
        if (seq !== requestSeqRef.current) return;
        inFlightKeyRef.current = null;
        lastCompletedKeyRef.current = null;
        const classified = classifyRoutingRequestError(err);
        if (classified.failureReason === 'canceled') return;
        setFailureReason(classified.failureReason);
        setErrorMsg(
          classified.message || 'An unexpected error occurred while searching for routes.'
        );
        setUiState('ERROR');
      }
    },
    [
      activeFilter,
      departureTime,
      destinationId,
      destinationLat,
      destinationLng,
      destinationName,
      originLat,
      originLng,
      originName,
      originStopId,
      repository,
    ]
  );

  // Fetch routes whenever the deduplicated journey request configuration changes
  useEffect(() => {
    fetchRoutes();
  }, [routeRequestKey, fetchRoutes]);

  // Cancel any active routing request on unmount
  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
      inFlightKeyRef.current = null;
    };
  }, []);

  const handleRefresh = useCallback(() => {
    if (departureMode === 'now') {
      const freshNow = new Date();
      setDepartureTime(freshNow);
      fetchRoutes({ force: true, overrideDepartureDate: freshNow });
    } else {
      fetchRoutes({ force: true });
    }
  }, [departureMode, fetchRoutes]);

  const handleApplyDepartureTime = useCallback((selection: DepartureTimeSelection) => {
    setTimeModalVisible(false);
    lastCompletedKeyRef.current = null;
    setDepartureMode(selection.mode);
    setDepartureTime(selection.date);
  }, []);

  const nextServiceWindow = useMemo(
    () => computeNextServiceWindow(departureTime, serviceWindowHint, nextServiceIso),
    [departureTime, serviceWindowHint, nextServiceIso]
  );

  const handleTryNextService = useCallback(() => {
    lastCompletedKeyRef.current = null;
    setDepartureMode('datetime');
    setDepartureTime(nextServiceWindow.date);
  }, [nextServiceWindow.date]);

  const handleChangeStartingStop = useCallback(() => {
    navigation.navigate('DestinationSearch', {
      mode: 'origin',
      pendingDestination: {
        id: destinationId,
        name: destinationName,
        latitude: destinationLat,
        longitude: destinationLng,
      },
    });
  }, [navigation, destinationId, destinationName, destinationLat, destinationLng]);

  const handleSelectRoute = useCallback((id: string) => {
    setSelectedJourneyId(id);
    AnalyticsTracker.trackEvent('Route_Details_Opened', { journeyId: id });
    mapRef.current?.highlightJourney(id);
    mapRef.current?.fitJourneyBounds(id);
  }, []);

  const handleLocateMe = useCallback(async () => {
    if (liveLocation) {
      mapRef.current?.recenterToUser();
      return;
    }
    try {
      if (Platform.OS === 'web') {
        if (typeof navigator === 'undefined' || !navigator.geolocation) {
          Alert.alert('Location Unavailable', 'This browser does not support geolocation.');
          return;
        }
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            setLiveLocation({
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              accuracy: pos.coords.accuracy ?? 25,
              timestamp: pos.timestamp,
            });
            setTimeout(() => mapRef.current?.recenterToUser(), 120);
          },
          (err) => {
            if (err.code === 1) {
              Alert.alert(
                'Location Permission Denied',
                'Allow location access in your browser settings to center the map on your position.'
              );
            } else if (err.code === 3) {
              Alert.alert('Location Timed Out', 'GPS took too long to respond. Try again shortly.');
            } else {
              Alert.alert('Location Unavailable', 'Unable to read your current GPS position.');
            }
          },
          { enableHighAccuracy: false, timeout: 8000, maximumAge: 15000 }
        );
        return;
      }
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert(
          'Location Permission',
          'Enable location access to show your current position on the Lagos map.'
        );
        return;
      }
      const pos = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      setLiveLocation({
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
        accuracy: pos.coords.accuracy ?? 25,
        timestamp: pos.timestamp,
      });
      setTimeout(() => mapRef.current?.recenterToUser(), 120);
    } catch {
      Alert.alert('Location Unavailable', 'Unable to read your current GPS position.');
    }
  }, [liveLocation]);

  const handleConfirmJourney = async () => {
    if (!selectedJourneyId) return;
    const journey = candidateJourneys.find((j) => j.id === selectedJourneyId);
    if (!journey) return;

    if (new Date(journey.expires_at) < new Date()) {
      Alert.alert(
        'Route Expired',
        'This route quote has expired. Tap Refresh for updated journeys.'
      );
      return;
    }

    AnalyticsTracker.trackEvent('Journey_Confirmation_Time', {
      journeyId: selectedJourneyId,
    });
    const lifecycleManager = JourneyLifecycleManager.getInstance();
    await lifecycleManager.confirmJourney(journey);

    navigation.navigate('ActiveNavigation', {
      journeySession: journey,
      originSource: originSource ?? (liveLocation ? 'gps' : 'manual'),
      passengerStartCoords:
        passengerStartCoords ??
        (originSource === 'gps' && liveLocation
          ? { latitude: liveLocation.latitude, longitude: liveLocation.longitude }
          : null),
      destinationId,
      destinationName,
      destinationLat,
      destinationLng,
    });
  };

  const viewModels: RouteCardViewModel[] = useMemo(
    () => candidateJourneys.map((j) => RouteCardViewModelMapper.fromDomain(j)),
    [candidateJourneys]
  );

  const selectedJourney =
    candidateJourneys.find((j) => j.id === selectedJourneyId) || null;

  const sceneSummary = useMemo(
    () => buildJourneyMapScene(candidateJourneys, selectedJourneyId, undefined, liveLocation),
    [candidateJourneys, selectedJourneyId, liveLocation]
  );

  // Sheet heights leave generous unobstructed map canvas (55–80% visible when balanced/collapsed)
  const sheetHeight = useMemo(() => {
    const safeH = Math.max(580, windowHeight);
    if (sheetSnap === 'collapsed') return 148;
    if (sheetSnap === 'expanded') return Math.round(safeH * 0.72);
    return Math.round(safeH * 0.42);
  }, [sheetSnap, windowHeight]);

  const mapPadding = useMemo(
    () => ({
      top: 138,
      right: 70,
      bottom: Math.min(sheetHeight + 86, Math.round(windowHeight * 0.68)),
      left: 34,
    }),
    [sheetHeight, windowHeight]
  );

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, gesture) => Math.abs(gesture.dy) > 12,
        onPanResponderRelease: (_, gesture) => {
          if (gesture.dy < -30) {
            setSheetSnap((prev) => (prev === 'collapsed' ? 'balanced' : 'expanded'));
          } else if (gesture.dy > 30) {
            setSheetSnap((prev) => (prev === 'expanded' ? 'balanced' : 'collapsed'));
          }
        },
      }),
    []
  );

  const cycleSnap = () => {
    setSheetSnap((prev) => (prev === 'balanced' ? 'collapsed' : 'balanced'));
  };

  const emptyStateHeading = useMemo(() => {
    switch (failureReason) {
      case 'no_scheduled_service':
        return nextServiceWindow.isTomorrow
          ? 'No more scheduled trips today'
          : 'No scheduled trips right now';
      case 'outside_service_area':
        return 'Outside Lagos Service Area';
      case 'no_nearby_transit_stop':
        return 'Outside Current Transit Coverage';
      case 'no_connecting_route':
        return 'No Connecting Route';
      case 'transit_data_unverified':
        return 'Unverified Corridor Data';
      case 'graph_unavailable':
        return 'Transit Data Unavailable';
      case 'network_error':
        return 'No Internet Connection';
      case 'timeout_error':
        return 'Routing Request Timed Out';
      case 'service_unreachable':
        return 'Routing Service Unreachable';
      case 'backend_error':
        return 'Routing Service Error';
      default:
        return uiState === 'ERROR' ? 'Routing Unavailable' : 'No Routes Found';
    }
  }, [failureReason, uiState, nextServiceWindow.isTomorrow]);

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      {/* 1. Full-Screen Real Interactive Lagos Map */}
      <View style={styles.mapBackdrop}>
        <JourneyMapAdapter
          ref={mapRef}
          journeys={candidateJourneys}
          selectedJourneyId={selectedJourneyId}
          currentLocation={liveLocation}
          padding={mapPadding}
          onSelectJourney={handleSelectRoute}
        />
      </View>

      {/* 2. Floating Non-Truncating Origin & Destination Header */}
      <View style={styles.headerOverlay} pointerEvents="box-none">
        <View
          style={[
            styles.tripCard,
            { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
            theme.shadows.md,
          ]}
        >
          <TouchableOpacity
            onPress={() => navigation.goBack()}
            style={[styles.backBtn, { backgroundColor: theme.colors.surfaceSubtle }]}
            accessibilityRole="button"
            accessibilityLabel="Back to previous screen"
          >
            <Text style={[styles.backText, { color: theme.colors.text }]}>←</Text>
          </TouchableOpacity>

          <View style={styles.endpointsCol}>
            <TouchableOpacity
              style={styles.endpointRow}
              onPress={() => setPinAdjustRole('origin')}
              accessibilityRole="button"
              accessibilityLabel={`Adjust starting point on map: ${originName}`}
            >
              <View style={[styles.endpointDot, { backgroundColor: theme.colors.primary }]} />
              <Text style={[styles.endpointLabel, { color: theme.colors.textMuted }]}>From</Text>
              <Text style={[styles.endpointName, { color: theme.colors.text }]} numberOfLines={1}>
                {originName}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.endpointRow}
              onPress={() => setPinAdjustRole('destination')}
              accessibilityRole="button"
              accessibilityLabel={`Correct destination pin on map: ${destinationName}`}
            >
              <View style={[styles.endpointDot, { backgroundColor: theme.colors.error }]} />
              <Text style={[styles.endpointLabel, { color: theme.colors.textMuted }]}>To</Text>
              <Text style={[styles.endpointName, { color: theme.colors.text }]} numberOfLines={1}>
                {destinationName}
              </Text>
              <Text style={[styles.pinAdjustInline, { color: theme.colors.primary }]}>Pin</Text>
            </TouchableOpacity>
            <Text style={[styles.routeMeta, { color: theme.colors.textSecondary }]}>
              {formatDepartureSummary(departureMode, departureTime)} · Tap From/To to adjust pin
            </Text>
          </View>

          <TouchableOpacity
            onPress={() => setTimeModalVisible(true)}
            style={[
              styles.timeChip,
              {
                backgroundColor:
                  departureMode === 'now' ? theme.colors.surfaceSubtle : theme.colors.primarySoft,
                borderColor:
                  departureMode === 'now' ? theme.colors.border : theme.colors.primary,
              },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Change departure date and time"
          >
            <Text style={[styles.timeChipText, { color: theme.colors.primary }]}>
              {formatDepartureChipLabel(departureMode, departureTime)} ▾
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* 3. Floating Map Controls (Zoom, Fit Route, Current Location) */}
      {sheetSnap !== 'expanded' && (
      <View
        style={[styles.floatingControls, { bottom: sheetHeight + 14 }]}
        pointerEvents="box-none"
      >
        <View
          style={[
            styles.controlGroup,
            { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
            theme.shadows.md,
          ]}
        >
          <TouchableOpacity
            onPress={() => mapRef.current?.zoomIn()}
            style={[styles.controlBtn, { borderBottomWidth: 1, borderBottomColor: theme.colors.border }]}
            accessibilityRole="button"
            accessibilityLabel="Zoom in map"
          >
            <Text style={[styles.controlIcon, { color: theme.colors.text }]}>+</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => mapRef.current?.zoomOut()}
            style={styles.controlBtn}
            accessibilityRole="button"
            accessibilityLabel="Zoom out map"
          >
            <Text style={[styles.controlIcon, { color: theme.colors.text }]}>−</Text>
          </TouchableOpacity>
        </View>

        <TouchableOpacity
          onPress={() => mapRef.current?.fitJourneyBounds()}
          style={[
            styles.singleControlBtn,
            { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
            theme.shadows.md,
          ]}
          accessibilityRole="button"
          accessibilityLabel="Fit entire route on map"
        >
          <Text style={[styles.controlLabel, { color: theme.colors.primary }]}>Fit</Text>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={handleLocateMe}
          style={[
            styles.singleControlBtn,
            { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
            theme.shadows.md,
          ]}
          accessibilityRole="button"
          accessibilityLabel="Center map on current location"
        >
          <Text
            style={[
              styles.controlLabel,
              { color: liveLocation ? theme.colors.info : theme.colors.textSecondary },
            ]}
          >
            GPS
          </Text>
        </TouchableOpacity>
      </View>
      )}

      {/* Minimal Geometry Honesty Footnote (replaces redundant mode legend clutter) */}
      {sheetSnap !== 'expanded' &&
        candidateJourneys.length > 0 &&
        (sceneSummary.geometrySummary.hasCorridorDirect ||
          (sceneSummary.geometrySummary.hasRoadAligned &&
            !sceneSummary.geometrySummary.hasVerifiedTransit)) && (
          <View
            style={[
              styles.legendPill,
              {
                bottom: sheetHeight + 14,
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
              },
              theme.shadows.sm,
            ]}
          >
            <Text style={[styles.geometryFootnote, { color: theme.colors.textSecondary }]}>
              {sceneSummary.geometrySummary.hasCorridorDirect
                ? 'Stops shown in order · Approximate corridor'
                : 'Approximate road path · © OpenStreetMap'}
            </Text>
          </View>
        )}

      {/* 4. Collapsible Bottom Journey Results Sheet */}
      <View
        style={[
          styles.sheetContainer,
          {
            height: sheetHeight,
            backgroundColor: theme.colors.background,
            borderTopColor: theme.colors.border,
          },
          theme.shadows.lg,
        ]}
      >
        {/* Drag Handle & Snap Switcher */}
        <View
          {...panResponder.panHandlers}
          style={[
            styles.sheetHandleArea,
            { backgroundColor: theme.colors.surface, borderBottomColor: theme.colors.border },
          ]}
        >
          <View style={[styles.dragBar, { backgroundColor: theme.colors.borderStrong }]} />
          <View style={styles.sheetTopBar}>
            <Text style={[styles.sheetCountTitle, { color: theme.colors.text }]}>
              {uiState === 'LOADED'
                ? `${candidateJourneys.length} Route Option${candidateJourneys.length === 1 ? '' : 's'}`
                : uiState === 'LOADING'
                  ? 'Finding Lagos routes...'
                  : 'Journey Options'}
            </Text>
            <View style={styles.snapButtonsRow}>
              <TouchableOpacity
                onPress={cycleSnap}
                style={[
                  styles.snapToggleChip,
                  { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Toggle map and itinerary sheet size"
              >
                <Text style={[styles.snapToggleText, { color: theme.colors.primary }]}>
                  {sheetSnap === 'collapsed'
                    ? 'Show Routes ▲'
                    : sheetSnap === 'expanded'
                      ? 'Show Map ▼'
                      : 'Full Map ▼'}
                </Text>
              </TouchableOpacity>
              {sheetSnap === 'balanced' && (
                <TouchableOpacity
                  onPress={() => setSheetSnap('expanded')}
                  style={[
                    styles.snapToggleChip,
                    { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Expand route comparison list"
                >
                  <Text style={[styles.snapToggleText, { color: theme.colors.textSecondary }]}>
                    Expand ▲
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        </View>

        {/* Sheet Body (Hidden cleanly when collapsed so the map is unobstructed) */}
        {sheetSnap !== 'collapsed' && (
          <View style={styles.sheetBody}>
            {dataSource === 'demo_preview' && (
              <View style={[styles.demoBanner, { backgroundColor: theme.colors.warningSoft }]}>
                <Text style={[styles.demoBannerText, { color: theme.colors.warning }]}>
                  Development Preview Routes · Backend offline (connect Rydr API for live graph routing)
                </Text>
              </View>
            )}

            {/* 5. Route Comparison Filters */}
            <View
              style={[
                styles.filterBar,
                { backgroundColor: theme.colors.surface, borderBottomColor: theme.colors.border },
              ]}
            >
              {(
                [
                  { key: 'recommended', label: 'Best' },
                  { key: 'fastest', label: 'Fastest' },
                  { key: 'cheapest', label: 'Cheapest' },
                  { key: 'least_walk', label: 'Less Walk' },
                ] as Array<{ key: SortFilter; label: string }>
              ).map((f) => {
                const active = activeFilter === f.key;
                return (
                  <TouchableOpacity
                    key={f.key}
                    onPress={() => setActiveFilter(f.key)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    style={[
                      styles.filterChip,
                      {
                        backgroundColor: active ? theme.colors.primary : theme.colors.surface,
                        borderColor: active ? theme.colors.primary : theme.colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.filterText,
                        { color: active ? theme.colors.textOnPrimary : theme.colors.textSecondary },
                      ]}
                    >
                      {f.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
              <View style={{ flex: 1 }} />
              <TouchableOpacity
                onPress={handleRefresh}
                accessibilityRole="button"
                accessibilityLabel="Refresh routes"
              >
                <Text style={[styles.refreshText, { color: theme.colors.primary }]}>Refresh</Text>
              </TouchableOpacity>
            </View>

            {uiState === 'LOADING' && (
              <View style={styles.centerState}>
                <ActivityIndicator size="large" color={theme.colors.primary} />
                <Text style={[styles.stateText, { color: theme.colors.textSecondary }]}>
                  Comparing Danfo, BRT, Keke & walking routes...
                </Text>
              </View>
            )}

            {(uiState === 'ERROR' || uiState === 'EMPTY') && (
              <View style={styles.centerState}>
                <Text style={[styles.errorTitle, { color: theme.colors.text }]}>
                  {emptyStateHeading}
                </Text>
                <Text style={[styles.stateText, { color: theme.colors.textSecondary }]}>
                  {errorMsg}
                </Text>
                {serviceWindowHint && failureReason === 'no_scheduled_service' && (
                  <View
                    style={[
                      styles.hintBadge,
                      {
                        backgroundColor: theme.colors.surfaceSubtle,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
                    <Text style={[styles.hintBadgeText, { color: theme.colors.textSecondary }]}>
                      Corridor service window: {serviceWindowHint}
                    </Text>
                  </View>
                )}

                {failureReason === 'no_scheduled_service' ? (
                  <View style={styles.noServiceActionsCol}>
                    <TouchableOpacity
                      style={[styles.tryTomorrowBtn, { backgroundColor: theme.colors.primary }]}
                      onPress={handleTryNextService}
                      accessibilityRole="button"
                      accessibilityLabel={`${nextServiceWindow.buttonLabel} at ${nextServiceWindow.timeLabel}`}
                    >
                      <Text style={[styles.retryText, { color: theme.colors.textOnPrimary }]}>
                        {nextServiceWindow.buttonLabel}
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.secondaryLinkBtn}
                      onPress={() => setTimeModalVisible(true)}
                      accessibilityRole="button"
                      accessibilityLabel="Choose another departure time"
                    >
                      <Text style={[styles.secondaryLinkText, { color: theme.colors.primary }]}>
                        Choose another time
                      </Text>
                    </TouchableOpacity>
                  </View>
                ) : failureReason === 'no_connecting_route' ||
                  failureReason === 'no_nearby_transit_stop' ||
                  failureReason === 'transit_data_unverified' ||
                  failureReason === 'outside_service_area' ? (
                  <View style={styles.actionButtonsRow}>
                    <TouchableOpacity
                      style={[styles.retryBtn, { backgroundColor: theme.colors.primary }]}
                      onPress={handleChangeStartingStop}
                      accessibilityRole="button"
                      accessibilityLabel="Choose a different starting location"
                    >
                      <Text style={[styles.retryText, { color: theme.colors.textOnPrimary }]}>
                        Change Starting Point
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[
                        styles.secondaryActionBtn,
                        {
                          backgroundColor: theme.colors.surfaceSubtle,
                          borderColor: theme.colors.border,
                        },
                      ]}
                      onPress={() => navigation.navigate('DestinationSearch', { mode: 'destination' })}
                      accessibilityRole="button"
                      accessibilityLabel="Choose a different destination"
                    >
                      <Text style={[styles.secondaryActionText, { color: theme.colors.primary }]}>
                        Change Destination
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[
                        styles.secondaryActionBtn,
                        {
                          backgroundColor: theme.colors.primarySoft,
                          borderColor: theme.colors.primary,
                        },
                      ]}
                      onPress={() => setPinAdjustRole('destination')}
                      accessibilityRole="button"
                      accessibilityLabel="Correct destination pin on map"
                    >
                      <Text style={[styles.secondaryActionText, { color: theme.colors.primary }]}>
                        Adjust Pin on Map
                      </Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <TouchableOpacity
                    style={[styles.retryBtn, { backgroundColor: theme.colors.primary }]}
                    onPress={handleRefresh}
                    accessibilityRole="button"
                    accessibilityLabel="Retry finding routes"
                  >
                    <Text style={[styles.retryText, { color: theme.colors.textOnPrimary }]}>
                      Try Again
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            )}

            {/* 6. Step-by-Step Itinerary & Route Cards */}
            {uiState === 'LOADED' && (
              <FlatList
                data={viewModels}
                keyExtractor={(item) => item.id}
                contentContainerStyle={{ paddingVertical: 8, paddingBottom: 16 }}
                renderItem={({ item }) => (
                  <RouteCard
                    viewModel={item}
                    isSelected={item.id === selectedJourneyId}
                    onSelect={handleSelectRoute}
                  />
                )}
              />
            )}
          </View>
        )}

        {/* 7. Persistent Start Journey Action */}
        {selectedJourney && (
          <View
            style={[
              styles.confirmFooter,
              { backgroundColor: theme.colors.surface, borderTopColor: theme.colors.border },
            ]}
          >
            <TouchableOpacity
              style={[styles.confirmBtn, { backgroundColor: theme.colors.primary }]}
              onPress={handleConfirmJourney}
              accessibilityRole="button"
              accessibilityLabel={`Start guided journey, ${selectedJourney.total_duration_minutes} minutes`}
            >
              <Text style={[styles.confirmBtnText, { color: theme.colors.textOnPrimary }]}>
                Start Journey · {selectedJourney.total_duration_minutes} min (
                {selectedJourney.fare_type === 'verified' ? '₦' : '~₦'}
                {Math.round(selectedJourney.total_fare)})
              </Text>
            </TouchableOpacity>
          </View>
        )}
      </View>

      <DepartureTimeModal
        visible={timeModalVisible}
        mode={departureMode}
        selectedDate={departureTime}
        onClose={() => setTimeModalVisible(false)}
        onApply={handleApplyDepartureTime}
      />

      <MapPinPickerModal
        visible={pinAdjustRole !== null}
        initialLocation={pinAdjustSeed}
        title={
          pinAdjustRole === 'origin'
            ? 'Adjust starting location on map'
            : 'Correct destination on map'
        }
        confirmLabel={
          pinAdjustRole === 'origin' ? 'Update starting point' : 'Update destination'
        }
        pinRole={pinAdjustRole === 'origin' ? 'origin' : 'destination'}
        onClose={() => setPinAdjustRole(null)}
        onConfirm={handleConfirmPinAdjustment}
      />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, position: 'relative' },
  mapBackdrop: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  headerOverlay: {
    position: 'absolute',
    top: Platform.OS === 'ios' ? 48 : 12,
    left: 12,
    right: 12,
    zIndex: 20,
  },
  tripCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    padding: 10,
    borderRadius: 16,
    borderWidth: 1,
    gap: 10,
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 2,
  },
  backText: { fontSize: 19, fontWeight: '700' },
  endpointsCol: { flex: 1, gap: 4 },
  endpointRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  pinAdjustInline: {
    fontSize: 11,
    fontWeight: '800',
    marginLeft: 4,
  },
  endpointDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginTop: 5,
  },
  endpointLabel: {
    fontSize: 11,
    fontWeight: '700',
    width: 30,
    marginTop: 1,
  },
  endpointName: {
    flex: 1,
    fontSize: 13,
    fontWeight: '800',
    lineHeight: 17,
    flexWrap: 'wrap',
  },
  routeMeta: { fontSize: 11, fontWeight: '600', marginTop: 2 },
  timeChip: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
    borderWidth: 1,
    marginTop: 2,
  },
  timeChipText: { fontSize: 12, fontWeight: '800' },
  floatingControls: {
    position: 'absolute',
    right: 12,
    zIndex: 18,
    gap: 8,
    alignItems: 'center',
  },
  controlGroup: {
    borderRadius: 12,
    borderWidth: 1,
    overflow: 'hidden',
  },
  controlBtn: {
    width: 40,
    height: 38,
    justifyContent: 'center',
    alignItems: 'center',
  },
  controlIcon: { fontSize: 20, fontWeight: '700', lineHeight: 22 },
  singleControlBtn: {
    width: 42,
    height: 38,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  controlLabel: { fontSize: 11, fontWeight: '800' },
  legendPill: {
    position: 'absolute',
    left: 12,
    maxWidth: '72%',
    zIndex: 16,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
    gap: 3,
  },
  legendModesRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  legendLineSwatch: {
    width: 14,
    height: 4,
    borderRadius: 2,
  },
  legendItemText: { fontSize: 11, fontWeight: '700' },
  geometryFootnote: { fontSize: 10, fontWeight: '600' },
  sheetContainer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: 1,
    overflow: 'hidden',
    zIndex: 25,
  },
  sheetHandleArea: {
    paddingTop: 8,
    paddingBottom: 10,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    alignItems: 'center',
    gap: 6,
  },
  dragBar: {
    width: 40,
    height: 4,
    borderRadius: 2,
  },
  sheetTopBar: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  sheetCountTitle: { fontSize: 14, fontWeight: '800' },
  snapButtonsRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  snapToggleChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  snapToggleText: { fontSize: 11, fontWeight: '800' },
  sheetBody: { flex: 1 },
  demoBanner: { paddingHorizontal: 16, paddingVertical: 7 },
  demoBannerText: { fontSize: 11, fontWeight: '700' },
  filterBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: 1,
    gap: 6,
  },
  filterChip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, borderWidth: 1 },
  filterText: { fontSize: 12, fontWeight: '700' },
  refreshText: { fontSize: 12, fontWeight: '800' },
  centerState: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
    gap: 8,
  },
  errorTitle: { fontSize: 16, fontWeight: '800' },
  stateText: { fontSize: 13, textAlign: 'center', lineHeight: 18 },
  retryBtn: {
    marginTop: 6,
    paddingHorizontal: 18,
    minHeight: 42,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  retryText: { fontSize: 13, fontWeight: '700' },
  actionButtonsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
    marginTop: 4,
  },
  secondaryActionBtn: {
    marginTop: 6,
    paddingHorizontal: 16,
    minHeight: 42,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  secondaryActionText: { fontSize: 13, fontWeight: '700' },
  noServiceActionsCol: {
    alignItems: 'center',
    gap: 8,
    marginTop: 4,
    width: '100%',
  },
  tryTomorrowBtn: {
    paddingHorizontal: 28,
    minHeight: 46,
    minWidth: 190,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  secondaryLinkBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  secondaryLinkText: {
    fontSize: 13,
    fontWeight: '700',
  },
  hintBadge: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
  },
  hintBadgeText: { fontSize: 11, fontWeight: '700' },
  confirmFooter: { paddingHorizontal: 14, paddingVertical: 12, borderTopWidth: 1 },
  confirmBtn: {
    minHeight: 50,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  confirmBtnText: { fontSize: 15, fontWeight: '800' },
});
