import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  SafeAreaView,
  ScrollView,
  ActivityIndicator,
  Linking,
  Alert,
  Platform,
  Vibration,
} from 'react-native';
import { AppModal } from '../../components/layout/AppModal';
import { SafetyAndShareModal } from '../../components/navigation/SafetyAndShareModal';
import {
  createStoppedShareSession,
  TrustedShareSession,
} from '../../utils/safetySharing';
import { useProgressStore, AchievementBadge } from '../../store/useProgressStore';
import { useNavigation } from '@react-navigation/native';
import { JourneyObject } from '../../types/routing';
import {
  NavigationController,
  NavigationSnapshot,
  NavigationState,
} from '../../services/navigation/NavigationController';
import {
  formatDistanceHuman,
  JourneyStage,
} from '../../services/navigation/JourneyStageEngine';
import {
  buildExternalWalkingUrl,
  fetchWalkingDirections,
  shouldRecalculateWalkingRoute,
  WalkingDirectionsResult,
} from '../../services/navigation/WalkingDirectionsService';
import {
  JourneyMapAdapter,
  JourneyMapAdapterRef,
  WalkingPathOverlay,
} from '../../components/map/JourneyMapAdapter';
import { JourneyLifecycleManager } from '../../services/lifecycle/JourneyLifecycleManager';
import { PermissionOrchestrator } from '../../services/permissions/PermissionOrchestrator';
import { NotificationDecisionEngine } from '../../services/notifications/NotificationDecisionEngine';
import { RoutingRepository } from '../../repositories/RoutingRepository';
import { VoiceGuidanceService } from '../../services/voice/VoiceGuidanceService';
import {
  NavigationPresentationMode,
  useSettingsStore,
} from '../../store/useSettingsStore';
import { useAppTheme } from '../../components/ThemeProvider';
import { MODE_COLORS } from '../../constants/theme';

interface ActiveNavigationScreenProps {
  route: any;
}

function getStageBadgeText(stage: JourneyStage): string {
  switch (stage.kind) {
    case 'access_to_boarding':
      return 'STAGE 1 · HEAD TO STOP';
    case 'boarding':
      return stage.isTransferBoarding ? 'TRANSFER · BOARDING' : 'BOARDING';
    case 'in_transit':
      return 'ON BOARD · LIVE TRACKING';
    case 'transfer_walk':
      return 'TRANSFER · WALK TO NEXT STOP';
    case 'final_walk':
      return 'FINAL APPROACH · WALK';
    case 'arrived':
      return 'ARRIVED';
    default:
      return 'ACTIVE TRIP';
  }
}

/**
 * Step-by-step Lagos Passenger Navigation Companion:
 * - Tracks the PASSENGER's own device GPS (never vehicles).
 * - Guides Stages A (access to stop) -> B (boarding) -> C (in-transit tracking & alighting cue)
 *   -> D (transfer walk & next vehicle) -> E (final walk & arrival).
 * - Requires explicit passenger confirmation for boarding and alighting.
 */
export const ActiveNavigationScreen: React.FC<ActiveNavigationScreenProps> = ({ route }) => {
  const navigation = useNavigation<any>();
  const { theme } = useAppTheme();
  const {
    voiceGuidanceEnabled,
    setVoiceGuidanceEnabled,
    vibrationAlertsEnabled,
    setVibrationAlertsEnabled,
    navigationPresentationMode,
    setNavigationPresentationMode,
  } = useSettingsStore();

  const initialJourney: JourneyObject | undefined = route?.params?.journeySession;
  const originSource: 'gps' | 'manual' | 'cached' | null = route?.params?.originSource ?? null;
  const passengerStartCoords: { latitude: number; longitude: number } | null =
    route?.params?.passengerStartCoords ?? null;
  const destinationId: string | null = route?.params?.destinationId ?? null;
  const destinationName: string | null =
    route?.params?.destinationName ?? initialJourney?.destination_name ?? null;
  const destinationLat: number | null =
    route?.params?.destinationLat ?? initialJourney?.legs?.slice(-1)?.[0]?.end_lat ?? null;
  const destinationLng: number | null =
    route?.params?.destinationLng ?? initialJourney?.legs?.slice(-1)?.[0]?.end_lng ?? null;

  const [activeJourney, setActiveJourney] = useState<JourneyObject | undefined>(initialJourney);
  const [snapshot, setSnapshot] = useState<NavigationSnapshot | null>(null);
  const [walkingDirections, setWalkingDirections] = useState<WalkingDirectionsResult | null>(null);
  const [loadingWalk, setLoadingWalk] = useState(false);
  const [recalculatingWalk, setRecalculatingWalk] = useState(false);

  const lastWalkFetchAtRef = useRef<number>(0);
  const lastWalkOriginRef = useRef<{ latitude: number; longitude: number } | null>(null);
  const walkingDirectionsRef = useRef<WalkingDirectionsResult | null>(null);
  const walkRecalcInFlightRef = useRef<boolean>(false);

  const [followUser, setFollowUser] = useState(false);
  const [mapExpanded, setMapExpanded] = useState(false);
  const [showAllStages, setShowAllStages] = useState(false);
  const [presentationMode, setPresentationMode] = useState<NavigationPresentationMode>(
    navigationPresentationMode || 'standard'
  );
  const [audioPeekMap, setAudioPeekMap] = useState(false);
  const [showSafetyModal, setShowSafetyModal] = useState(false);
  const [shareSession, setShareSession] = useState<TrustedShareSession>(() =>
    createStoppedShareSession()
  );

  const triggerNavigationVibration = useCallback((kind: 'cue' | 'warning') => {
    if (Platform.OS === 'web') return;
    try {
      Vibration.vibrate(kind === 'warning' ? [0, 180, 90, 180] : [0, 120]);
    } catch {
      // Vibration unavailable on this host
    }
  }, []);

  const [showRerouteModal, setShowRerouteModal] = useState(false);
  const [isRerouting, setIsRerouting] = useState(false);
  const [rerouteError, setRerouteError] = useState<string | null>(null);
  const [rerouteCandidates, setRerouteCandidates] = useState<JourneyObject[]>([]);
  const [unlockedBadges, setUnlockedBadges] = useState<AchievementBadge[]>([]);
  const recordedCompletionRef = useRef<string | null>(null);
  const { recordCompletedJourney, completedTripsCount, mainlandAreas, islandAreas } =
    useProgressStore();

  const mapRef = useRef<JourneyMapAdapterRef>(null);
  const sheetScrollRef = useRef<ScrollView>(null);
  const controllerRef = useRef<NavigationController | null>(null);
  const repository = useMemo(() => new RoutingRepository(), []);

  useEffect(() => {
    if (!activeJourney) return;

    let cancelled = false;
    let unsubSnap: (() => void) | null = null;
    const controller = new NavigationController(activeJourney, {
      hasLivePassengerGps: originSource === 'gps' && Boolean(passengerStartCoords),
      passengerStartCoords,
      destinationLat,
      destinationLng,
      destinationName,
    });
    controller.setAlertOptions({
      vibrationEnabled: useSettingsStore.getState().vibrationAlertsEnabled,
      onHapticAlert: triggerNavigationVibration,
    });
    controllerRef.current = controller;

    unsubSnap = controller.subscribe((nextSnap) => {
      if (!cancelled) {
        setSnapshot(nextSnap);
        if (nextSnap.state === NavigationState.ARRIVED) {
          JourneyLifecycleManager.getInstance().markCompleted().catch(() => {});
          if (recordedCompletionRef.current !== activeJourney.id) {
            recordedCompletionRef.current = activeJourney.id;
            recordCompletedJourney(activeJourney)
              .then((res) => {
                if (!cancelled && res.newlyUnlockedBadges.length > 0) {
                  setUnlockedBadges(res.newlyUnlockedBadges);
                }
              })
              .catch(() => {});
          }
        }
      }
    });

    const boot = async () => {
      await PermissionOrchestrator.getInstance().checkCapabilities();
      if (cancelled) return;
      NotificationDecisionEngine.getInstance();
      controller.start();
      JourneyLifecycleManager.getInstance().startNavigation(controller).catch(() => {});
    };
    boot();

    return () => {
      cancelled = true;
      unsubSnap?.();
      controller.stop();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [activeJourney?.id]);

  useEffect(() => {
    controllerRef.current?.setAlertOptions({
      vibrationEnabled: vibrationAlertsEnabled,
      onHapticAlert: triggerNavigationVibration,
    });
  }, [vibrationAlertsEnabled, triggerNavigationVibration]);

  const handleSelectPresentationMode = useCallback(
    (nextMode: NavigationPresentationMode) => {
      setPresentationMode(nextMode);
      setNavigationPresentationMode(nextMode);
      if (nextMode === 'immersive') {
        setMapExpanded(true);
        setAudioPeekMap(false);
        setFollowUser(true);
      } else if (nextMode === 'audio_first') {
        setMapExpanded(false);
        setAudioPeekMap(false);
      } else {
        setMapExpanded(false);
        setAudioPeekMap(false);
      }
      sheetScrollRef.current?.scrollTo({ y: 0, animated: false });
    },
    [setNavigationPresentationMode]
  );

  const currentStage = snapshot?.currentStage ?? null;
  const passengerLocation = snapshot?.passengerLocation ?? null;
  const navState = snapshot?.state ?? NavigationState.INITIALIZING;

  // Fetch genuine pedestrian walking directions ONCE whenever a walking stage (A, D, or E) becomes active
  useEffect(() => {
    if (!currentStage || !currentStage.needsWalkingDirections) {
      setWalkingDirections(null);
      walkingDirectionsRef.current = null;
      lastWalkFetchAtRef.current = 0;
      lastWalkOriginRef.current = null;
      walkRecalcInFlightRef.current = false;
      setLoadingWalk(false);
      setRecalculatingWalk(false);
      controllerRef.current?.setActiveWalkingDirections(null, null);
      return;
    }

    const fromLat = passengerLocation?.latitude ?? currentStage.startLat;
    const fromLng = passengerLocation?.longitude ?? currentStage.startLng;
    if (typeof fromLat !== 'number' || typeof fromLng !== 'number') {
      setWalkingDirections(null);
      walkingDirectionsRef.current = null;
      return;
    }

    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let active = true;
    setLoadingWalk(true);
    setRecalculatingWalk(false);
    lastWalkFetchAtRef.current = Date.now();
    lastWalkOriginRef.current = { latitude: fromLat, longitude: fromLng };

    fetchWalkingDirections(fromLat, fromLng, currentStage.targetLat, currentStage.targetLng, {
      signal: ac?.signal,
    }).then((result) => {
      if (!active) return;
      setLoadingWalk(false);
      setWalkingDirections(result);
      walkingDirectionsRef.current = result;
      controllerRef.current?.setActiveWalkingDirections(
        result.isRoadRouted ? result.coordinates : null,
        result.isRoadRouted ? result.steps : null
      );
    });

    return () => {
      active = false;
      ac?.abort();
    };
  }, [currentStage?.id]);

  // Recalculate in-app walking route ONLY on meaningful deviation off path (never on routine GPS ticks)
  useEffect(() => {
    if (
      !currentStage ||
      !currentStage.needsWalkingDirections ||
      !passengerLocation ||
      loadingWalk ||
      walkRecalcInFlightRef.current
    ) {
      return;
    }

    const existing = walkingDirectionsRef.current;
    const decision = shouldRecalculateWalkingRoute({
      currentLocation: passengerLocation,
      activeRouteCoords: existing?.isRoadRouted ? existing.coordinates : null,
      destinationLat: currentStage.targetLat,
      destinationLng: currentStage.targetLng,
      lastFetchTimestampMs: lastWalkFetchAtRef.current,
      lastFetchOrigin: lastWalkOriginRef.current,
    });

    if (!decision.shouldRecalculate) {
      return;
    }

    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let active = true;
    walkRecalcInFlightRef.current = true;
    setRecalculatingWalk(true);
    lastWalkFetchAtRef.current = Date.now();
    lastWalkOriginRef.current = {
      latitude: passengerLocation.latitude,
      longitude: passengerLocation.longitude,
    };

    fetchWalkingDirections(
      passengerLocation.latitude,
      passengerLocation.longitude,
      currentStage.targetLat,
      currentStage.targetLng,
      { signal: ac?.signal }
    ).then((result) => {
      walkRecalcInFlightRef.current = false;
      if (!active) return;
      setRecalculatingWalk(false);
      // Preserve existing road-routed geometry if a transient recalculation fails
      if (result.isRoadRouted || !walkingDirectionsRef.current?.isRoadRouted) {
        setWalkingDirections(result);
        walkingDirectionsRef.current = result;
        controllerRef.current?.setActiveWalkingDirections(
          result.isRoadRouted ? result.coordinates : null,
          result.isRoadRouted ? result.steps : null
        );
      }
    });

    return () => {
      active = false;
      walkRecalcInFlightRef.current = false;
      ac?.abort();
    };
  }, [
    passengerLocation?.latitude,
    passengerLocation?.longitude,
    currentStage?.id,
    loadingWalk,
  ]);

  const walkingOverlay: WalkingPathOverlay | null = useMemo(() => {
    if (!walkingDirections || !walkingDirections.isRoadRouted) return null;
    return {
      coordinates: walkingDirections.coordinates,
      isRoadRouted: true,
      label: currentStage?.title || 'Walking path',
    };
  }, [walkingDirections, currentStage?.title]);

  const handleConfirmStage = useCallback(() => {
    controllerRef.current?.confirmCurrentStage();
  }, []);

  const handleStepBack = useCallback(() => {
    controllerRef.current?.stepBackStage();
  }, []);

  const handleToggleVoice = useCallback(async () => {
    const next = !voiceGuidanceEnabled;
    await setVoiceGuidanceEnabled(next);
    if (!next) {
      VoiceGuidanceService.getInstance().stop();
    }
  }, [voiceGuidanceEnabled, setVoiceGuidanceEnabled]);

  const handleRecenterOnPassenger = useCallback(() => {
    if (!passengerLocation) {
      controllerRef.current?.retryGpsTracking();
      return;
    }
    setFollowUser(true);
    mapRef.current?.recenterToUser();
  }, [passengerLocation]);

  const handleOpenExternalWalkingDirections = useCallback(async () => {
    if (!currentStage) return;
    const url =
      walkingDirections?.externalDirectionsUrl ||
      buildExternalWalkingUrl(
        passengerLocation?.latitude ?? currentStage.startLat,
        passengerLocation?.longitude ?? currentStage.startLng,
        currentStage.targetLat,
        currentStage.targetLng
      );
    try {
      await Linking.openURL(url);
    } catch {
      Alert.alert(
        'Unable to Open Maps',
        'Could not launch an external maps app on this device.'
      );
    }
  }, [currentStage, walkingDirections, passengerLocation]);

  const handleRerouteRequest = async () => {
    if (!activeJourney) return;
    setIsRerouting(true);
    setRerouteError(null);

    const activeLeg = activeJourney.legs[currentStage?.legIndex ?? 0] ?? activeJourney.legs[0];
    const lat = passengerLocation?.latitude ?? activeLeg?.start_lat ?? 6.5095;
    const lng = passengerLocation?.longitude ?? activeLeg?.start_lng ?? 3.3711;

    const result = await repository.rerouteJourney({
      currentLat: lat,
      currentLng: lng,
      destStopId: destinationId,
      destLat: destinationLat,
      destLng: destinationLng,
      previousJourneyId: activeJourney.id,
    });

    setIsRerouting(false);
    if (result.journeys.length === 0) {
      setRerouteError(result.errorMessage || 'Could not compute an updated route right now.');
      return;
    }

    setRerouteCandidates(result.journeys);
  };

  const handleAcceptReroute = async (newJourney: JourneyObject) => {
    setShowRerouteModal(false);
    setRerouteCandidates([]);
    await JourneyLifecycleManager.getInstance().confirmJourney(newJourney);
    setActiveJourney(newJourney);
  };

  const handleExitJourney = async () => {
    controllerRef.current?.stop();
    await JourneyLifecycleManager.getInstance().abandonJourney();
    navigation.navigate('Home');
  };

  if (!activeJourney) {
    return (
      <SafeAreaView
        style={[
          styles.container,
          {
            backgroundColor: theme.colors.background,
            justifyContent: 'center',
            alignItems: 'center',
            padding: 24,
          },
        ]}
      >
        <Text style={[styles.heroAction, { color: theme.colors.text }]}>No Active Journey</Text>
        <TouchableOpacity
          style={[
            styles.primaryBtn,
            { backgroundColor: theme.colors.primary, marginTop: 16, paddingHorizontal: 24 },
          ]}
          onPress={() => navigation.navigate('Home')}
        >
          <Text style={[styles.primaryBtnText, { color: theme.colors.textOnPrimary }]}>
            Return Home
          </Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  const stages = snapshot?.stages ?? [];
  const currentStageIdx = snapshot?.currentStageIndex ?? 0;
  const progress = snapshot?.progress;
  const hasCompleted = navState === NavigationState.ARRIVED || currentStage?.kind === 'arrived';

  if (hasCompleted) {
    return (
      <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
        <ScrollView contentContainerStyle={styles.completedWrap}>
          <View style={[styles.completedBadge, { backgroundColor: theme.colors.primarySoft }]}>
            <Text style={[styles.completedCheck, { color: theme.colors.primary }]}>✓</Text>
          </View>
          <Text style={[styles.completedTitle, { color: theme.colors.text }]}>
            Journey Completed
          </Text>
          <Text style={[styles.completedSub, { color: theme.colors.textSecondary }]}>
            You have arrived at{' '}
            {destinationName || activeJourney.destination_name || activeJourney.legs.slice(-1)[0]?.end_name}
          </Text>

          {unlockedBadges.length > 0 && (
            <View
              style={[
                styles.milestoneCard,
                {
                  backgroundColor: theme.colors.secondarySoft,
                  borderColor: theme.colors.secondary,
                },
              ]}
            >
              <Text style={[styles.milestoneEyebrow, { color: theme.colors.secondary }]}>
                LAGOS MILESTONE UNLOCKED
              </Text>
              {unlockedBadges.map((badge) => (
                <View key={badge.id} style={styles.milestoneRow}>
                  <View style={[styles.milestoneTag, { backgroundColor: theme.colors.surface }]}>
                    <Text style={[styles.milestoneTagText, { color: theme.colors.primary }]}>
                      {badge.tag}
                    </Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.milestoneTitle, { color: theme.colors.text }]}>
                      {badge.title}
                    </Text>
                    <Text style={[styles.milestoneDesc, { color: theme.colors.textSecondary }]}>
                      {badge.description}
                    </Text>
                  </View>
                </View>
              ))}
            </View>
          )}

          <View
            style={[
              styles.summaryCard,
              { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
            ]}
          >
            <View style={styles.summaryRow}>
              <Text style={{ color: theme.colors.textSecondary }}>Estimated Duration</Text>
              <Text style={[styles.summaryVal, { color: theme.colors.text }]}>
                ~{activeJourney.total_duration_minutes} min
              </Text>
            </View>
            <View style={styles.summaryRow}>
              <Text style={{ color: theme.colors.textSecondary }}>
                {activeJourney.fare_type === 'verified' ? 'Verified Fare' : 'Estimated Fare'}
              </Text>
              <Text style={[styles.summaryVal, { color: theme.colors.primary }]}>
                {activeJourney.fare_type === 'verified' ? '₦' : '~₦'}
                {Math.round(activeJourney.total_fare)}
              </Text>
            </View>
            <View style={styles.summaryRow}>
              <Text style={{ color: theme.colors.textSecondary }}>Stages Completed</Text>
              <Text style={[styles.summaryVal, { color: theme.colors.text }]}>
                {Math.max(1, stages.length - 1)}
              </Text>
            </View>
            {completedTripsCount > 0 && (
              <View
                style={[
                  styles.summaryRow,
                  { borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: 10 },
                ]}
              >
                <Text style={{ color: theme.colors.textSecondary }}>Your Rydr Progress</Text>
                <Text style={[styles.summaryVal, { color: theme.colors.primary }]}>
                  {completedTripsCount} {completedTripsCount === 1 ? 'trip' : 'trips'} ·{' '}
                  {mainlandAreas.length + islandAreas.length} Lagos areas
                </Text>
              </View>
            )}
          </View>

          <TouchableOpacity
            style={[styles.primaryBtn, { backgroundColor: theme.colors.primary, width: '100%' }]}
            onPress={() => navigation.navigate('Home')}
            accessibilityRole="button"
            accessibilityLabel="Return to Rydr Home"
          >
            <Text style={[styles.primaryBtnText, { color: theme.colors.textOnPrimary }]}>
              Done · Back to Home
            </Text>
          </TouchableOpacity>
        </ScrollView>
      </SafeAreaView>
    );
  }

  const modeKey = (currentStage?.mode || 'bus').toLowerCase();
  const modeMeta = MODE_COLORS[modeKey] || MODE_COLORS.bus;
  const actionableStages = stages.filter((s) => s.kind !== 'arrived');
  const displayStageNum = Math.min(currentStageIdx + 1, Math.max(1, actionableStages.length));
  const gpsIsWarning =
    navState === NavigationState.GPS_DENIED ||
    navState === NavigationState.GPS_UNAVAILABLE ||
    navState === NavigationState.GPS_TIMEOUT ||
    navState === NavigationState.GPS_DEGRADED;

  const gpsPillLabel = (() => {
    if (navState === NavigationState.GPS_DENIED) return 'GPS Denied · Manual Mode';
    if (navState === NavigationState.GPS_TIMEOUT) return 'Waiting for GPS Signal...';
    if (navState === NavigationState.GPS_UNAVAILABLE) return 'GPS Unavailable · Manual Mode';
    if (navState === NavigationState.GPS_DEGRADED) return 'Weak GPS Accuracy';
    if (passengerLocation) {
      const acc =
        typeof passengerLocation.accuracy === 'number' && passengerLocation.accuracy > 0
          ? ` (±${Math.round(passengerLocation.accuracy)}m)`
          : '';
      return `Tracking Your Location${acc}`;
    }
    return 'Acquiring Your GPS...';
  })();

  const isAudioFirst = presentationMode === 'audio_first';
  const showInteractiveMap = !isAudioFirst || audioPeekMap;

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      {/* Audio-First Header Bar when map is tucked away for safe pocket/glance travel */}
      {!showInteractiveMap && (
        <View
          style={[
            styles.audioTopBar,
            { backgroundColor: theme.colors.surface, borderBottomColor: theme.colors.border },
          ]}
        >
          <TouchableOpacity
            onPress={() => {
              if (gpsIsWarning) {
                controllerRef.current?.retryGpsTracking();
              } else {
                controllerRef.current?.replayCurrentInstruction();
              }
            }}
            style={[
              styles.gpsPill,
              {
                backgroundColor: theme.colors.background,
                borderColor: gpsIsWarning ? theme.colors.warning : theme.colors.primary,
              },
            ]}
            accessibilityRole="button"
          >
            <View
              style={[
                styles.gpsDot,
                { backgroundColor: gpsIsWarning ? theme.colors.warning : theme.colors.primary },
              ]}
            />
            <Text style={[styles.gpsText, { color: theme.colors.text }]} numberOfLines={1}>
              {gpsPillLabel}
            </Text>
          </TouchableOpacity>

          <View style={styles.voiceTopGroup}>
            <TouchableOpacity
              onPress={() => setAudioPeekMap(true)}
              style={[
                styles.iconPill,
                { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Peek live map"
            >
              <Text style={[styles.voicePillText, { color: theme.colors.primary }]}>Map</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* 1. Live Interactive OpenFreeMap Liberty Map with Passenger Position */}
      {showInteractiveMap && (
      <View
        style={[
          styles.mapArea,
          (mapExpanded || presentationMode === 'immersive') && styles.mapAreaExpanded,
        ]}
      >
        <JourneyMapAdapter
          ref={mapRef}
          journeys={[activeJourney]}
          selectedJourneyId={activeJourney.id}
          currentLocation={passengerLocation}
          activeLegIndex={currentStage?.legIndex ?? 0}
          walkingOverlay={walkingOverlay}
          followUser={followUser}
          onUserMapInteract={() => setFollowUser(false)}
          padding={{ top: 64, right: 64, bottom: 28, left: 24 }}
        />

        {/* Top Map Overlay: Passenger GPS Status + Safety + Voice Controls */}
        <View style={styles.mapTopBar} pointerEvents="box-none">
          <TouchableOpacity
            onPress={() => {
              if (gpsIsWarning) {
                controllerRef.current?.retryGpsTracking();
              } else {
                handleRecenterOnPassenger();
              }
            }}
            style={[
              styles.gpsPill,
              {
                backgroundColor: theme.colors.surface,
                borderColor: gpsIsWarning ? theme.colors.warning : theme.colors.primary,
              },
            ]}
            accessibilityRole="button"
            accessibilityLabel={gpsIsWarning ? 'Retry GPS location tracking' : 'Live GPS status'}
          >
            <View
              style={[
                styles.gpsDot,
                { backgroundColor: gpsIsWarning ? theme.colors.warning : theme.colors.primary },
              ]}
            />
            <Text style={[styles.gpsText, { color: theme.colors.text }]} numberOfLines={1}>
              {gpsPillLabel}
            </Text>
          </TouchableOpacity>

          <View style={styles.voiceTopGroup}>
            <TouchableOpacity
              onPress={() => controllerRef.current?.replayCurrentInstruction()}
              style={[
                styles.iconPill,
                { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Repeat current voice instruction"
            >
              <Text style={[styles.voicePillText, { color: theme.colors.text }]}>Replay</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={handleToggleVoice}
              style={[
                styles.iconPill,
                { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
              ]}
              accessibilityRole="button"
              accessibilityLabel={voiceGuidanceEnabled ? 'Mute voice guidance' : 'Enable voice guidance'}
            >
              <Text
                style={[
                  styles.voicePillText,
                  { color: voiceGuidanceEnabled ? theme.colors.primary : theme.colors.textMuted },
                ]}
              >
                {voiceGuidanceEnabled ? 'Voice ON' : 'Muted'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Right-edge Map Camera Controls (Recenter, Fit, Expand/Hide) */}
        <View style={styles.mapCameraControls}>
          <TouchableOpacity
            onPress={handleRecenterOnPassenger}
            style={[
              styles.mapCtrlBtn,
              {
                backgroundColor: followUser ? theme.colors.primary : theme.colors.surface,
                borderColor: followUser ? theme.colors.primary : theme.colors.border,
              },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Recenter map on your location"
          >
            <Text
              style={[
                styles.mapCtrlText,
                { color: followUser ? theme.colors.textOnPrimary : theme.colors.info },
              ]}
            >
              {followUser ? 'Following' : 'Recenter'}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => {
              setFollowUser(false);
              mapRef.current?.fitJourneyBounds();
            }}
            style={[
              styles.mapCtrlBtn,
              { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Fit entire route on map"
          >
            <Text style={[styles.mapCtrlText, { color: theme.colors.primary }]}>Route</Text>
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => {
              if (isAudioFirst && audioPeekMap) {
                setAudioPeekMap(false);
              } else {
                setMapExpanded((v) => !v);
              }
            }}
            style={[
              styles.mapCtrlBtn,
              { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
            ]}
            accessibilityRole="button"
            accessibilityLabel={
              isAudioFirst && audioPeekMap
                ? 'Hide map preview'
                : mapExpanded
                  ? 'Shrink map view'
                  : 'Expand map view'
            }
          >
            <Text style={[styles.mapCtrlText, { color: theme.colors.text }]}>
              {isAudioFirst && audioPeekMap ? 'Hide' : mapExpanded ? 'Shrink' : 'Expand'}
            </Text>
          </TouchableOpacity>
        </View>
      </View>
      )}

      {/* Presentation Mode Switcher (Standard / Audio-First / Immersive) */}
      <View
        style={[
          styles.modeSwitcherBar,
          { backgroundColor: theme.colors.surfaceSubtle, borderBottomColor: theme.colors.border },
        ]}
      >
        {(
          [
            { id: 'standard', label: 'Standard Map' },
            { id: 'audio_first', label: 'Audio-First' },
            { id: 'immersive', label: 'Immersive' },
          ] as Array<{ id: NavigationPresentationMode; label: string }>
        ).map((m) => {
          const active = presentationMode === m.id;
          return (
            <TouchableOpacity
              key={m.id}
              onPress={() => handleSelectPresentationMode(m.id)}
              style={[
                styles.modeChip,
                {
                  backgroundColor: active ? theme.colors.primary : theme.colors.surface,
                  borderColor: active ? theme.colors.primary : theme.colors.border,
                },
              ]}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`${m.label} navigation mode`}
            >
              <Text
                style={[
                  styles.modeChipText,
                  { color: active ? theme.colors.textOnPrimary : theme.colors.textSecondary },
                ]}
              >
                {m.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* 2. Prioritized Passenger Navigation Sheet */}
      <ScrollView ref={sheetScrollRef} style={styles.sheet} contentContainerStyle={styles.sheetContent}>
        {/* Progress Header + Quick Safety/Share Pill */}
        <View style={styles.progressHeader}>
          <Text style={[styles.stageCounter, { color: theme.colors.primary }]}>
            STEP {displayStageNum} OF {Math.max(1, actionableStages.length)}
          </Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <TouchableOpacity
              onPress={() => setShowSafetyModal(true)}
              style={[
                styles.iconPill,
                {
                  paddingVertical: 4,
                  paddingHorizontal: 9,
                  backgroundColor: shareSession.isActive
                    ? theme.colors.primarySoft
                    : theme.colors.surfaceSubtle,
                  borderColor: shareSession.isActive ? theme.colors.primary : theme.colors.border,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Open safety guidance and trusted trip sharing"
            >
              <Text
                style={[
                  styles.voicePillText,
                  { color: shareSession.isActive ? theme.colors.primary : theme.colors.text },
                ]}
              >
                {shareSession.isActive ? 'Sharing ●' : 'Safety · Share'}
              </Text>
            </TouchableOpacity>
            <Text style={[styles.etaText, { color: theme.colors.textSecondary }]}>
              Est. {progress?.totalJourneyMinutesRemaining ?? activeJourney.total_duration_minutes} min left
            </Text>
          </View>
        </View>
        <View style={[styles.progressTrack, { backgroundColor: theme.colors.surfaceSubtle }]}>
          <View
            style={[
              styles.progressFill,
              {
                backgroundColor: theme.colors.primary,
                width: `${Math.max(10, progress?.percentageComplete ?? 10)}%`,
              },
            ]}
          />
        </View>

        {/* Direction / Moving-Away Awareness Alert (calm, non-alarming) */}
        {snapshot?.movingAwayWarning && (
          <View
            style={[
              styles.alertBanner,
              { backgroundColor: theme.colors.warningSoft, borderColor: theme.colors.warning },
            ]}
          >
            <View style={{ flex: 1 }}>
              <Text style={[styles.alertTitle, { color: theme.colors.warning }]}>
                Moving farther from your next stop
              </Text>
              <Text style={[styles.alertBody, { color: theme.colors.textSecondary }]}>
                {snapshot.movingAwayWarning}
              </Text>
            </View>
            <TouchableOpacity
              onPress={() => {
                setShowRerouteModal(true);
                handleRerouteRequest();
              }}
              style={[styles.alertActionBtn, { backgroundColor: theme.colors.warning }]}
              accessibilityRole="button"
              accessibilityLabel="Check alternative routes from here"
            >
              <Text style={styles.alertActionText}>Reroute</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Audio-First Quick Utility Bar */}
        {isAudioFirst && (
          <View
            style={[
              styles.audioFirstBanner,
              { backgroundColor: theme.colors.primarySoft, borderColor: theme.colors.primary },
            ]}
          >
            <Text style={[styles.audioFirstLead, { color: theme.colors.primary }]}>
              AUDIO-FIRST TRAVEL MODE
            </Text>
            <Text style={[styles.audioFirstSub, { color: theme.colors.textSecondary }]}>
              Keep your phone discreetly away — listen for spoken cues and gentle vibrations near
              stops. {Platform.OS === 'web' ? 'On web, keep this tab awake.' : 'Keep Rydr open in the foreground.'}
            </Text>
            <View style={styles.audioControlsRow}>
              <TouchableOpacity
                onPress={() => controllerRef.current?.replayCurrentInstruction()}
                style={[styles.audioBigCtrl, { backgroundColor: theme.colors.primary }]}
                accessibilityRole="button"
                accessibilityLabel="Replay spoken step instruction"
              >
                <Text style={[styles.audioBigCtrlText, { color: theme.colors.textOnPrimary }]}>
                  Replay Instruction
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handleToggleVoice}
                style={[
                  styles.audioSmallToggle,
                  { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                ]}
                accessibilityRole="button"
              >
                <Text style={[styles.audioSmallToggleText, { color: theme.colors.text }]}>
                  {voiceGuidanceEnabled ? 'Voice ON' : 'Muted'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => setVibrationAlertsEnabled(!vibrationAlertsEnabled)}
                style={[
                  styles.audioSmallToggle,
                  { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                ]}
                accessibilityRole="button"
              >
                <Text style={[styles.audioSmallToggleText, { color: theme.colors.text }]}>
                  {vibrationAlertsEnabled ? 'Haptics ON' : 'Haptics OFF'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        )}

        {/* GPS Advisory / Off-Route Banner (only when genuinely needed) */}
        {snapshot?.offRouteDistanceMeters != null && (
          <View
            style={[
              styles.alertBanner,
              { backgroundColor: theme.colors.warningSoft, borderColor: theme.colors.warning },
            ]}
          >
            <View style={{ flex: 1 }}>
              <Text style={[styles.alertTitle, { color: theme.colors.warning }]}>
                You appear off route ({formatDistanceHuman(snapshot.offRouteDistanceMeters)} away)
              </Text>
              <Text style={[styles.alertBody, { color: theme.colors.textSecondary }]}>
                Check your direction or request updated Lagos routes from your current location.
              </Text>
            </View>
            <TouchableOpacity
              onPress={() => {
                setShowRerouteModal(true);
                handleRerouteRequest();
              }}
              style={[styles.alertActionBtn, { backgroundColor: theme.colors.warning }]}
              accessibilityRole="button"
            >
              <Text style={styles.alertActionText}>Reroute</Text>
            </TouchableOpacity>
          </View>
        )}

        {gpsIsWarning && snapshot?.gpsStatusMessage && (
          <View
            style={[
              styles.alertBanner,
              { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
            ]}
          >
            <Text style={[styles.alertBody, { color: theme.colors.textSecondary, flex: 1 }]}>
              {snapshot.gpsStatusMessage}
            </Text>
            <TouchableOpacity
              onPress={() => controllerRef.current?.retryGpsTracking()}
              style={[styles.retrySmallBtn, { borderColor: theme.colors.primary }]}
              accessibilityRole="button"
            >
              <Text style={[styles.retrySmallText, { color: theme.colors.primary }]}>Retry GPS</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* 3. Hero Next-Action Instruction Card */}
        {currentStage && (
          <View
            style={[
              styles.nextActionCard,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
                borderLeftColor: modeMeta.bg,
              },
              theme.shadows.md,
            ]}
          >
            {/* Stage role + Mode + Live Distance / Fare */}
            <View style={styles.nextActionTop}>
              <View style={styles.badgeRow}>
                <View style={[styles.modePill, { backgroundColor: modeMeta.bg }]}>
                  <Text style={[styles.modePillText, { color: modeMeta.fg }]}>
                    {currentStage.modeLabel}
                  </Text>
                </View>
                <Text style={[styles.stageRoleLabel, { color: theme.colors.textSecondary }]}>
                  {getStageBadgeText(currentStage)}
                </Text>
              </View>
              {currentStage.fareEstimate && currentStage.fareEstimate > 0 ? (
                <Text style={[styles.legFare, { color: theme.colors.primary }]}>
                  {currentStage.fareType === 'verified' ? '₦' : '~₦'}
                  {Math.round(currentStage.fareEstimate)}
                </Text>
              ) : null}
            </View>

            {/* Approach Alert Callout (Stage C approaching alighting stop, or Stage A/E near target) */}
            {progress?.isApproachingTarget && progress.approachAnnouncement && (
              <View
                style={[
                  styles.approachBanner,
                  { backgroundColor: theme.colors.primarySoft, borderColor: theme.colors.primary },
                ]}
              >
                <Text style={[styles.approachText, { color: theme.colors.primary }]}>
                  {progress.approachAnnouncement}
                </Text>
              </View>
            )}

            {/* Primary Natural Instruction */}
            <Text
              style={[
                styles.heroAction,
                isAudioFirst && styles.audioHeroAction,
                { color: theme.colors.text },
              ]}
            >
              {currentStage.instruction}
            </Text>

            {currentStage.subInstruction ? (
              <Text style={[styles.heroSub, { color: theme.colors.textSecondary }]}>
                {currentStage.subInstruction}
              </Text>
            ) : null}

            {/* Stage-Specific Structured Details */}
            {currentStage.kind === 'boarding' && (
              <View
                style={[styles.detailBox, { backgroundColor: theme.colors.surfaceSubtle }]}
              >
                <View style={styles.detailLine}>
                  <Text style={[styles.detailKey, { color: theme.colors.textMuted }]}>
                    Boarding stop
                  </Text>
                  <Text style={[styles.detailVal, { color: theme.colors.text }]}>
                    {currentStage.boardingStopName}
                  </Text>
                </View>
                <View style={styles.detailLine}>
                  <Text style={[styles.detailKey, { color: theme.colors.textMuted }]}>
                    Direction
                  </Text>
                  <Text style={[styles.detailVal, { color: theme.colors.text }]}>
                    Towards {currentStage.headingToward}
                  </Text>
                </View>
                <View style={styles.detailLine}>
                  <Text style={[styles.detailKey, { color: theme.colors.textMuted }]}>
                    Alight at
                  </Text>
                  <Text style={[styles.detailVal, { color: theme.colors.text }]}>
                    {currentStage.alightingStopName}
                  </Text>
                </View>
                {currentStage.afterThisText && (
                  <Text style={[styles.afterThisText, { color: theme.colors.textSecondary }]}>
                    Next: {currentStage.afterThisText}
                  </Text>
                )}
              </View>
            )}

            {currentStage.kind === 'in_transit' && (
              <View
                style={[styles.detailBox, { backgroundColor: theme.colors.surfaceSubtle }]}
              >
                <View style={styles.detailLine}>
                  <Text style={[styles.detailKey, { color: theme.colors.textMuted }]}>
                    Alight at
                  </Text>
                  <Text style={[styles.detailVal, { color: theme.colors.text }]}>
                    {currentStage.alightingStopName}
                  </Text>
                </View>
                <View style={styles.detailLine}>
                  <Text style={[styles.detailKey, { color: theme.colors.textMuted }]}>
                    Est. ride left
                  </Text>
                  <Text style={[styles.detailVal, { color: theme.colors.text }]}>
                    ~{progress?.estimatedMinutesRemaining ?? currentStage.estimatedMinutes} min
                    {progress?.distanceToTargetMeters != null
                      ? ` · ${formatDistanceHuman(progress.distanceToTargetMeters)}`
                      : ''}
                  </Text>
                </View>
                {currentStage.intermediateStops.length > 0 && (
                  <View style={styles.detailLine}>
                    <Text style={[styles.detailKey, { color: theme.colors.textMuted }]}>
                      Stops remaining
                    </Text>
                    <Text style={[styles.detailVal, { color: theme.colors.text }]}>
                      {progress?.remainingStopsCount ?? currentStage.intermediateStops.length + 1}{' '}
                      (next: {progress?.nextIntermediateStopName || currentStage.alightingStopName})
                    </Text>
                  </View>
                )}
                {currentStage.afterThisText && (
                  <Text style={[styles.afterThisText, { color: theme.colors.textSecondary }]}>
                    After alighting: {currentStage.afterThisText}
                  </Text>
                )}
              </View>
            )}

            {currentStage.needsWalkingDirections && (
              <View
                style={[styles.detailBox, { backgroundColor: theme.colors.surfaceSubtle }]}
              >
                <View style={styles.detailLine}>
                  <Text style={[styles.detailKey, { color: theme.colors.textMuted }]}>
                    Walking to
                  </Text>
                  <Text style={[styles.detailVal, { color: theme.colors.text }]}>
                    {currentStage.targetName}
                  </Text>
                </View>
                <View style={styles.detailLine}>
                  <Text style={[styles.detailKey, { color: theme.colors.textMuted }]}>
                    Distance / Est.
                  </Text>
                  <Text style={[styles.detailVal, { color: theme.colors.text }]}>
                    {formatDistanceHuman(
                      progress?.distanceToTargetMeters ??
                        walkingDirections?.distanceMeters ??
                        currentStage.estimatedDistanceMeters
                    )}{' '}
                    · ~{progress?.estimatedMinutesRemaining ?? walkingDirections?.estimatedMinutes ?? currentStage.estimatedMinutes} min
                  </Text>
                </View>

                {loadingWalk && (
                  <View style={styles.walkLoadingRow}>
                    <ActivityIndicator size="small" color={theme.colors.primary} />
                    <Text style={[styles.walkHint, { color: theme.colors.textMuted }]}>
                      Loading in-app walking directions...
                    </Text>
                  </View>
                )}

                {!loadingWalk && walkingDirections?.isRoadRouted && (
                  <View style={styles.inAppWalkBlock}>
                    <View
                      style={[
                        styles.inAppWalkHeader,
                        { backgroundColor: theme.colors.primarySoft, borderColor: theme.colors.primary },
                      ]}
                    >
                      <View style={styles.inAppWalkHeaderTop}>
                        <Text style={[styles.inAppWalkTitle, { color: theme.colors.primary }]}>
                          In-app walking route active on map
                        </Text>
                        {recalculatingWalk ? (
                          <Text style={[styles.walkProviderBadge, { color: theme.colors.primary }]}>
                            Updating...
                          </Text>
                        ) : walkingDirections.providerLabel ? (
                          <Text
                            style={[
                              styles.walkProviderBadge,
                              {
                                color: walkingDirections.fallbackUsed
                                  ? theme.colors.textSecondary
                                  : theme.colors.primary,
                              },
                            ]}
                          >
                            {walkingDirections.fallbackUsed
                              ? 'OSRM fallback'
                              : 'OpenRouteService'}
                          </Text>
                        ) : null}
                      </View>
                      {snapshot?.nextWalkingTurnText && (
                        <Text style={[styles.inAppNextTurn, { color: theme.colors.text }]}>
                          Next: {snapshot.nextWalkingTurnText}
                          {typeof snapshot.distanceToNextTurnMeters === 'number'
                            ? ` (${formatDistanceHuman(snapshot.distanceToNextTurnMeters)})`
                            : ''}
                        </Text>
                      )}
                    </View>

                    {walkingDirections.steps.length > 0 && (
                      <View style={styles.walkStepsList}>
                        {walkingDirections.steps.slice(0, 5).map((st, i) => {
                          const activeIdx = snapshot?.activeWalkingStepIndex ?? 0;
                          const isCurrent = i === activeIdx;
                          const isDone = i < activeIdx;
                          return (
                            <View key={i} style={styles.walkStepRow}>
                              <View
                                style={[
                                  styles.walkStepDot,
                                  {
                                    backgroundColor: isCurrent
                                      ? theme.colors.primary
                                      : isDone
                                        ? theme.colors.borderStrong
                                        : theme.colors.border,
                                  },
                                ]}
                              />
                              <Text
                                style={[
                                  styles.walkStepItem,
                                  {
                                    color: isCurrent
                                      ? theme.colors.text
                                      : isDone
                                        ? theme.colors.textMuted
                                        : theme.colors.textSecondary,
                                    fontWeight: isCurrent ? '700' : '500',
                                  },
                                ]}
                              >
                                {st.instruction}
                                {st.distanceMeters > 0
                                  ? ` · ${formatDistanceHuman(st.distanceMeters)}`
                                  : ''}
                              </Text>
                            </View>
                          );
                        })}
                      </View>
                    )}

                    {walkingDirections.attribution && (
                      <Text style={[styles.walkAttr, { color: theme.colors.textMuted }]}>
                        {walkingDirections.attribution}
                      </Text>
                    )}
                  </View>
                )}

                {!loadingWalk && walkingDirections && !walkingDirections.isRoadRouted && (
                  <View style={styles.walkFallbackBlock}>
                    <View
                      style={[
                        styles.walkEstimateTag,
                        { backgroundColor: theme.colors.warningSoft, borderColor: theme.colors.warning },
                      ]}
                    >
                      <Text style={[styles.walkEstimateTagText, { color: theme.colors.warning }]}>
                        Estimated walking distance · Footpath route unavailable
                      </Text>
                    </View>
                    {walkingDirections.fallbackNotice && (
                      <Text style={[styles.walkHint, { color: theme.colors.textSecondary }]}>
                        {walkingDirections.fallbackNotice}
                      </Text>
                    )}
                    <TouchableOpacity
                      onPress={handleOpenExternalWalkingDirections}
                      style={[
                        styles.externalWalkBtn,
                        { borderColor: theme.colors.borderStrong, backgroundColor: theme.colors.surface },
                      ]}
                      accessibilityRole="button"
                      accessibilityLabel="Open external walking directions fallback"
                    >
                      <Text style={[styles.externalWalkText, { color: theme.colors.textSecondary }]}>
                        Fallback: Open in External Maps ↗
                      </Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            )}

            {/* Primary Stage Confirmation Action */}
            <TouchableOpacity
              style={[
                styles.primaryBtn,
                isAudioFirst && styles.audioPrimaryBtn,
                { backgroundColor: theme.colors.primary },
              ]}
              onPress={handleConfirmStage}
              accessibilityRole="button"
              accessibilityLabel={currentStage.primaryActionLabel}
            >
              <Text
                style={[
                  styles.primaryBtnText,
                  isAudioFirst && { fontSize: 17 },
                  { color: theme.colors.textOnPrimary },
                ]}
              >
                {currentStage.primaryActionLabel}
              </Text>
            </TouchableOpacity>

            {currentStageIdx > 0 && (
              <TouchableOpacity
                onPress={handleStepBack}
                style={styles.undoStepBtn}
                accessibilityRole="button"
                accessibilityLabel="Go back to previous stage"
              >
                <Text style={[styles.undoStepText, { color: theme.colors.textSecondary }]}>
                  ← Back to previous stage
                </Text>
              </TouchableOpacity>
            )}
          </View>
        )}

        {/* 4. Compact Collapsible Full-Journey Stage Checklist */}
        <TouchableOpacity
          onPress={() => setShowAllStages((v) => !v)}
          style={styles.stagesHeaderRow}
          accessibilityRole="button"
        >
          <Text style={[styles.listHeading, { color: theme.colors.textSecondary }]}>
            ALL JOURNEY STAGES ({actionableStages.length})
          </Text>
          <Text style={[styles.toggleStagesText, { color: theme.colors.primary }]}>
            {showAllStages ? 'Hide ▲' : 'Show ▼'}
          </Text>
        </TouchableOpacity>

        {showAllStages && (
          <View
            style={[
              styles.stagesCard,
              { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
            ]}
          >
            {actionableStages.map((st, idx) => {
              const done = idx < currentStageIdx;
              const active = idx === currentStageIdx;
              const m = MODE_COLORS[st.mode.toLowerCase()] || MODE_COLORS.bus;
              return (
                <View
                  key={st.id}
                  style={[
                    styles.stageRow,
                    idx < actionableStages.length - 1 && {
                      borderBottomWidth: 1,
                      borderBottomColor: theme.colors.border,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.stageIndicator,
                      {
                        backgroundColor: done
                          ? theme.colors.primary
                          : active
                            ? m.bg
                            : theme.colors.surfaceSubtle,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: done || active ? '#FFF' : theme.colors.textMuted,
                        fontSize: 11,
                        fontWeight: '800',
                      }}
                    >
                      {done ? '✓' : idx + 1}
                    </Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text
                      style={[
                        styles.stageTitle,
                        {
                          color: done ? theme.colors.textMuted : theme.colors.text,
                          textDecorationLine: done ? 'line-through' : 'none',
                        },
                      ]}
                    >
                      {st.title}
                    </Text>
                    <Text
                      style={[styles.stageSub, { color: theme.colors.textSecondary }]}
                      numberOfLines={2}
                    >
                      {st.instruction}
                    </Text>
                  </View>
                  {active && (
                    <View style={[styles.nowBadge, { backgroundColor: theme.colors.primarySoft }]}>
                      <Text style={[styles.nowText, { color: theme.colors.primary }]}>NOW</Text>
                    </View>
                  )}
                </View>
              );
            })}
          </View>
        )}

        {/* 5. Operational Controls */}
        <View style={styles.actionsRow}>
          <TouchableOpacity
            style={[styles.outlineBtn, { borderColor: theme.colors.border }]}
            onPress={() => setShowSafetyModal(true)}
            accessibilityRole="button"
            accessibilityLabel="Safety guidance and share trip snapshot"
          >
            <Text style={[styles.outlineBtnText, { color: theme.colors.text }]}>
              {shareSession.isActive ? 'Sharing ●' : 'Safety & Share'}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.outlineBtn, { borderColor: theme.colors.primary }]}
            onPress={() => {
              setShowRerouteModal(true);
              handleRerouteRequest();
            }}
            accessibilityRole="button"
            accessibilityLabel="Request updated route from current location"
          >
            <Text style={[styles.outlineBtnText, { color: theme.colors.primary }]}>Reroute</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.outlineBtn, { borderColor: theme.colors.error }]}
            onPress={handleExitJourney}
            accessibilityRole="button"
            accessibilityLabel="End active journey"
          >
            <Text style={[styles.outlineBtnText, { color: theme.colors.error }]}>End</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>

      <SafetyAndShareModal
        visible={showSafetyModal}
        originName={activeJourney.origin_name || 'Starting location'}
        destinationName={destinationName || activeJourney.destination_name || 'Destination'}
        currentStageTitle={currentStage?.title || 'Active trip'}
        currentModeLabel={currentStage?.modeLabel || null}
        boardingOrAlightingStop={
          currentStage?.alightingStopName || currentStage?.boardingStopName || null
        }
        passengerCoords={
          passengerLocation
            ? {
                latitude: passengerLocation.latitude,
                longitude: passengerLocation.longitude,
                accuracy: passengerLocation.accuracy,
              }
            : null
        }
        shareSession={shareSession}
        onUpdateShareSession={setShareSession}
        onStopSharing={() => setShareSession(createStoppedShareSession())}
        onClose={() => setShowSafetyModal(false)}
      />

      {/* Backend Reroute Modal */}
      <AppModal
        visible={showRerouteModal}
        transparent
        animationType="slide"
        onRequestClose={() => setShowRerouteModal(false)}
      >
        <View style={[styles.modalBackdrop, { backgroundColor: theme.colors.overlay }]}>
          <View
            style={[
              styles.modalCard,
              { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
            ]}
          >
            <Text style={[styles.modalTitle, { color: theme.colors.text }]}>
              Alternative Routes
            </Text>
            <Text style={[styles.modalSub, { color: theme.colors.textSecondary }]}>
              Rydr checks the routing engine from your current location for updated options.
            </Text>

            {isRerouting && (
              <View style={{ paddingVertical: 24, alignItems: 'center', gap: 10 }}>
                <ActivityIndicator size="large" color={theme.colors.primary} />
                <Text style={{ color: theme.colors.textSecondary }}>
                  Computing updated Lagos routes...
                </Text>
              </View>
            )}

            {rerouteError && !isRerouting && (
              <View style={[styles.errorBox, { backgroundColor: theme.colors.errorSoft }]}>
                <Text style={{ color: theme.colors.error, fontSize: 13, fontWeight: '600' }}>
                  {rerouteError}
                </Text>
              </View>
            )}

            {!isRerouting && rerouteCandidates.length > 0 && (
              <View style={{ gap: 10, marginVertical: 12 }}>
                {rerouteCandidates.slice(0, 2).map((cand) => (
                  <TouchableOpacity
                    key={cand.id}
                    onPress={() => handleAcceptReroute(cand)}
                    style={[
                      styles.rerouteOption,
                      {
                        backgroundColor: theme.colors.surfaceSubtle,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
                    <Text style={[styles.rerouteSummary, { color: theme.colors.text }]}>
                      {cand.summary}
                    </Text>
                    <Text style={{ color: theme.colors.primary, fontSize: 13, fontWeight: '700' }}>
                      ~{cand.total_duration_minutes} min · ~₦{Math.round(cand.total_fare)} · Tap to
                      Switch
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}

            <View style={styles.modalActions}>
              <TouchableOpacity
                style={[styles.outlineBtn, { borderColor: theme.colors.border, flex: 1 }]}
                onPress={() => setShowRerouteModal(false)}
              >
                <Text style={{ color: theme.colors.text, fontWeight: '700' }}>
                  Keep Current Route
                </Text>
              </TouchableOpacity>
              {rerouteError && (
                <TouchableOpacity
                  style={[styles.primaryBtn, { backgroundColor: theme.colors.primary, flex: 1 }]}
                  onPress={handleRerouteRequest}
                >
                  <Text style={[styles.primaryBtnText, { color: theme.colors.textOnPrimary }]}>
                    Retry
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        </View>
      </AppModal>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  mapArea: { height: 290, position: 'relative' },
  mapAreaExpanded: { height: 470 },
  mapCameraControls: {
    position: 'absolute',
    right: 12,
    bottom: 34,
    gap: 6,
    alignItems: 'flex-end',
  },
  mapCtrlBtn: {
    minWidth: 56,
    height: 36,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  mapCtrlText: { fontSize: 11, fontWeight: '800' },
  mapTopBar: {
    position: 'absolute',
    top: 12,
    left: 12,
    right: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  gpsPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    gap: 6,
    flexShrink: 1,
    minWidth: 0,
  },
  gpsDot: { width: 8, height: 8, borderRadius: 4 },
  gpsText: { fontSize: 11, fontWeight: '700', flexShrink: 1 },
  voiceTopGroup: { flexDirection: 'row', gap: 6 },
  iconPill: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  voicePillText: { fontSize: 11, fontWeight: '800' },
  sheet: { flex: 1 },
  sheetContent: { padding: 16, paddingBottom: 40, gap: 12 },
  progressHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  stageCounter: { fontSize: 12, fontWeight: '800', letterSpacing: 0.7 },
  etaText: { fontSize: 13, fontWeight: '700' },
  progressTrack: { height: 7, borderRadius: 4, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 4 },
  alertBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    gap: 10,
  },
  alertTitle: { fontSize: 13, fontWeight: '800', marginBottom: 2 },
  alertBody: { fontSize: 12, lineHeight: 17 },
  alertActionBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 9,
  },
  alertActionText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  retrySmallBtn: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
  },
  retrySmallText: { fontSize: 12, fontWeight: '700' },
  nextActionCard: {
    borderRadius: 18,
    borderWidth: 1,
    borderLeftWidth: 5,
    padding: 16,
    gap: 11,
  },
  nextActionTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  badgeRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  modePill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 },
  modePillText: { fontSize: 11, fontWeight: '800' },
  stageRoleLabel: { fontSize: 11, fontWeight: '700', letterSpacing: 0.4, flexShrink: 1 },
  legFare: { fontSize: 15, fontWeight: '800' },
  approachBanner: {
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
  },
  approachText: { fontSize: 13, fontWeight: '800' },
  heroAction: { fontSize: 19, fontWeight: '800', lineHeight: 26 },
  audioHeroAction: { fontSize: 22, lineHeight: 29 },
  heroSub: { fontSize: 13, lineHeight: 19 },
  detailBox: { padding: 12, borderRadius: 12, gap: 6 },
  detailLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 10,
  },
  detailKey: { fontSize: 12, fontWeight: '600', minWidth: 96 },
  detailVal: { fontSize: 13, fontWeight: '700', flex: 1, textAlign: 'right' },
  afterThisText: { fontSize: 12, lineHeight: 17, marginTop: 4 },
  walkHint: { fontSize: 12, lineHeight: 17, marginTop: 2 },
  walkLoadingRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 },
  inAppWalkBlock: { gap: 8, marginTop: 6 },
  inAppWalkHeader: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    gap: 3,
  },
  inAppWalkHeaderTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  inAppWalkTitle: { fontSize: 11, fontWeight: '800', letterSpacing: 0.3, flexShrink: 1 },
  walkProviderBadge: { fontSize: 10, fontWeight: '800', letterSpacing: 0.2 },
  inAppNextTurn: { fontSize: 13, fontWeight: '700', lineHeight: 18 },
  walkEstimateTag: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
  },
  walkEstimateTagText: { fontSize: 11, fontWeight: '800' },
  walkStepsList: { gap: 6, marginTop: 2 },
  walkStepRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  walkStepDot: { width: 7, height: 7, borderRadius: 4, marginTop: 5 },
  walkStepItem: { flex: 1, fontSize: 12, lineHeight: 17 },
  walkAttr: { fontSize: 10, marginTop: 2 },
  walkFallbackBlock: { gap: 8, marginTop: 4 },
  milestoneCard: {
    width: '100%',
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    gap: 10,
  },
  milestoneEyebrow: { fontSize: 11, fontWeight: '800', letterSpacing: 0.7 },
  milestoneRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  milestoneTag: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 8,
  },
  milestoneTagText: { fontSize: 11, fontWeight: '800' },
  milestoneTitle: { fontSize: 14, fontWeight: '800' },
  milestoneDesc: { fontSize: 12, lineHeight: 16 },
  externalWalkBtn: {
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
  },
  externalWalkText: { fontSize: 13, fontWeight: '700' },
  primaryBtn: {
    minHeight: 52,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  primaryBtnText: { fontSize: 15, fontWeight: '800' },
  undoStepBtn: { alignSelf: 'center', paddingVertical: 4 },
  undoStepText: { fontSize: 12, fontWeight: '600' },
  stagesHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: 4,
  },
  listHeading: { fontSize: 12, fontWeight: '700', letterSpacing: 0.7 },
  toggleStagesText: { fontSize: 12, fontWeight: '700' },
  stagesCard: { borderRadius: 16, borderWidth: 1, overflow: 'hidden' },
  stageRow: { flexDirection: 'row', alignItems: 'center', padding: 14, gap: 12 },
  stageIndicator: {
    width: 26,
    height: 26,
    borderRadius: 13,
    justifyContent: 'center',
    alignItems: 'center',
  },
  stageTitle: { fontSize: 14, fontWeight: '700' },
  stageSub: { fontSize: 12, marginTop: 2, lineHeight: 17 },
  nowBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  nowText: { fontSize: 10, fontWeight: '800' },
  actionsRow: { flexDirection: 'row', gap: 12, marginTop: 4 },
  outlineBtn: {
    flex: 1,
    minHeight: 48,
    borderRadius: 14,
    borderWidth: 1.5,
    justifyContent: 'center',
    alignItems: 'center',
  },
  outlineBtnText: { fontSize: 14, fontWeight: '800' },
  completedWrap: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 28,
    gap: 14,
  },
  completedBadge: {
    width: 76,
    height: 76,
    borderRadius: 38,
    justifyContent: 'center',
    alignItems: 'center',
  },
  completedCheck: { fontSize: 36, fontWeight: '800' },
  completedTitle: { fontSize: 28, fontWeight: '800' },
  completedSub: { fontSize: 15, textAlign: 'center', lineHeight: 22 },
  summaryCard: {
    width: '100%',
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    gap: 12,
    marginVertical: 10,
  },
  summaryRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  summaryVal: { fontSize: 15, fontWeight: '800' },
  modalBackdrop: { flex: 1, justifyContent: 'flex-end', padding: 16 },
  modalCard: { borderRadius: 20, borderWidth: 1, padding: 20, gap: 10 },
  modalTitle: { fontSize: 19, fontWeight: '800' },
  modalSub: { fontSize: 13, lineHeight: 19 },
  errorBox: { padding: 12, borderRadius: 10 },
  rerouteOption: { padding: 14, borderRadius: 12, borderWidth: 1, gap: 4 },
  rerouteSummary: { fontSize: 14, fontWeight: '700' },
  modalActions: { flexDirection: 'row', gap: 10, marginTop: 8 },
  audioTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 8,
  },
  modeSwitcherBar: {
    flexDirection: 'row',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
    gap: 8,
  },
  modeChip: {
    flex: 1,
    paddingVertical: 7,
    paddingHorizontal: 8,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeChipText: { fontSize: 11, fontWeight: '800' },
  audioFirstBanner: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    gap: 8,
  },
  audioFirstLead: { fontSize: 11, fontWeight: '800', letterSpacing: 0.7 },
  audioFirstSub: { fontSize: 12, lineHeight: 17 },
  audioControlsRow: { flexDirection: 'row', gap: 8, marginTop: 2 },
  audioBigCtrl: {
    flex: 2,
    minHeight: 48,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 10,
  },
  audioBigCtrlText: { fontSize: 13, fontWeight: '800' },
  audioSmallToggle: {
    flex: 1,
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 6,
  },
  audioSmallToggleText: { fontSize: 11, fontWeight: '700' },
  audioPrimaryBtn: { minHeight: 66 },
});
