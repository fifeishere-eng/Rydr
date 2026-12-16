import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  ScrollView,
  SafeAreaView,
  RefreshControl,
  TouchableOpacity,
  ActivityIndicator,
  Platform,
  Keyboard,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import * as Location from 'expo-location';
import {
  useDashboardStore,
  Location as SavedLoc,
  NearbyStop,
  SavePlaceInput,
} from '../../store/useDashboardStore';
import { useSearchStore, SearchResult } from '../../store/useSearchStore';
import { useLocationStore } from '../../store/useLocationStore';
import { usePlannerStore } from '../../store/usePlannerStore';
import { useAuthStore } from '../../store/useAuthStore';
import { useProgressStore } from '../../store/useProgressStore';
import { useAppTheme } from '../../components/ThemeProvider';
import { JourneyLifecycleManager } from '../../services/lifecycle/JourneyLifecycleManager';
import { JourneySessionState } from '../../types/lifecycle';
import { RydrLogo } from '../../components/brand/RydrLogo';
import { SavedLocationCard } from '../../components/dashboard/SavedLocationCard';
import { RecentDestinationItem } from '../../components/dashboard/RecentDestinationItem';
import { ActiveJourneyCard } from '../../components/dashboard/ActiveJourneyCard';
import { SavedPlaceModal } from '../../components/dashboard/SavedPlaceModal';
import { NearbyStopItem } from '../../components/dashboard/NearbyStopItem';
import {
  ProfileMenuModal,
  getUserAvatarInitials,
} from '../../components/dashboard/ProfileMenuModal';
import { SearchResultItem } from '../../components/search/SearchResultItem';
import { MapPinPickerModal } from '../../components/map/MapPinPickerModal';
import {
  GPS_ORIGIN_MAX_SNAP_METERS,
  GpsPermissionUiState,
  PlannerLocation,
  normalizeSearchResult,
  resolveGpsBannerState,
  searchResultToPlannerLocation,
} from '../../utils/locationSearch';

type ActiveField = 'origin' | 'destination' | null;

export const HomeDashboardScreen = () => {
  const navigation = useNavigation<any>();
  const { theme } = useAppTheme();
  const { user, sessionExpired, promptReauthenticate } = useAuthStore();

  const {
    activeJourneys,
    recentDestinations,
    savedLocations,
    nearbyStops,
    nearbyStopsLoading,
    nearbyStopsError,
    isLoading,
    error,
    isOffline,
    fetchDashboardData,
    fetchNearbyStops,
    addRecentDestinationLocal,
    clearRecentDestinations,
    savePlace,
    removeSavedPlace,
  } = useDashboardStore();

  const {
    isSearching,
    hasCompletedQuery,
    suggestions,
    isOffline: searchOffline,
    providerStatus,
    providerMessage,
    resolutionNote,
    attribution,
    serviceAreaStatus,
    serviceAreaMessage,
    errorMessage: searchError,
    setQuery,
    retrySearch,
    resolveAddressNow,
    clearSearch,
    saveToHistory,
  } = useSearchStore();

  const {
    originObject,
    originSource,
    lastAcquiredCoords,
    status: gpsStatus,
    errorMessage: gpsErrorMessage,
    requestLocation,
    setManualOrigin,
  } = useLocationStore();

  const {
    useCurrentLocation,
    origin,
    destination,
    setOriginLocation,
    setOriginCurrentLocation,
    clearOrigin,
    setDestinationLocation,
    clearDestination,
    swapEndpoints,
  } = usePlannerStore();

  const {
    completedTripsCount,
    badges,
    mainlandAreas,
    islandAreas,
    hydrateProgress,
  } = useProgressStore();

  const [recoveredSession, setRecoveredSession] = useState<JourneySessionState | null>(null);
  const [activeField, setActiveField] = useState<ActiveField>(null);
  const [originText, setOriginText] = useState('');
  const [destText, setDestText] = useState('');
  const [plannerHint, setPlannerHint] = useState<string | null>(null);
  const [resolvingPlannerDest, setResolvingPlannerDest] = useState(false);

  const [gpsPermState, setGpsPermState] = useState<GpsPermissionUiState>('checking');
  const [liveGpsCoords, setLiveGpsCoords] = useState<{
    latitude: number;
    longitude: number;
    accuracy: number;
  } | null>(null);

  const [profileMenuVisible, setProfileMenuVisible] = useState(false);

  // Map pin confirmation & adjustment modal
  const [pinModalVisible, setPinModalVisible] = useState(false);
  const [pinTargetField, setPinTargetField] = useState<'origin' | 'destination'>('destination');
  const [pinSeedLocation, setPinSeedLocation] = useState<SearchResult | null>(null);

  // Saved place add/edit modal
  const [savedModalVisible, setSavedModalVisible] = useState(false);
  const [editingSavedPlace, setEditingSavedPlace] = useState<SavedLoc | null>(null);
  const [presetSavedLabel, setPresetSavedLabel] = useState<string | null>(null);

  const originInputRef = useRef<TextInput>(null);
  const destInputRef = useRef<TextInput>(null);

  useEffect(() => {
    if (activeField !== 'origin') {
      setOriginText(useCurrentLocation ? '' : origin?.name || '');
    }
  }, [useCurrentLocation, origin?.id, origin?.name, activeField]);

  useEffect(() => {
    if (activeField !== 'destination') {
      setDestText(destination?.name || '');
    }
  }, [destination?.id, destination?.name, activeField]);

  // Opportunistically check already-granted GPS (never prompts intrusively on open)
  const checkExistingGpsAndNearby = useCallback(async () => {
    try {
      if (Platform.OS === 'web') {
        if (typeof navigator === 'undefined' || !navigator.geolocation) {
          setGpsPermState('unavailable');
          return;
        }
        if (navigator.permissions?.query) {
          try {
            const perm = await navigator.permissions.query({
              name: 'geolocation' as PermissionName,
            });
            if (perm.state === 'denied') {
              setLiveGpsCoords(null);
              setGpsPermState('denied');
              return;
            }
            if (perm.state === 'prompt') {
              setGpsPermState('prompt');
              return;
            }
          } catch {
            setGpsPermState('prompt');
            return;
          }
        } else {
          setGpsPermState('prompt');
          return;
        }

        setGpsPermState('granted');
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            const coords = {
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              accuracy: pos.coords.accuracy ?? 25,
            };
            setLiveGpsCoords(coords);
            setGpsPermState('granted');
            fetchNearbyStops(coords.latitude, coords.longitude);
          },
          (err) => {
            if (err.code === 1) {
              setLiveGpsCoords(null);
              setGpsPermState('denied');
            } else {
              setGpsPermState('unavailable');
            }
          },
          { enableHighAccuracy: false, timeout: 7000, maximumAge: 30000 }
        );
        return;
      }

      const perm = await Location.getForegroundPermissionsAsync();
      if (perm.status !== 'granted') {
        setGpsPermState(perm.canAskAgain ? 'prompt' : 'denied');
        return;
      }
      setGpsPermState('granted');
      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      const coords = {
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
        accuracy: pos.coords.accuracy ?? 25,
      };
      setLiveGpsCoords(coords);
      fetchNearbyStops(coords.latitude, coords.longitude);
    } catch {
      setGpsPermState('unavailable');
    }
  }, [fetchNearbyStops]);

  useEffect(() => {
    fetchDashboardData();
    hydrateProgress();
    checkExistingGpsAndNearby();
    JourneyLifecycleManager.getInstance()
      .initializeAndRecover()
      .then((sess) => {
        if (sess && sess.activeJourney) {
          setRecoveredSession(sess);
        }
      })
      .catch(() => {});
  }, [fetchDashboardData, hydrateProgress, checkExistingGpsAndNearby]);

  useEffect(() => {
    if (lastAcquiredCoords && gpsStatus !== 'DENIED') {
      setLiveGpsCoords({
        latitude: lastAcquiredCoords.latitude,
        longitude: lastAcquiredCoords.longitude,
        accuracy: lastAcquiredCoords.accuracy,
      });
      setGpsPermState('granted');
      fetchNearbyStops(lastAcquiredCoords.latitude, lastAcquiredCoords.longitude);
    }
  }, [lastAcquiredCoords?.latitude, lastAcquiredCoords?.longitude, gpsStatus, fetchNearbyStops]);

  useEffect(() => {
    if (gpsStatus === 'DENIED') {
      setLiveGpsCoords(null);
      setGpsPermState('denied');
    } else if (gpsStatus === 'UNAVAILABLE' || gpsStatus === 'TIMEOUT') {
      setLiveGpsCoords(null);
      setGpsPermState('unavailable');
    } else if (gpsStatus === 'SUCCESS' || gpsStatus === 'RESOLVING') {
      setGpsPermState('granted');
    }
  }, [gpsStatus]);

  const effectiveGpsCoords = liveGpsCoords || lastAcquiredCoords;
  const isGuest = !user || Boolean(user.is_guest);
  const avatarInitials = getUserAvatarInitials(user?.full_name, user?.email, isGuest);
  const unlockedBadgesCount = badges.filter((b) => b.unlocked).length;

  const gpsPlannerFallback: PlannerLocation | null = useMemo(() => {
    if (!effectiveGpsCoords) return null;
    const accuracy =
      typeof effectiveGpsCoords.accuracy === 'number' && Number.isFinite(effectiveGpsCoords.accuracy)
        ? effectiveGpsCoords.accuracy
        : null;
    const isApproxGps = accuracy !== null && accuracy > 50;
    const gpsPrecision = originObject?.snapped
      ? 'bus_stop'
      : isApproxGps
        ? accuracy > 150
          ? 'area_centroid'
          : 'street'
        : 'street';
    return {
      id: originObject?.bus_stop_id || 'gps-current',
      name: originSource === 'gps' && originObject?.name ? originObject.name : 'Current location',
      subtitle: originObject?.resolved_address || 'Your current GPS location',
      latitude: effectiveGpsCoords.latitude,
      longitude: effectiveGpsCoords.longitude,
      category: originObject?.snapped ? 'bus_stop' : 'place',
      categoryLabel: originObject?.snapped ? 'Bus stop' : 'Current location',
      precision: gpsPrecision,
      isExact: Boolean(originObject?.snapped),
      needsPinConfirmation: isApproxGps,
      isTransitStop: Boolean(originObject?.snapped && originObject?.bus_stop_id),
      busStopId: originObject?.snapped ? originObject?.bus_stop_id || null : null,
      source: 'gps',
    };
  }, [effectiveGpsCoords, originObject, originSource]);

  const handleRequestGpsFromHome = async () => {
    setPlannerHint(null);
    setOriginCurrentLocation();
    setActiveField(null);
    clearSearch();
    await requestLocation();
  };

  const handleOriginTextChange = (text: string) => {
    setPlannerHint(null);
    setActiveField('origin');
    setOriginText(text);
    if (text.trim() === '') {
      clearOrigin();
      clearSearch();
    } else {
      setQuery(text, effectiveGpsCoords);
    }
  };

  const handleDestTextChange = (text: string) => {
    setPlannerHint(null);
    setActiveField('destination');
    setDestText(text);
    if (text.trim() === '') {
      clearDestination();
      clearSearch();
    } else {
      setQuery(text, effectiveGpsCoords);
    }
  };

  const openMapPinPicker = (field: 'origin' | 'destination', seed: SearchResult | null) => {
    Keyboard.dismiss();
    setPinTargetField(field);
    if (seed) {
      setPinSeedLocation(normalizeSearchResult(seed));
    } else if (field === 'origin' && origin) {
      setPinSeedLocation(
        normalizeSearchResult({
          id: origin.id,
          name: origin.name,
          subtitle: origin.subtitle,
          category: origin.category,
          precision: origin.precision,
          latitude: origin.latitude,
          longitude: origin.longitude,
          is_transit_stop: origin.isTransitStop,
          bus_stop_id: origin.busStopId,
        })
      );
    } else if (field === 'destination' && destination) {
      setPinSeedLocation(
        normalizeSearchResult({
          id: destination.id,
          name: destination.name,
          subtitle: destination.subtitle,
          category: destination.category,
          precision: destination.precision,
          latitude: destination.latitude,
          longitude: destination.longitude,
          is_transit_stop: destination.isTransitStop,
          bus_stop_id: destination.busStopId,
        })
      );
    } else if (effectiveGpsCoords) {
      setPinSeedLocation(
        normalizeSearchResult({
          id: `pin:${effectiveGpsCoords.latitude.toFixed(5)},${effectiveGpsCoords.longitude.toFixed(5)}`,
          name: field === 'origin' ? 'Choose starting spot' : 'Choose destination on map',
          subtitle: 'Tap or drag the pin to the exact place',
          category: 'address',
          precision: 'area_centroid',
          latitude: effectiveGpsCoords.latitude,
          longitude: effectiveGpsCoords.longitude,
          is_transit_stop: false,
        })
      );
    } else {
      setPinSeedLocation(null);
    }
    setPinModalVisible(true);
  };

  const handleConfirmPin = async (confirmed: SearchResult) => {
    setPinModalVisible(false);
    const normalized = normalizeSearchResult(confirmed);
    const plannerLoc = searchResultToPlannerLocation(normalized, 'map_pin');

    if (pinTargetField === 'origin') {
      setOriginLocation(plannerLoc);
      setOriginText(plannerLoc.name);
    } else {
      setDestinationLocation(plannerLoc);
      setDestText(plannerLoc.name);
      await saveToHistory(normalized, 'Home_Search');
    }
    setActiveField(null);
    clearSearch();
    setPlannerHint(null);
  };

  const handleSwapEndpoints = () => {
    setPlannerHint(null);
    setActiveField(null);
    clearSearch();
    swapEndpoints(gpsPlannerFallback);
  };

  const launchRoutingForDestination = async (targetDest: PlannerLocation) => {
    await addRecentDestinationLocal({
      id: targetDest.id,
      name: targetDest.name,
      address: targetDest.subtitle || targetDest.name,
      latitude: targetDest.latitude,
      longitude: targetDest.longitude,
      category: targetDest.category,
      isTransitStop: targetDest.isTransitStop,
      busStopId: targetDest.busStopId,
    });

    const destIdParam = targetDest.isTransitStop ? targetDest.busStopId : null;

    if (!useCurrentLocation && origin) {
      const manualOrigin = {
        id: origin.isTransitStop ? origin.busStopId : null,
        name: origin.name,
        latitude: origin.latitude,
        longitude: origin.longitude,
        type: origin.isTransitStop ? 'Bus Stop' : 'Custom',
        accuracy_meters: 10,
        snapped: origin.isTransitStop,
        distance_to_bus_stop: origin.isTransitStop ? 0 : null,
        bus_stop_id: origin.isTransitStop ? origin.busStopId : null,
        confidence_score: 1.0,
        resolved_address: origin.subtitle || origin.name,
      };
      await setManualOrigin(manualOrigin);
      navigation.navigate('RouteSelection', {
        origin: manualOrigin,
        originSource: 'manual',
        destinationId: destIdParam,
        destinationName: targetDest.name,
        destinationLat: targetDest.latitude,
        destinationLng: targetDest.longitude,
      });
      return;
    }

    if (useCurrentLocation && effectiveGpsCoords) {
      const canUseSnappedStop =
        originSource === 'gps' &&
        Boolean(originObject) &&
        (!originObject?.snapped ||
          (typeof originObject.distance_to_bus_stop === 'number' &&
            originObject.distance_to_bus_stop <= GPS_ORIGIN_MAX_SNAP_METERS));
      const gpsOrigin =
        canUseSnappedStop && originObject
          ? originObject
          : {
              id: null,
              name:
                originObject?.snapped && originObject?.name
                  ? `Current location (near ${originObject.name})`
                  : 'Current location',
              latitude: effectiveGpsCoords.latitude,
              longitude: effectiveGpsCoords.longitude,
              type: 'Custom',
              accuracy_meters: effectiveGpsCoords.accuracy,
              snapped: false,
              distance_to_bus_stop: originObject?.distance_to_bus_stop ?? null,
              bus_stop_id: null,
              confidence_score: 90,
              resolved_address: 'Your current GPS location',
            };
      navigation.navigate('RouteSelection', {
        origin: gpsOrigin,
        originSource: 'gps',
        passengerStartCoords: {
          latitude: effectiveGpsCoords.latitude,
          longitude: effectiveGpsCoords.longitude,
        },
        destinationId: destIdParam,
        destinationName: targetDest.name,
        destinationLat: targetDest.latitude,
        destinationLng: targetDest.longitude,
      });
      return;
    }

    if (useCurrentLocation) {
      navigation.navigate('LocationAcquisition', {
        destinationId: destIdParam,
        destinationName: targetDest.name,
        destinationLat: targetDest.latitude,
        destinationLng: targetDest.longitude,
      });
      return;
    }

    setPlannerHint('Enter a starting address, choose a point on the map, or tap GPS.');
    originInputRef.current?.focus();
  };

  const handleFieldFocus = (field: 'origin' | 'destination') => {
    if (activeField !== field) {
      clearSearch();
      setActiveField(field);
      const existingText = field === 'origin' ? originText.trim() : destText.trim();
      const alreadyConfirmed = field === 'origin' ? Boolean(origin) : Boolean(destination);
      if (existingText.length >= 2 && !alreadyConfirmed) {
        setQuery(existingText, effectiveGpsCoords);
      }
    }
  };

  const resolveTypedFieldOnSubmit = async (field: 'origin' | 'destination') => {
    const raw = (field === 'origin' ? originText : destText).trim();
    if (raw.length < 3) return;
    Keyboard.dismiss();
    if (activeField === field && suggestions.length > 0) {
      const top = suggestions[0];
      const seed =
        resolutionNote && !top.precision_note ? { ...top, precision_note: resolutionNote } : top;
      openMapPinPicker(field, seed);
      return;
    }
    setPlannerHint(null);
    setResolvingPlannerDest(true);
    try {
      const outcome = await resolveAddressNow(raw, effectiveGpsCoords);
      if (outcome.resolved && outcome.serviceAreaStatus !== 'outside_service_area') {
        const seed =
          outcome.resolutionNote && !outcome.resolved.precision_note
            ? { ...outcome.resolved, precision_note: outcome.resolutionNote }
            : outcome.resolved;
        openMapPinPicker(field, seed);
        return;
      }
      setPlannerHint(
        outcome.serviceAreaMessage ||
          outcome.resolutionNote ||
          (outcome.serviceAreaStatus === 'outside_service_area'
            ? 'Rydr currently supports journeys within Lagos State only. Enter a location in Lagos.'
            : `No match found for that ${field === 'origin' ? 'starting address' : 'destination'} in Lagos. Try adding street or estate name, or pick on the map.`)
      );
      setActiveField(field);
    } finally {
      setResolvingPlannerDest(false);
    }
  };

  const handlePlanJourneyPress = async () => {
    Keyboard.dismiss();

    // 1. If the passenger typed a custom starting address without picking from autocomplete yet, resolve it first
    const trimmedOrigin = originText.trim();
    if (!useCurrentLocation && !origin && trimmedOrigin.length >= 3) {
      await resolveTypedFieldOnSubmit('origin');
      return;
    }

    // 2. Resolve destination if typed without picking from autocomplete yet
    if (!destination) {
      const trimmedDest = destText.trim();
      if (trimmedDest.length >= 3) {
        await resolveTypedFieldOnSubmit('destination');
        return;
      }
      setPlannerHint('Enter a destination address, landmark or bus stop to plan your trip.');
      setActiveField('destination');
      destInputRef.current?.focus();
      return;
    }

    setPlannerHint(null);
    await launchRoutingForDestination(destination);
  };

  const handleSelectSavedOrRecent = async (loc: SavedLoc, source: 'saved' | 'recent') => {
    const plannerLoc: PlannerLocation = {
      id: loc.id || `${source}:${loc.latitude},${loc.longitude}`,
      name: loc.name || loc.address,
      subtitle: loc.address,
      latitude: loc.latitude,
      longitude: loc.longitude,
      category: (loc.category as any) || 'address',
      categoryLabel: source === 'saved' ? 'Saved place' : 'Recent',
      precision: loc.isTransitStop ? 'bus_stop' : source === 'saved' ? 'building' : 'street',
      isExact: Boolean(loc.isTransitStop || source === 'saved'),
      needsPinConfirmation: !loc.isTransitStop && source !== 'saved',
      isTransitStop: Boolean(loc.isTransitStop && loc.busStopId),
      busStopId: loc.isTransitStop ? loc.busStopId ?? null : null,
      source,
    };
    setDestinationLocation(plannerLoc);
    setDestText(plannerLoc.name);
    setActiveField(null);
    clearSearch();
    await launchRoutingForDestination(plannerLoc);
  };

  const handleSelectNearbyStop = async (stop: NearbyStop, asRole: 'origin' | 'destination') => {
    const plannerLoc: PlannerLocation = {
      id: stop.id,
      name: stop.name,
      subtitle: `${stop.category_label}${stop.administrative_area ? ` · ${stop.administrative_area}` : ''}`,
      latitude: stop.latitude,
      longitude: stop.longitude,
      category: stop.category === 'bus_terminal' ? 'bus_terminal' : 'bus_stop',
      categoryLabel: stop.category_label,
      precision: 'bus_stop',
      isTransitStop: true,
      busStopId: stop.id,
      source: 'nearby_stop',
    };

    if (asRole === 'origin') {
      setOriginLocation(plannerLoc);
      setOriginText(plannerLoc.name);
      setPlannerHint(null);
      return;
    }

    setDestinationLocation(plannerLoc);
    setDestText(plannerLoc.name);
    await launchRoutingForDestination(plannerLoc);
  };

  const handleOpenAddSaved = (preset: string | null = null) => {
    setEditingSavedPlace(null);
    setPresetSavedLabel(preset);
    setSavedModalVisible(true);
  };

  const handleOpenEditSaved = (loc: SavedLoc) => {
    setEditingSavedPlace(loc);
    setPresetSavedLabel(null);
    setSavedModalVisible(true);
  };

  const handleSavePlace = async (input: SavePlaceInput) => {
    await savePlace(input);
  };

  const activeQueryText =
    activeField === 'origin' ? originText : activeField === 'destination' ? destText : '';
  const showInlineAutocomplete = activeField !== null && activeQueryText.trim().length > 0;

  const gpsBanner = resolveGpsBannerState({
    permissionState: gpsPermState,
    gpsStatus,
    coords: effectiveGpsCoords,
    originName: originSource === 'gps' ? originObject?.name : null,
    errorMessage: gpsErrorMessage,
  });

  const originPlaceholder = useCurrentLocation
    ? gpsBanner.originPlaceholder
    : 'Enter starting address or stop';

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={isLoading}
            onRefresh={() => {
              fetchDashboardData();
              hydrateProgress();
              checkExistingGpsAndNearby();
            }}
            tintColor={theme.colors.primary}
          />
        }
      >
        <View style={styles.pageInner}>
          {/* 1. Refined Brand Header with Profile Avatar Button */}
          <View style={styles.topBar}>
            <View style={styles.brandGroup}>
              <RydrLogo size="sm" />
              <View style={[styles.cityPill, { backgroundColor: theme.colors.primarySoft }]}>
                <Text style={[styles.cityPillText, { color: theme.colors.primary }]}>Lagos</Text>
              </View>
            </View>

            <TouchableOpacity
              onPress={() => setProfileMenuVisible(true)}
              style={[
                styles.avatarBtn,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.borderStrong,
                },
                theme.shadows.sm,
              ]}
              accessibilityRole="button"
              accessibilityLabel="Open profile, milestones, and settings menu"
            >
              <View style={[styles.avatarInner, { backgroundColor: theme.colors.primarySoft }]}>
                <Text style={[styles.avatarInitials, { color: theme.colors.primary }]}>
                  {avatarInitials}
                </Text>
              </View>
            </TouchableOpacity>
          </View>

          {/* 2. Confident, Calm Primary Prompt */}
          <View style={styles.heroBlock}>
            <Text style={[styles.heroTitle, { color: theme.colors.text }]}>
              Where are you going?
            </Text>
            <Text style={[styles.heroSubtitle, { color: theme.colors.textSecondary }]}>
              Enter an address, landmark or bus stop to plan public transport across Lagos.
            </Text>
          </View>

          {isOffline && (
            <View
              style={[
                styles.banner,
                { backgroundColor: theme.colors.warningSoft, borderColor: theme.colors.warning },
              ]}
            >
              <Text style={[styles.bannerText, { color: theme.colors.warning }]}>
                You are offline. Saved places stored on this device remain available.
              </Text>
            </View>
          )}

          {(error || sessionExpired) && !isOffline && (
            <View
              style={[
                styles.banner,
                {
                  backgroundColor: theme.colors.errorSoft,
                  borderColor: theme.colors.error,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                },
              ]}
            >
              <Text style={[styles.bannerText, { color: theme.colors.error, flex: 1 }]}>
                {error || 'Sign in again to sync saved places across devices.'}
              </Text>
              {user && !user.is_guest ? (
                <TouchableOpacity
                  onPress={() => promptReauthenticate?.()}
                  accessibilityRole="button"
                  accessibilityLabel="Sign in again to sync saved places"
                >
                  <Text style={{ color: theme.colors.primary, fontWeight: '800', fontSize: 13 }}>
                    Sign In
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>
          )}

          {/* 3. A — Central Inline Journey Planner Card */}
          <View
            style={[
              styles.plannerCard,
              { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
              theme.shadows.md,
            ]}
          >
            <View style={styles.plannerFieldsRow}>
              {/* Visual Origin-to-Destination Route Rail */}
              <View style={styles.routeRail}>
                <View style={[styles.dotOrigin, { backgroundColor: theme.colors.primary }]} />
                <View style={[styles.railLine, { backgroundColor: theme.colors.borderStrong }]} />
                <View style={[styles.dotDest, { backgroundColor: theme.colors.secondary }]} />
              </View>

              <View style={styles.inputsStack}>
                {/* FROM FIELD */}
                <View
                  style={[
                    styles.fieldBox,
                    {
                      backgroundColor: theme.colors.surfaceSubtle,
                      borderColor:
                        activeField === 'origin' ? theme.colors.primary : 'transparent',
                    },
                  ]}
                >
                  <View style={styles.fieldInputCol}>
                    <Text style={[styles.microLabel, { color: theme.colors.textMuted }]}>FROM</Text>
                    <TextInput
                      ref={originInputRef}
                      style={[styles.fieldInput, { color: theme.colors.text }]}
                      placeholder={originPlaceholder}
                      placeholderTextColor={
                        useCurrentLocation && effectiveGpsCoords
                          ? theme.colors.primary
                          : theme.colors.textSecondary
                      }
                      value={originText}
                      onFocus={() => handleFieldFocus('origin')}
                      onChangeText={handleOriginTextChange}
                      onSubmitEditing={() => resolveTypedFieldOnSubmit('origin')}
                      returnKeyType="search"
                      autoCorrect={false}
                      accessibilityLabel="Starting address or bus stop"
                    />
                  </View>

                  {originText.length > 0 ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                      {origin && (
                        <TouchableOpacity
                          onPress={() => openMapPinPicker('origin', null)}
                          style={[
                            styles.gpsMiniChip,
                            {
                              backgroundColor: theme.colors.surface,
                              borderColor: theme.colors.border,
                            },
                          ]}
                          accessibilityRole="button"
                          accessibilityLabel="Adjust starting pin on map"
                        >
                          <Text style={[styles.gpsMiniChipText, { color: theme.colors.primary }]}>
                            Pin
                          </Text>
                        </TouchableOpacity>
                      )}
                      <TouchableOpacity
                        onPress={() => {
                          setOriginText('');
                          clearOrigin();
                          clearSearch();
                        }}
                        style={styles.inlineIconBtn}
                        accessibilityRole="button"
                        accessibilityLabel="Clear starting address"
                      >
                        <Text style={[styles.inlineIconText, { color: theme.colors.textMuted }]}>
                          ✕
                        </Text>
                      </TouchableOpacity>
                    </View>
                  ) : (
                    <TouchableOpacity
                      onPress={handleRequestGpsFromHome}
                      style={[
                        styles.gpsMiniChip,
                        {
                          backgroundColor:
                            useCurrentLocation && effectiveGpsCoords
                              ? theme.colors.primarySoft
                              : theme.colors.surface,
                          borderColor:
                            useCurrentLocation && effectiveGpsCoords
                              ? theme.colors.primary
                              : theme.colors.border,
                        },
                      ]}
                      accessibilityRole="button"
                      accessibilityLabel="Use current GPS location as starting point"
                    >
                      <Text
                        style={[
                          styles.gpsMiniChipText,
                          {
                            color:
                              useCurrentLocation && effectiveGpsCoords
                                ? theme.colors.primary
                                : theme.colors.textSecondary,
                          },
                        ]}
                      >
                        {gpsStatus === 'ACQUIRING' ? '...' : 'GPS'}
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>

                {/* TO FIELD */}
                <View
                  style={[
                    styles.fieldBox,
                    {
                      backgroundColor: theme.colors.surfaceSubtle,
                      borderColor:
                        activeField === 'destination' ? theme.colors.primary : 'transparent',
                    },
                  ]}
                >
                  <View style={styles.fieldInputCol}>
                    <Text style={[styles.microLabel, { color: theme.colors.textMuted }]}>TO</Text>
                    <TextInput
                      ref={destInputRef}
                      style={[styles.fieldInput, { color: theme.colors.text }]}
                      placeholder="Address, landmark or bus stop"
                      placeholderTextColor={theme.colors.textMuted}
                      value={destText}
                      onFocus={() => handleFieldFocus('destination')}
                      onChangeText={handleDestTextChange}
                      onSubmitEditing={() => resolveTypedFieldOnSubmit('destination')}
                      returnKeyType="search"
                      autoCorrect={false}
                      accessibilityLabel="Destination address, landmark or bus stop"
                    />
                  </View>

                  {destText.length > 0 && (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                      {destination && (
                        <TouchableOpacity
                          onPress={() => openMapPinPicker('destination', null)}
                          style={[
                            styles.gpsMiniChip,
                            {
                              backgroundColor: theme.colors.surface,
                              borderColor: theme.colors.border,
                            },
                          ]}
                          accessibilityRole="button"
                          accessibilityLabel="Adjust destination pin on map"
                        >
                          <Text style={[styles.gpsMiniChipText, { color: theme.colors.primary }]}>
                            Pin
                          </Text>
                        </TouchableOpacity>
                      )}
                      <TouchableOpacity
                        onPress={() => {
                          setDestText('');
                          clearDestination();
                          clearSearch();
                        }}
                        style={styles.inlineIconBtn}
                        accessibilityRole="button"
                        accessibilityLabel="Clear destination"
                      >
                        <Text style={[styles.inlineIconText, { color: theme.colors.textMuted }]}>
                          ✕
                        </Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </View>
              </View>

              {/* SWAP BUTTON */}
              <TouchableOpacity
                onPress={handleSwapEndpoints}
                style={[
                  styles.swapBtn,
                  { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Swap starting location and destination"
              >
                <Text style={[styles.swapBtnText, { color: theme.colors.text }]}>⇅</Text>
              </TouchableOpacity>
            </View>

            {/* Calm Reassurance / Guidance Hints */}
            {gpsBanner.showPermissionWarning &&
              gpsBanner.permissionWarningText &&
              useCurrentLocation &&
              !origin && (
                <Text style={[styles.helperNote, { color: theme.colors.textSecondary }]}>
                  {gpsBanner.permissionWarningText}
                </Text>
              )}

            {gpsBanner.statusWarningText && useCurrentLocation && !origin && (
              <Text style={[styles.helperNote, { color: theme.colors.warning }]}>
                {gpsBanner.statusWarningText}
              </Text>
            )}

            {plannerHint && (
              <Text style={[styles.helperNote, { color: theme.colors.error }]}>{plannerHint}</Text>
            )}

            {/* Inline Universal Autocomplete Panel */}
            {showInlineAutocomplete && (
              <View
                style={[
                  styles.autocompletePanel,
                  { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                ]}
              >
                {(providerMessage || resolutionNote) && !searchError && (
                  <View
                    style={[styles.inlineNotice, { backgroundColor: theme.colors.warningSoft }]}
                  >
                    <Text style={[styles.inlineNoticeText, { color: theme.colors.warning }]}>
                      {[resolutionNote, providerMessage].filter(Boolean).join(' · ')}
                    </Text>
                  </View>
                )}

                {searchError && (
                  <View
                    style={[styles.inlineErrorRow, { backgroundColor: theme.colors.errorSoft }]}
                  >
                    <Text
                      style={[styles.inlineNoticeText, { color: theme.colors.error, flex: 1 }]}
                    >
                      {searchError}
                    </Text>
                    <TouchableOpacity
                      onPress={() => retrySearch(effectiveGpsCoords)}
                      accessibilityRole="button"
                    >
                      <Text style={[styles.inlineRetryText, { color: theme.colors.error }]}>
                        Retry
                      </Text>
                    </TouchableOpacity>
                  </View>
                )}

                {isSearching && suggestions.length === 0 ? (
                  <View style={styles.autocompleteCenter}>
                    <ActivityIndicator size="small" color={theme.colors.primary} />
                    <Text style={[styles.autocompleteMuted, { color: theme.colors.textSecondary }]}>
                      Searching Lagos addresses and stops...
                    </Text>
                  </View>
                ) : suggestions.length > 0 ? (
                  <>
                    {suggestions.slice(0, 6).map((item) => (
                      <SearchResultItem
                        key={item.id}
                        result={item}
                        onPress={(res) =>
                          openMapPinPicker(
                            activeField === 'origin' ? 'origin' : 'destination',
                            res
                          )
                        }
                        onPreviewOnMap={(res) =>
                          openMapPinPicker(
                            activeField === 'origin' ? 'origin' : 'destination',
                            res
                          )
                        }
                      />
                    ))}
                    <View style={styles.autocompleteFooter}>
                      <TouchableOpacity
                        onPress={() =>
                          openMapPinPicker(
                            activeField === 'origin' ? 'origin' : 'destination',
                            null
                          )
                        }
                        accessibilityRole="button"
                      >
                        <Text style={[styles.dropPinLink, { color: theme.colors.primary }]}>
                          Not listed? Select location on map
                        </Text>
                      </TouchableOpacity>
                      {attribution && (
                        <Text style={[styles.attrText, { color: theme.colors.textMuted }]}>
                          {attribution}
                        </Text>
                      )}
                    </View>
                  </>
                ) : hasCompletedQuery && !isSearching ? (
                  <View style={styles.autocompleteEmpty}>
                    <Text style={[styles.autocompleteEmptyTitle, { color: theme.colors.text }]}>
                      {searchOffline
                        ? 'No internet connection'
                        : serviceAreaStatus === 'outside_service_area'
                          ? 'Outside Lagos service area'
                          : providerStatus === 'rate_limited'
                            ? 'Search temporarily rate limited'
                            : providerStatus === 'unavailable' || providerStatus === 'disabled'
                              ? 'Address search unavailable'
                              : 'No exact address found'}
                    </Text>
                    <Text
                      style={[styles.autocompleteMuted, { color: theme.colors.textSecondary }]}
                    >
                      {serviceAreaStatus === 'outside_service_area'
                        ? serviceAreaMessage ||
                          resolutionNote ||
                          'Rydr currently supports journeys within Lagos State only. Search a Lagos address or choose a point inside Lagos on the map.'
                        : providerStatus === 'rate_limited'
                          ? 'Too many address lookups in a short window. Wait a moment and retry, or drop a pin directly on the map.'
                          : resolutionNote ||
                            'Try searching the street, estate, or neighbourhood — or drop a pin directly on the map.'}
                    </Text>
                    <TouchableOpacity
                      style={[
                        styles.emptyMapBtn,
                        {
                          backgroundColor: theme.colors.primarySoft,
                          borderColor: theme.colors.primary,
                        },
                      ]}
                      onPress={() =>
                        openMapPinPicker(
                          activeField === 'origin' ? 'origin' : 'destination',
                          null
                        )
                      }
                      accessibilityRole="button"
                    >
                      <Text style={[styles.emptyMapBtnText, { color: theme.colors.primary }]}>
                        Select location on map
                      </Text>
                    </TouchableOpacity>
                  </View>
                ) : null}
              </View>
            )}

            {/* Utility Actions & Primary CTA */}
            <View style={styles.plannerFooter}>
              <TouchableOpacity
                onPress={() =>
                  openMapPinPicker(activeField === 'origin' ? 'origin' : 'destination', null)
                }
                style={[
                  styles.mapSecondaryBtn,
                  { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Pick location on map"
              >
                <Text style={[styles.mapSecondaryText, { color: theme.colors.text }]}>
                  Pick on map
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                onPress={handlePlanJourneyPress}
                disabled={resolvingPlannerDest}
                style={[
                  styles.planPrimaryBtn,
                  { backgroundColor: theme.colors.primary, opacity: resolvingPlannerDest ? 0.78 : 1 },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Plan my journey"
              >
                {resolvingPlannerDest ? (
                  <ActivityIndicator size="small" color={theme.colors.textOnPrimary} />
                ) : (
                  <Text style={[styles.planPrimaryText, { color: theme.colors.textOnPrimary }]}>
                    Plan my journey
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          </View>

          {/* Resumable Active Journey */}
          {recoveredSession?.activeJourney && (
            <View style={styles.section}>
              <ActiveJourneyCard
                journey={{
                  id: recoveredSession.sessionId,
                  origin_address: recoveredSession.activeJourney.origin_name || 'Starting location',
                  destination_address:
                    recoveredSession.activeJourney.destination_name || 'Destination',
                  status: recoveredSession.lifecycleState,
                  started_at: recoveredSession.startedAt || new Date().toISOString(),
                }}
                onPress={() =>
                  navigation.navigate('ActiveNavigation', {
                    journeySession: recoveredSession.activeJourney,
                  })
                }
              />
            </View>
          )}

          {!recoveredSession && activeJourneys.length > 0 && (
            <View style={styles.section}>
              <ActiveJourneyCard
                journey={activeJourneys[0]}
                onPress={() => navigation.navigate('DestinationSearch', { mode: 'destination' })}
              />
            </View>
          )}

          {/* Subtle Real Lagos Milestone Strip (ONLY shown after at least 1 genuinely completed trip) */}
          {completedTripsCount > 0 && (
            <TouchableOpacity
              onPress={() => setProfileMenuVisible(true)}
              style={[
                styles.progressStrip,
                { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
              ]}
              accessibilityRole="button"
              accessibilityLabel="View your Lagos journey milestones"
            >
              <View style={[styles.progressBadge, { backgroundColor: theme.colors.secondarySoft }]}>
                <Text style={[styles.progressBadgeText, { color: theme.colors.secondary }]}>
                  {unlockedBadgesCount}/{badges.length}
                </Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.progressTitle, { color: theme.colors.text }]}>
                  Your Lagos Journey
                </Text>
                <Text style={[styles.progressSub, { color: theme.colors.textSecondary }]}>
                  {completedTripsCount} completed {completedTripsCount === 1 ? 'trip' : 'trips'} ·{' '}
                  {mainlandAreas.length} Mainland · {islandAreas.length} Island
                </Text>
              </View>
              <Text style={[styles.progressChevron, { color: theme.colors.textMuted }]}>›</Text>
            </TouchableOpacity>
          )}

          {/* 4. B — Saved Places */}
          <View style={styles.section}>
            <View style={styles.sectionHeader}>
              <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>Saved places</Text>
              <TouchableOpacity
                onPress={() => handleOpenAddSaved(null)}
                accessibilityRole="button"
                accessibilityLabel="Add a saved place"
              >
                <Text style={[styles.sectionAction, { color: theme.colors.primary }]}>+ Add</Text>
              </TouchableOpacity>
            </View>

            {savedLocations.length > 0 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.horizontalScroll}
              >
                {savedLocations.map((loc, idx) => (
                  <SavedLocationCard
                    key={loc.id || idx}
                    location={loc}
                    onPress={() => handleSelectSavedOrRecent(loc, 'saved')}
                    onEdit={() => handleOpenEditSaved(loc)}
                  />
                ))}
              </ScrollView>
            ) : (
              <View
                style={[
                  styles.emptyBox,
                  { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                ]}
              >
                <Text style={[styles.emptyBoxText, { color: theme.colors.textSecondary }]}>
                  Save Home, Work or regular stops for one-tap planning.
                </Text>
                <View style={styles.quickAddRow}>
                  {(['Home', 'Work', 'School'] as const).map((preset) => (
                    <TouchableOpacity
                      key={preset}
                      onPress={() => handleOpenAddSaved(preset)}
                      style={[
                        styles.quickAddChip,
                        {
                          backgroundColor: theme.colors.surfaceSubtle,
                          borderColor: theme.colors.border,
                        },
                      ]}
                      accessibilityRole="button"
                      accessibilityLabel={`Add ${preset} address`}
                    >
                      <Text style={[styles.quickAddText, { color: theme.colors.primary }]}>
                        + Add {preset}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            )}
          </View>

          {/* 5. C — Recent Destinations */}
          <View style={styles.section}>
            <View style={styles.sectionHeader}>
              <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>
                Recent destinations
              </Text>
              {recentDestinations.length > 0 && (
                <TouchableOpacity
                  onPress={clearRecentDestinations}
                  accessibilityRole="button"
                  accessibilityLabel="Clear recent destinations"
                >
                  <Text style={[styles.sectionMutedAction, { color: theme.colors.textMuted }]}>
                    Clear
                  </Text>
                </TouchableOpacity>
              )}
            </View>

            {recentDestinations.length > 0 ? (
              <View
                style={[
                  styles.listCard,
                  { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                ]}
              >
                {recentDestinations.map((loc, idx) => (
                  <RecentDestinationItem
                    key={loc.id || idx}
                    location={loc}
                    isLast={idx === recentDestinations.length - 1}
                    onPress={() => handleSelectSavedOrRecent(loc, 'recent')}
                  />
                ))}
              </View>
            ) : (
              <View
                style={[
                  styles.emptyBox,
                  { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                ]}
              >
                <Text style={[styles.emptyBoxText, { color: theme.colors.textSecondary }]}>
                  Places you search and travel to will appear here.
                </Text>
              </View>
            )}
          </View>

          {/* 6. D — Stops Near You */}
          <View style={styles.section}>
            <View style={styles.sectionHeader}>
              <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>
                Stops near you
              </Text>
              {effectiveGpsCoords ? (
                <TouchableOpacity
                  onPress={() =>
                    fetchNearbyStops(effectiveGpsCoords.latitude, effectiveGpsCoords.longitude)
                  }
                  accessibilityRole="button"
                  accessibilityLabel="Refresh nearby stops"
                >
                  <Text style={[styles.sectionAction, { color: theme.colors.primary }]}>
                    Refresh
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>

            {!effectiveGpsCoords || gpsStatus === 'DENIED' ? (
              <View
                style={[
                  styles.emptyBox,
                  { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                ]}
              >
                <Text style={[styles.emptyBoxText, { color: theme.colors.textSecondary }]}>
                  {gpsBanner.nearbyEmptyText}
                </Text>
                <TouchableOpacity
                  onPress={handleRequestGpsFromHome}
                  style={[
                    styles.enableGpsBtn,
                    {
                      backgroundColor: theme.colors.primarySoft,
                      borderColor: theme.colors.primary,
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Enable location to find nearby stops"
                >
                  <Text style={[styles.enableGpsText, { color: theme.colors.primary }]}>
                    {gpsStatus === 'ACQUIRING' ? 'Checking location...' : 'Use my location'}
                  </Text>
                </TouchableOpacity>
              </View>
            ) : nearbyStopsLoading && nearbyStops.length === 0 ? (
              <View
                style={[
                  styles.emptyBox,
                  {
                    backgroundColor: theme.colors.surface,
                    borderColor: theme.colors.border,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                  },
                ]}
              >
                <ActivityIndicator size="small" color={theme.colors.primary} />
                <Text style={[styles.emptyBoxText, { color: theme.colors.textSecondary }]}>
                  Finding transit stops near your location...
                </Text>
              </View>
            ) : nearbyStopsError ? (
              <View
                style={[
                  styles.emptyBox,
                  { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                ]}
              >
                <Text style={[styles.emptyBoxText, { color: theme.colors.textSecondary }]}>
                  {nearbyStopsError}
                </Text>
              </View>
            ) : nearbyStops.length > 0 ? (
              <View
                style={[
                  styles.listCard,
                  { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                ]}
              >
                {nearbyStops.map((stop, idx) => (
                  <NearbyStopItem
                    key={stop.id}
                    stop={stop}
                    isLast={idx === nearbyStops.length - 1}
                    onSelectAsOrigin={(s) => handleSelectNearbyStop(s, 'origin')}
                    onSelectAsDestination={(s) => handleSelectNearbyStop(s, 'destination')}
                  />
                ))}
              </View>
            ) : (
              <View
                style={[
                  styles.emptyBox,
                  { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                ]}
              >
                <Text style={[styles.emptyBoxText, { color: theme.colors.textSecondary }]}>
                  No supported Rydr transit stops are within 5 km of your current position yet. You
                  can still search any Lagos address or hub above.
                </Text>
              </View>
            )}
          </View>
        </View>
      </ScrollView>

      {/* Top-Right Avatar Profile, Theme, Milestones & Settings Menu */}
      <ProfileMenuModal
        visible={profileMenuVisible}
        onClose={() => setProfileMenuVisible(false)}
        onOpenSettings={() => navigation.navigate('Settings')}
      />

      {/* Interactive Map Pin Confirmation & Adjustment */}
      <MapPinPickerModal
        visible={pinModalVisible}
        initialLocation={pinSeedLocation}
        title={
          pinTargetField === 'origin'
            ? 'Confirm starting location'
            : 'Confirm destination on map'
        }
        confirmLabel={
          pinTargetField === 'origin' ? 'Use as starting point' : 'Use as destination'
        }
        pinRole={pinTargetField}
        onClose={() => setPinModalVisible(false)}
        onConfirm={handleConfirmPin}
      />

      {/* Saved Places Add / Edit / Remove */}
      <SavedPlaceModal
        visible={savedModalVisible}
        editingPlace={editingSavedPlace}
        presetLabel={presetSavedLabel}
        biasCoords={effectiveGpsCoords}
        onClose={() => setSavedModalVisible(false)}
        onSave={handleSavePlace}
        onDelete={removeSavedPlace}
      />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  scrollContent: { flexGrow: 1, paddingBottom: 36 },
  pageInner: {
    width: '100%',
    paddingHorizontal: 18,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 14,
    paddingBottom: 10,
  },
  brandGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  cityPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  cityPillText: { fontSize: 11, fontWeight: '800', letterSpacing: 0.2 },
  avatarBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderWidth: 1,
    padding: 3,
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatarInner: {
    width: '100%',
    height: '100%',
    borderRadius: 18,
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatarInitials: { fontSize: 14, fontWeight: '800', letterSpacing: 0.2 },
  heroBlock: { paddingTop: 6, paddingBottom: 14, gap: 4 },
  heroTitle: { fontSize: 25, fontWeight: '800', letterSpacing: -0.5 },
  heroSubtitle: { fontSize: 13.5, lineHeight: 19 },
  banner: {
    marginBottom: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
  },
  bannerText: { fontSize: 12, fontWeight: '600', lineHeight: 17 },
  plannerCard: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 14,
    gap: 10,
    marginBottom: 22,
  },
  plannerFieldsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  routeRail: {
    width: 14,
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 20,
    alignSelf: 'stretch',
  },
  dotOrigin: { width: 10, height: 10, borderRadius: 5 },
  railLine: { width: 2, flex: 1, marginVertical: 4, borderRadius: 1 },
  dotDest: { width: 10, height: 10, borderRadius: 3 },
  inputsStack: { flex: 1, gap: 8 },
  fieldBox: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 13,
    borderWidth: 1.5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    minHeight: 52,
    gap: 8,
  },
  fieldInputCol: { flex: 1 },
  microLabel: { fontSize: 10, fontWeight: '800', letterSpacing: 0.6 },
  fieldInput: { fontSize: 14.5, fontWeight: '600', paddingVertical: 2 },
  inlineIconBtn: { width: 26, height: 26, justifyContent: 'center', alignItems: 'center' },
  inlineIconText: { fontSize: 14, fontWeight: '700' },
  gpsMiniChip: {
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
  },
  gpsMiniChipText: { fontSize: 11, fontWeight: '800' },
  swapBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  swapBtnText: { fontSize: 17, fontWeight: '800' },
  helperNote: { fontSize: 12, lineHeight: 17, fontWeight: '500' },
  autocompletePanel: {
    borderRadius: 14,
    borderWidth: 1,
    overflow: 'hidden',
  },
  inlineNotice: { paddingHorizontal: 12, paddingVertical: 8 },
  inlineErrorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 9,
    gap: 8,
  },
  inlineNoticeText: { fontSize: 12, fontWeight: '600', lineHeight: 16 },
  inlineRetryText: { fontSize: 12, fontWeight: '800' },
  autocompleteCenter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
    gap: 10,
  },
  autocompleteMuted: { fontSize: 13, textAlign: 'center', lineHeight: 18 },
  autocompleteEmpty: {
    padding: 16,
    alignItems: 'center',
    gap: 8,
  },
  autocompleteEmptyTitle: { fontSize: 15, fontWeight: '800' },
  emptyMapBtn: {
    marginTop: 4,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
  },
  emptyMapBtnText: { fontSize: 13, fontWeight: '800' },
  autocompleteFooter: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    alignItems: 'center',
    gap: 4,
  },
  dropPinLink: { fontSize: 13, fontWeight: '700' },
  attrText: { fontSize: 10, textAlign: 'center' },
  plannerFooter: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 2,
  },
  mapSecondaryBtn: {
    minHeight: 46,
    paddingHorizontal: 13,
    borderRadius: 13,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  mapSecondaryText: { fontSize: 13, fontWeight: '700' },
  planPrimaryBtn: {
    flex: 1,
    minHeight: 46,
    borderRadius: 13,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  planPrimaryText: { fontSize: 15, fontWeight: '800' },
  progressStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 13,
    borderRadius: 16,
    borderWidth: 1,
    gap: 12,
    marginBottom: 22,
  },
  progressBadge: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
  },
  progressBadgeText: { fontSize: 12, fontWeight: '800' },
  progressTitle: { fontSize: 14, fontWeight: '800' },
  progressSub: { fontSize: 12, marginTop: 1 },
  progressChevron: { fontSize: 20, fontWeight: '600' },
  section: { marginBottom: 22 },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  sectionTitle: { fontSize: 16, fontWeight: '800', letterSpacing: -0.2 },
  sectionAction: { fontSize: 13, fontWeight: '800' },
  sectionMutedAction: { fontSize: 12, fontWeight: '700' },
  horizontalScroll: { gap: 10, paddingRight: 10 },
  listCard: {
    borderRadius: 16,
    paddingHorizontal: 14,
    borderWidth: 1,
  },
  emptyBox: {
    padding: 14,
    borderRadius: 15,
    borderWidth: 1,
    gap: 10,
  },
  emptyBoxText: { fontSize: 13, lineHeight: 19 },
  quickAddRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  quickAddChip: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 10,
    borderWidth: 1,
  },
  quickAddText: { fontSize: 12, fontWeight: '800' },
  enableGpsBtn: {
    alignSelf: 'flex-start',
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  enableGpsText: { fontSize: 13, fontWeight: '800' },
});
