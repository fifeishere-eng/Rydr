import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Alert,
  Modal,
  SafeAreaView,
  ScrollView,
  ActivityIndicator,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { JourneyObject } from '../../types/routing';
import { NavigationController, NavigationState } from '../../services/navigation/NavigationController';
import { NavigationEventBus, NavigationEventType } from '../../services/navigation/NavigationEventBus';
import { LocationData } from '../../services/navigation/LocationTrackingProvider';
import { Instruction } from '../../services/navigation/InstructionEngine';
import { ProgressMetrics } from '../../services/navigation/ProgressEngine';
import { DeviationSeverity } from '../../services/navigation/RouteDeviationDetector';
import { JourneyMapAdapter, JourneyMapAdapterRef } from '../../components/map/JourneyMapAdapter';
import { JourneyLifecycleManager } from '../../services/lifecycle/JourneyLifecycleManager';
import { PermissionOrchestrator } from '../../services/permissions/PermissionOrchestrator';
import { NotificationDecisionEngine } from '../../services/notifications/NotificationDecisionEngine';
import { RoutingRepository } from '../../repositories/RoutingRepository';
import { VoiceGuidanceService } from '../../services/voice/VoiceGuidanceService';
import { useSettingsStore } from '../../store/useSettingsStore';
import { useAppTheme } from '../../components/ThemeProvider';
import { MODE_COLORS } from '../../constants/theme';

interface ActiveNavigationScreenProps {
  route: any;
}

/**
 * Chowdeck-inspired Active Journey Experience:
 * - Contextual map preview on top
 * - Clear stage progression bar & remaining ETA
 * - Prominent "Next Action" card explaining boarding, transfers & alighting
 * - Step-by-step stage tracker + real backend rerouting + voice guidance toggle
 */
export const ActiveNavigationScreen: React.FC<ActiveNavigationScreenProps> = ({ route }) => {
  const navigation = useNavigation<any>();
  const { theme } = useAppTheme();
  const { voiceGuidanceEnabled, setVoiceGuidanceEnabled } = useSettingsStore();

  const initialJourney: JourneyObject | undefined = route?.params?.journeySession;
  const destinationId: string | null = route?.params?.destinationId ?? null;
  const destinationLat: number | null =
    route?.params?.destinationLat ?? initialJourney?.legs?.slice(-1)?.[0]?.end_lat ?? null;
  const destinationLng: number | null =
    route?.params?.destinationLng ?? initialJourney?.legs?.slice(-1)?.[0]?.end_lng ?? null;

  const [activeJourney, setActiveJourney] = useState<JourneyObject | undefined>(initialJourney);
  const [navState, setNavState] = useState<NavigationState>(NavigationState.INITIALIZING);
  const [currentInstruction, setCurrentInstruction] = useState<Instruction | null>(null);
  const [currentLocation, setCurrentLocation] = useState<LocationData | null>(null);
  const [currentLegIdx, setCurrentLegIdx] = useState<number>(0);
  const [progressMetrics, setProgressMetrics] = useState<ProgressMetrics | null>(null);

  const [showRerouteModal, setShowRerouteModal] = useState(false);
  const [isRerouting, setIsRerouting] = useState(false);
  const [rerouteError, setRerouteError] = useState<string | null>(null);
  const [rerouteCandidates, setRerouteCandidates] = useState<JourneyObject[]>([]);
  const [hasCompleted, setHasCompleted] = useState(false);

  const mapRef = useRef<JourneyMapAdapterRef>(null);
  const controllerRef = useRef<NavigationController | null>(null);
  const repository = useMemo(() => new RoutingRepository(), []);

  useEffect(() => {
    if (!activeJourney) return;

    let cleanup: (() => void) | undefined;
    const init = async () => {
      await PermissionOrchestrator.getInstance().checkCapabilities();
      cleanup = startNavigationEngine(activeJourney);
    };
    init();

    return () => {
      cleanup?.();
      controllerRef.current?.stop();
    };
  }, [activeJourney?.id]);

  const startNavigationEngine = (journey: JourneyObject) => {
    const controller = new NavigationController(journey);
    controllerRef.current = controller;
    const lifecycleManager = JourneyLifecycleManager.getInstance();

    const unsubs = [
      NavigationEventBus.subscribe(NavigationEventType.PositionUpdated, (e) => {
        setCurrentLocation(e.payload);
      }),
      NavigationEventBus.subscribe(NavigationEventType.ProgressUpdated, (e) => {
        const metrics = e.payload as ProgressMetrics;
        setProgressMetrics(metrics);
        setCurrentLegIdx(metrics.currentLegIndex);
      }),
      NavigationEventBus.subscribe(NavigationEventType.InstructionGenerated, (e) => {
        setCurrentInstruction(e.payload);
      }),
      NavigationEventBus.subscribe(NavigationEventType.OffRouteDetected, (e) => {
        const { severity } = e.payload as { severity: DeviationSeverity };
        if (severity === DeviationSeverity.MAJOR) {
          setShowRerouteModal(true);
        }
      }),
      NavigationEventBus.subscribe(NavigationEventType.GPSDegraded, () => {
        setNavState(NavigationState.GPS_DEGRADED);
      }),
      NavigationEventBus.subscribe(NavigationEventType.JourneyCompleted, () => {
        setNavState(NavigationState.ARRIVED);
        setHasCompleted(true);
        lifecycleManager.markCompleted();
      }),
    ];

    NotificationDecisionEngine.getInstance();
    controller.start();
    lifecycleManager.startNavigation(controller).catch(() => {});

    const syncInterval = setInterval(() => {
      setNavState(controller.getState());
    }, 1000);

    return () => {
      controller.stop();
      unsubs.forEach((u) => u());
      clearInterval(syncInterval);
    };
  };

  const handleManualAdvanceStep = () => {
    if (!activeJourney) return;
    if (currentLegIdx < activeJourney.legs.length - 1) {
      const nextIdx = currentLegIdx + 1;
      setCurrentLegIdx(nextIdx);
      const nextLeg = activeJourney.legs[nextIdx];
      const text = nextLeg.instruction || `Proceed to ${nextLeg.end_name}`;
      VoiceGuidanceService.getInstance().speak(text, true);
    } else {
      setHasCompleted(true);
      setNavState(NavigationState.ARRIVED);
      JourneyLifecycleManager.getInstance().markCompleted();
      VoiceGuidanceService.getInstance().speak('Journey completed. You have arrived at your destination.', true);
    }
  };

  const handleRerouteRequest = async () => {
    if (!activeJourney) return;
    setIsRerouting(true);
    setRerouteError(null);
    setNavState(NavigationState.REROUTING);

    const lat = currentLocation?.latitude ?? activeJourney.legs[currentLegIdx]?.start_lat ?? 6.5095;
    const lng = currentLocation?.longitude ?? activeJourney.legs[currentLegIdx]?.start_lng ?? 3.3711;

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
      setNavState(NavigationState.REROUTE_FAILED);
      setRerouteError(result.errorMessage || 'Could not compute an updated route right now.');
      return;
    }

    setRerouteCandidates(result.journeys);
  };

  const handleAcceptReroute = async (newJourney: JourneyObject) => {
    setShowRerouteModal(false);
    setRerouteCandidates([]);
    setCurrentLegIdx(0);
    await JourneyLifecycleManager.getInstance().confirmJourney(newJourney);
    setActiveJourney(newJourney);
    setNavState(NavigationState.ACTIVE);
    VoiceGuidanceService.getInstance().speak('Route updated. Follow the new boarding instructions.', true);
  };

  const handleExitJourney = async () => {
    await JourneyLifecycleManager.getInstance().abandonJourney();
    navigation.navigate('Home');
  };

  if (!activeJourney) {
    return (
      <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background, justifyContent: 'center', alignItems: 'center', padding: 24 }]}>
        <Text style={[styles.heroAction, { color: theme.colors.text }]}>No Active Journey</Text>
        <TouchableOpacity
          style={[styles.primaryBtn, { backgroundColor: theme.colors.primary, marginTop: 16, paddingHorizontal: 24 }]}
          onPress={() => navigation.navigate('Home')}
        >
          <Text style={[styles.primaryBtnText, { color: theme.colors.textOnPrimary }]}>Return Home</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  const legs = activeJourney.legs || [];
  const activeLeg = legs[currentLegIdx] || legs[0];
  const modeMeta = MODE_COLORS[activeLeg?.mode?.toLowerCase() || 'bus'] || MODE_COLORS.bus;
  const pctComplete =
    hasCompleted
      ? 100
      : progressMetrics?.percentageComplete ?? Math.round((currentLegIdx / Math.max(1, legs.length)) * 100);

  if (hasCompleted) {
    return (
      <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
        <View style={styles.completedWrap}>
          <View style={[styles.completedBadge, { backgroundColor: theme.colors.primarySoft }]}>
            <Text style={[styles.completedCheck, { color: theme.colors.primary }]}>✓</Text>
          </View>
          <Text style={[styles.completedTitle, { color: theme.colors.text }]}>You've Arrived!</Text>
          <Text style={[styles.completedSub, { color: theme.colors.textSecondary }]}>
            Destination reached: {activeJourney.destination_name || legs[legs.length - 1]?.end_name}
          </Text>

          <View style={[styles.summaryCard, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
            <View style={styles.summaryRow}>
              <Text style={{ color: theme.colors.textSecondary }}>Estimated Duration</Text>
              <Text style={[styles.summaryVal, { color: theme.colors.text }]}>
                {activeJourney.total_duration_minutes} min
              </Text>
            </View>
            <View style={styles.summaryRow}>
              <Text style={{ color: theme.colors.textSecondary }}>Estimated Fare</Text>
              <Text style={[styles.summaryVal, { color: theme.colors.primary }]}>
                ~₦{Math.round(activeJourney.total_fare)}
              </Text>
            </View>
            <View style={styles.summaryRow}>
              <Text style={{ color: theme.colors.textSecondary }}>Stages Completed</Text>
              <Text style={[styles.summaryVal, { color: theme.colors.text }]}>{legs.length}</Text>
            </View>
          </View>

          <TouchableOpacity
            style={[styles.primaryBtn, { backgroundColor: theme.colors.primary, width: '100%' }]}
            onPress={() => navigation.navigate('Home')}
            accessibilityRole="button"
            accessibilityLabel="Return to Rydr Home"
          >
            <Text style={[styles.primaryBtnText, { color: theme.colors.textOnPrimary }]}>Done · Back to Home</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      {/* Contextual Map Preview */}
      <View style={styles.mapArea}>
        <JourneyMapAdapter
          ref={mapRef}
          journeys={[activeJourney]}
          selectedJourneyId={activeJourney.id}
          currentLocation={currentLocation}
          activeLegIndex={currentLegIdx}
        />

        {/* Floating top controls */}
        <View style={styles.mapTopBar}>
          <View
            style={[
              styles.gpsPill,
              {
                backgroundColor: theme.colors.surface,
                borderColor:
                  navState === NavigationState.GPS_UNAVAILABLE || navState === NavigationState.GPS_DEGRADED
                    ? theme.colors.warning
                    : theme.colors.primary,
              },
            ]}
          >
            <View
              style={[
                styles.gpsDot,
                {
                  backgroundColor:
                    navState === NavigationState.GPS_UNAVAILABLE || navState === NavigationState.GPS_DEGRADED
                      ? theme.colors.warning
                      : theme.colors.primary,
                },
              ]}
            />
            <Text style={[styles.gpsText, { color: theme.colors.text }]}>
              {navState === NavigationState.GPS_UNAVAILABLE
                ? 'Manual Step Mode (No GPS)'
                : navState === NavigationState.GPS_DEGRADED
                  ? 'Weak GPS Signal'
                  : 'Guided Trip Active'}
            </Text>
          </View>

          <TouchableOpacity
            onPress={() => setVoiceGuidanceEnabled(!voiceGuidanceEnabled)}
            style={[styles.voicePill, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}
            accessibilityRole="button"
            accessibilityLabel={voiceGuidanceEnabled ? 'Mute voice guidance' : 'Enable voice guidance'}
          >
            <Text style={[styles.voicePillText, { color: voiceGuidanceEnabled ? theme.colors.primary : theme.colors.textMuted }]}>
              {voiceGuidanceEnabled ? 'Voice ON' : 'Voice OFF'}
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Chowdeck-inspired Active Stage Card & Progression Sheet */}
      <ScrollView style={styles.sheet} contentContainerStyle={styles.sheetContent}>
        {/* Stage Progress Bar */}
        <View style={styles.progressHeader}>
          <Text style={[styles.stageCounter, { color: theme.colors.primary }]}>
            STAGE {currentLegIdx + 1} OF {legs.length}
          </Text>
          <Text style={[styles.etaText, { color: theme.colors.textSecondary }]}>
            Est. {progressMetrics?.etaRemainingMinutes ?? activeJourney.total_duration_minutes} min remaining
          </Text>
        </View>
        <View style={[styles.progressTrack, { backgroundColor: theme.colors.surfaceSubtle }]}>
          <View style={[styles.progressFill, { backgroundColor: theme.colors.primary, width: `${Math.max(12, pctComplete)}%` }]} />
        </View>

        {/* Hero "Next Action" Card */}
        <View
          style={[
            styles.nextActionCard,
            { backgroundColor: theme.colors.surface, borderColor: theme.colors.border, borderLeftColor: modeMeta.bg },
            theme.shadows.md,
          ]}
        >
          <View style={styles.nextActionTop}>
            <View style={[styles.modePill, { backgroundColor: modeMeta.bg }]}>
              <Text style={[styles.modePillText, { color: modeMeta.fg }]}>{modeMeta.label}</Text>
            </View>
            {activeLeg?.fare_estimate > 0 && (
              <Text style={[styles.legFare, { color: theme.colors.primary }]}>
                Est. ₦{Math.round(activeLeg.fare_estimate)}
              </Text>
            )}
          </View>

          <Text style={[styles.heroAction, { color: theme.colors.text }]}>
            {activeLeg?.instruction || currentInstruction?.primaryText || `Head to ${activeLeg?.end_name}`}
          </Text>

          <View style={[styles.stopSummaryBox, { backgroundColor: theme.colors.surfaceSubtle }]}>
            <Text style={[styles.stopSummaryLine, { color: theme.colors.textSecondary }]}>
              Board / Start: <Text style={{ color: theme.colors.text, fontWeight: '700' }}>{activeLeg?.start_name}</Text>
            </Text>
            <Text style={[styles.stopSummaryLine, { color: theme.colors.textSecondary }]}>
              Alight / Reach: <Text style={{ color: theme.colors.text, fontWeight: '700' }}>{activeLeg?.end_name}</Text>
            </Text>
          </View>

          <TouchableOpacity
            style={[styles.primaryBtn, { backgroundColor: theme.colors.primary }]}
            onPress={handleManualAdvanceStep}
            accessibilityRole="button"
            accessibilityLabel={
              currentLegIdx < legs.length - 1 ? 'Mark current stage complete and show next step' : 'Complete journey'
            }
          >
            <Text style={[styles.primaryBtnText, { color: theme.colors.textOnPrimary }]}>
              {currentLegIdx < legs.length - 1 ? 'Completed This Step → Next' : 'I Have Arrived · Finish Trip'}
            </Text>
          </TouchableOpacity>
        </View>

        {/* Full Journey Checklist */}
        <Text style={[styles.listHeading, { color: theme.colors.textSecondary }]}>JOURNEY STAGES</Text>
        <View style={[styles.stagesCard, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
          {legs.map((leg, idx) => {
            const done = idx < currentLegIdx;
            const current = idx === currentLegIdx;
            const m = MODE_COLORS[leg.mode.toLowerCase()] || MODE_COLORS.bus;
            return (
              <View
                key={idx}
                style={[
                  styles.stageRow,
                  idx < legs.length - 1 && { borderBottomWidth: 1, borderBottomColor: theme.colors.border },
                ]}
              >
                <View
                  style={[
                    styles.stageIndicator,
                    {
                      backgroundColor: done
                        ? theme.colors.primary
                        : current
                          ? m.bg
                          : theme.colors.surfaceSubtle,
                    },
                  ]}
                >
                  <Text style={{ color: done || current ? '#FFF' : theme.colors.textMuted, fontSize: 11, fontWeight: '800' }}>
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
                    {m.label}: {leg.start_name} → {leg.end_name}
                  </Text>
                  <Text style={[styles.stageSub, { color: theme.colors.textSecondary }]}>
                    {leg.duration_minutes} min{leg.fare_estimate > 0 ? ` · Est. ₦${Math.round(leg.fare_estimate)}` : ''}
                  </Text>
                </View>
                {current && (
                  <View style={[styles.nowBadge, { backgroundColor: theme.colors.primarySoft }]}>
                    <Text style={[styles.nowText, { color: theme.colors.primary }]}>NOW</Text>
                  </View>
                )}
              </View>
            );
          })}
        </View>

        {/* Bottom Operational Actions */}
        <View style={styles.actionsRow}>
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
            <Text style={[styles.outlineBtnText, { color: theme.colors.error }]}>End Trip</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>

      {/* Real Backend Reroute Modal */}
      <Modal visible={showRerouteModal} transparent animationType="slide">
        <View style={[styles.modalBackdrop, { backgroundColor: theme.colors.overlay }]}>
          <View style={[styles.modalCard, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
            <Text style={[styles.modalTitle, { color: theme.colors.text }]}>Alternative Routes</Text>
            <Text style={[styles.modalSub, { color: theme.colors.textSecondary }]}>
              Rydr checks the routing engine from your current coordinates for updated options.
            </Text>

            {isRerouting && (
              <View style={{ paddingVertical: 24, alignItems: 'center', gap: 10 }}>
                <ActivityIndicator size="large" color={theme.colors.primary} />
                <Text style={{ color: theme.colors.textSecondary }}>Computing updated Lagos routes...</Text>
              </View>
            )}

            {rerouteError && !isRerouting && (
              <View style={[styles.errorBox, { backgroundColor: theme.colors.errorSoft }]}>
                <Text style={{ color: theme.colors.error, fontSize: 13, fontWeight: '600' }}>{rerouteError}</Text>
              </View>
            )}

            {!isRerouting && rerouteCandidates.length > 0 && (
              <View style={{ gap: 10, marginVertical: 12 }}>
                {rerouteCandidates.slice(0, 2).map((cand) => (
                  <TouchableOpacity
                    key={cand.id}
                    onPress={() => handleAcceptReroute(cand)}
                    style={[styles.rerouteOption, { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border }]}
                  >
                    <Text style={[styles.rerouteSummary, { color: theme.colors.text }]}>{cand.summary}</Text>
                    <Text style={{ color: theme.colors.primary, fontSize: 13, fontWeight: '700' }}>
                      {cand.total_duration_minutes} min · ~₦{Math.round(cand.total_fare)} · Tap to Switch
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
                <Text style={{ color: theme.colors.text, fontWeight: '700' }}>Keep Current Route</Text>
              </TouchableOpacity>
              {rerouteError && (
                <TouchableOpacity
                  style={[styles.primaryBtn, { backgroundColor: theme.colors.primary, flex: 1 }]}
                  onPress={handleRerouteRequest}
                >
                  <Text style={[styles.primaryBtnText, { color: theme.colors.textOnPrimary }]}>Retry</Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  mapArea: { height: 220, position: 'relative' },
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
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    gap: 7,
  },
  gpsDot: { width: 8, height: 8, borderRadius: 4 },
  gpsText: { fontSize: 12, fontWeight: '700' },
  voicePill: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1 },
  voicePillText: { fontSize: 12, fontWeight: '800' },
  sheet: { flex: 1 },
  sheetContent: { padding: 16, paddingBottom: 40, gap: 14 },
  progressHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  stageCounter: { fontSize: 12, fontWeight: '800', letterSpacing: 0.7 },
  etaText: { fontSize: 13, fontWeight: '600' },
  progressTrack: { height: 8, borderRadius: 4, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 4 },
  nextActionCard: { borderRadius: 18, borderWidth: 1, borderLeftWidth: 5, padding: 16, gap: 12 },
  nextActionTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  modePill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 },
  modePillText: { fontSize: 12, fontWeight: '800' },
  legFare: { fontSize: 15, fontWeight: '800' },
  heroAction: { fontSize: 18, fontWeight: '800', lineHeight: 25 },
  stopSummaryBox: { padding: 12, borderRadius: 12, gap: 4 },
  stopSummaryLine: { fontSize: 13 },
  primaryBtn: { minHeight: 50, borderRadius: 14, justifyContent: 'center', alignItems: 'center' },
  primaryBtnText: { fontSize: 15, fontWeight: '800' },
  listHeading: { fontSize: 12, fontWeight: '700', letterSpacing: 0.7, marginTop: 4 },
  stagesCard: { borderRadius: 16, borderWidth: 1, overflow: 'hidden' },
  stageRow: { flexDirection: 'row', alignItems: 'center', padding: 14, gap: 12 },
  stageIndicator: { width: 26, height: 26, borderRadius: 13, justifyContent: 'center', alignItems: 'center' },
  stageTitle: { fontSize: 14, fontWeight: '700' },
  stageSub: { fontSize: 12, marginTop: 2 },
  nowBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  nowText: { fontSize: 10, fontWeight: '800' },
  actionsRow: { flexDirection: 'row', gap: 12, marginTop: 4 },
  outlineBtn: { flex: 1, minHeight: 48, borderRadius: 14, borderWidth: 1.5, justifyContent: 'center', alignItems: 'center' },
  outlineBtnText: { fontSize: 14, fontWeight: '800' },
  completedWrap: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 28, gap: 14 },
  completedBadge: { width: 76, height: 76, borderRadius: 38, justifyContent: 'center', alignItems: 'center' },
  completedCheck: { fontSize: 36, fontWeight: '800' },
  completedTitle: { fontSize: 28, fontWeight: '800' },
  completedSub: { fontSize: 15, textAlign: 'center' },
  summaryCard: { width: '100%', borderRadius: 16, borderWidth: 1, padding: 16, gap: 12, marginVertical: 10 },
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
});
