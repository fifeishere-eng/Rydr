import { JourneyObject } from '../../types/routing';
import {
  LocationTrackingProvider,
  LocationData,
  LocationTrackingError,
  ProfileAwareLocationTracker,
} from './LocationTrackingProvider';
import { GPSFilterLayer } from './GPSFilterLayer';
import { RouteDeviationDetector, DeviationSeverity } from './RouteDeviationDetector';
import { NavigationEventBus, NavigationEventType, NavigationEvent } from './NavigationEventBus';
import { VoiceGuidanceService } from '../voice/VoiceGuidanceService';
import {
  BuildStagesOptions,
  JourneyStage,
  LiveStageProgress,
  buildJourneyStages,
  evaluateStageProgress,
} from './JourneyStageEngine';
import {
  WalkingTurnStep,
  evaluateWalkingStepProgress,
} from './WalkingDirectionsService';

export enum NavigationState {
  INITIALIZING = 'INITIALIZING',
  ACTIVE = 'ACTIVE',
  ARRIVED = 'ARRIVED',
  CANCELLED = 'CANCELLED',
  GPS_DENIED = 'GPS_DENIED',
  GPS_UNAVAILABLE = 'GPS_UNAVAILABLE',
  GPS_TIMEOUT = 'GPS_TIMEOUT',
  GPS_DEGRADED = 'GPS_DEGRADED',
  REROUTE_RECOMMENDED = 'REROUTE_RECOMMENDED',
  REROUTING = 'REROUTING',
  REROUTE_FAILED = 'REROUTE_FAILED',
}

export interface NavigationSnapshot {
  state: NavigationState;
  stages: JourneyStage[];
  currentStageIndex: number;
  currentStage: JourneyStage | null;
  progress: LiveStageProgress;
  passengerLocation: LocationData | null;
  gpsStatusMessage: string | null;
  offRouteDistanceMeters: number | null;
  movingAwayWarning: string | null;
  activeWalkingStepIndex: number;
  nextWalkingTurnText: string | null;
  distanceToNextTurnMeters: number | null;
}

export type NavigationSnapshotListener = (snapshot: NavigationSnapshot) => void;

/**
 * Orchestrates live foreground passenger tracking, 5-stage confirmation-driven guidance,
 * deviation detection, and non-overlapping contextual voice cues.
 *
 * Strictly tracks the PASSENGER's device — never tracks buses or auto-boards/auto-alights.
 */
export class NavigationController {
  private state: NavigationState = NavigationState.INITIALIZING;
  private journey: JourneyObject;
  private stages: JourneyStage[];
  private currentStageIndex: number = 0;
  private passengerLocation: LocationData | null = null;
  private gpsStatusMessage: string | null = null;
  private offRouteDistanceMeters: number | null = null;
  private movingAwayWarning: string | null = null;
  private activeWalkingPath: [number, number][] | null = null;
  private activeWalkingSteps: WalkingTurnStep[] = [];
  private activeWalkingStepIndex: number = 0;
  private nextWalkingTurnText: string | null = null;
  private distanceToNextTurnMeters: number | null = null;

  private tracker: LocationTrackingProvider;
  private filterLayer: GPSFilterLayer;
  private deviationDetector: RouteDeviationDetector;
  private subscriptions: Array<() => void> = [];
  private snapshotListeners: Array<NavigationSnapshotListener> = [];

  // Deduplication sets so each stage intro, approach cue, and walking turn speaks or vibrates cleanly once
  private spokenStageIntroIds = new Set<string>();
  private spokenApproachStageIds = new Set<string>();
  private hapticApproachStageIds = new Set<string>();
  private spokenWalkingTurnKeys = new Set<string>();
  private hapticWalkingTurnKeys = new Set<string>();
  private hasSpokenOffRoute = false;
  private hasTriggeredHapticOffRoute = false;
  private hasTriggeredAwayVoice = false;
  private vibrationEnabled = true;
  private onHapticAlert: ((kind: 'cue' | 'warning') => void) | null = null;
  private started = false;

  constructor(
    journey: JourneyObject,
    stageOptions: BuildStagesOptions = {},
    tracker?: LocationTrackingProvider
  ) {
    this.journey = journey;
    this.stages = buildJourneyStages(journey, stageOptions);
    this.tracker = tracker ?? new ProfileAwareLocationTracker();
    this.filterLayer = new GPSFilterLayer();
    this.deviationDetector = new RouteDeviationDetector(journey);

    if (
      stageOptions.hasLivePassengerGps &&
      stageOptions.passengerStartCoords
    ) {
      this.passengerLocation = {
        latitude: stageOptions.passengerStartCoords.latitude,
        longitude: stageOptions.passengerStartCoords.longitude,
        accuracy: 20,
        timestamp: Date.now(),
      };
    }

    this.setupSubscriptions();
  }

  private setupSubscriptions() {
    this.subscriptions.push(
      NavigationEventBus.subscribe(
        NavigationEventType.PositionUpdated,
        this.onPositionUpdated.bind(this)
      ),
      NavigationEventBus.subscribe(NavigationEventType.GPSDegraded, (ev) => {
        if (!this.started || this.state === NavigationState.ARRIVED) return;
        const reason = ev?.payload?.reason;
        this.gpsStatusMessage =
          reason === 'stale'
            ? 'Waiting for a fresh GPS update...'
            : 'Weak GPS accuracy. Tracking will sharpen automatically.';
        this.transitionState(NavigationState.GPS_DEGRADED);
        this.emitSnapshot();
      }),
      NavigationEventBus.subscribe(NavigationEventType.OffRouteDetected, this.onOffRoute.bind(this))
    );
  }

  subscribe(listener: NavigationSnapshotListener): () => void {
    this.snapshotListeners.push(listener);
    listener(this.getSnapshot());
    return () => {
      this.snapshotListeners = this.snapshotListeners.filter((l) => l !== listener);
    };
  }

  setAlertOptions(opts: {
    vibrationEnabled?: boolean;
    onHapticAlert?: ((kind: 'cue' | 'warning') => void) | null;
  }): void {
    if (typeof opts.vibrationEnabled === 'boolean') {
      this.vibrationEnabled = opts.vibrationEnabled;
    }
    if (opts.onHapticAlert !== undefined) {
      this.onHapticAlert = opts.onHapticAlert;
    }
  }

  private triggerHaptic(kind: 'cue' | 'warning'): void {
    if (!this.vibrationEnabled || !this.onHapticAlert) return;
    try {
      this.onHapticAlert(kind);
    } catch {
      // keep device vibration optional and non-blocking
    }
  }

  setActiveWalkingPath(coords: [number, number][] | null): void {
    this.activeWalkingPath = coords && coords.length >= 2 ? coords : null;
  }

  setActiveWalkingDirections(
    coords: [number, number][] | null,
    steps: WalkingTurnStep[] | null
  ): void {
    this.activeWalkingPath = coords && coords.length >= 2 ? coords : null;
    this.activeWalkingSteps = Array.isArray(steps) ? steps : [];
    this.activeWalkingStepIndex = 0;
    this.spokenWalkingTurnKeys.clear();
    const walkProg = evaluateWalkingStepProgress(
      this.activeWalkingSteps,
      this.passengerLocation,
      0
    );
    this.activeWalkingStepIndex = walkProg.activeStepIndex;
    this.nextWalkingTurnText =
      walkProg.nextTurnStep?.instruction ?? walkProg.activeStep?.instruction ?? null;
    this.distanceToNextTurnMeters = walkProg.distanceToNextTurnMeters;
    this.emitSnapshot();
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.transitionState(NavigationState.INITIALIZING);

    // Announce initial active stage once navigation explicitly starts (never before!)
    const currentStage = this.stages[this.currentStageIndex];
    if (currentStage) {
      this.speakStageIntro(currentStage);
    }
    this.emitSnapshot();

    const cadence = currentStage?.isTransitRide ? 'transit' : 'walking';
    this.tracker
      .startTracking(
        (loc) => this.filterLayer.process(loc),
        (err) => this.handleTrackingError(err),
        cadence
      )
      .then(() => {
        if (this.started && this.state === NavigationState.INITIALIZING) {
          this.transitionState(NavigationState.ACTIVE);
          this.emitSnapshot();
        }
      })
      .catch(() => {
        if (!this.started) return;
        this.gpsStatusMessage = 'Live GPS could not be started. Follow each step manually.';
        this.transitionState(NavigationState.GPS_UNAVAILABLE);
        this.emitSnapshot();
      });
  }

  retryGpsTracking(): void {
    if (!this.started || this.state === NavigationState.ARRIVED) return;
    this.gpsStatusMessage = null;
    this.filterLayer.reset();
    this.transitionState(NavigationState.INITIALIZING);
    this.emitSnapshot();

    const currentStage = this.stages[this.currentStageIndex];
    const cadence = currentStage?.isTransitRide ? 'transit' : 'walking';
    this.tracker
      .startTracking(
        (loc) => this.filterLayer.process(loc),
        (err) => this.handleTrackingError(err),
        cadence
      )
      .then(() => {
        if (this.started && this.state === NavigationState.INITIALIZING) {
          this.transitionState(NavigationState.ACTIVE);
          this.emitSnapshot();
        }
      })
      .catch(() => {
        if (!this.started) return;
        this.transitionState(NavigationState.GPS_UNAVAILABLE);
        this.emitSnapshot();
      });
  }

  stop(): void {
    this.started = false;
    this.tracker.stopTracking();
    this.subscriptions.forEach((unsub) => unsub());
    this.subscriptions = [];
    this.snapshotListeners = [];
    VoiceGuidanceService.getInstance().stop();
    this.transitionState(NavigationState.CANCELLED);
  }

  /**
   * Passenger-confirmed progression ("I've arrived at the stop", "I've boarded",
   * "I've alighted", "I've reached the next stop", "I've arrived at my destination").
   * Cancels any outdated speech and speaks the next stage cue cleanly.
   */
  confirmCurrentStage(): NavigationSnapshot {
    if (this.currentStageIndex >= this.stages.length - 1) {
      return this.getSnapshot();
    }

    // Cancel stale voice from the previous stage immediately
    VoiceGuidanceService.getInstance().stop();
    this.hasSpokenOffRoute = false;
    this.hasTriggeredHapticOffRoute = false;
    this.hasTriggeredAwayVoice = false;
    this.offRouteDistanceMeters = null;
    this.movingAwayWarning = null;
    this.activeWalkingPath = null;
    this.activeWalkingSteps = [];
    this.activeWalkingStepIndex = 0;
    this.nextWalkingTurnText = null;
    this.distanceToNextTurnMeters = null;
    this.spokenWalkingTurnKeys.clear();
    this.hapticWalkingTurnKeys.clear();
    this.deviationDetector.reset();

    this.currentStageIndex = Math.min(this.stages.length - 1, this.currentStageIndex + 1);
    const nextStage = this.stages[this.currentStageIndex];

    if (nextStage?.kind === 'arrived') {
      this.transitionState(NavigationState.ARRIVED);
      this.tracker.stopTracking();
      NavigationEventBus.publish(NavigationEventType.JourneyCompleted);
    }

    if (nextStage) {
      this.speakStageIntro(nextStage);
    }

    this.emitSnapshot();
    return this.getSnapshot();
  }

  /**
   * Allows a passenger to step back one stage if they tapped confirmation accidentally.
   */
  stepBackStage(): NavigationSnapshot {
    if (this.currentStageIndex <= 0 || this.state === NavigationState.ARRIVED) {
      return this.getSnapshot();
    }
    VoiceGuidanceService.getInstance().stop();
    this.currentStageIndex = Math.max(0, this.currentStageIndex - 1);
    this.hasSpokenOffRoute = false;
    this.hasTriggeredHapticOffRoute = false;
    this.hasTriggeredAwayVoice = false;
    this.offRouteDistanceMeters = null;
    this.movingAwayWarning = null;
    this.deviationDetector.reset();
    this.emitSnapshot();
    return this.getSnapshot();
  }

  replayCurrentInstruction(): void {
    const stage = this.stages[this.currentStageIndex];
    if (!stage) return;
    VoiceGuidanceService.getInstance().speak(stage.spokenInstruction, {
      priority: true,
      force: true,
    });
  }

  private handleTrackingError(err: LocationTrackingError) {
    if (!this.started || this.state === NavigationState.ARRIVED) return;
    this.gpsStatusMessage = err.message;
    if (err.kind === 'DENIED') {
      this.transitionState(NavigationState.GPS_DENIED);
    } else if (err.kind === 'TIMEOUT') {
      this.transitionState(NavigationState.GPS_TIMEOUT);
    } else {
      this.transitionState(NavigationState.GPS_UNAVAILABLE);
    }
    this.emitSnapshot();
  }

  private onPositionUpdated(event: NavigationEvent) {
    if (!this.started || this.state === NavigationState.ARRIVED || this.state === NavigationState.CANCELLED) {
      return;
    }

    const loc = event.payload as LocationData;
    this.passengerLocation = loc;
    this.gpsStatusMessage = null;

    if (
      this.state === NavigationState.INITIALIZING ||
      this.state === NavigationState.GPS_DEGRADED ||
      this.state === NavigationState.GPS_TIMEOUT ||
      this.state === NavigationState.GPS_UNAVAILABLE
    ) {
      this.transitionState(NavigationState.ACTIVE);
    }

    const stage = this.stages[this.currentStageIndex];
    if (!stage) return;

    // Evaluate deviation and wrong-direction progression during transit & routed walking stages
    if (stage.isTransitRide || stage.needsWalkingDirections) {
      const targetCoords =
        Number.isFinite(stage.targetLat) && Number.isFinite(stage.targetLng)
          ? { latitude: stage.targetLat, longitude: stage.targetLng }
          : null;
      const assessment = this.deviationDetector.evaluatePosition(
        loc,
        stage.legIndex,
        stage.needsWalkingDirections ? this.activeWalkingPath : null,
        targetCoords
      );
      this.offRouteDistanceMeters =
        assessment.severity === DeviationSeverity.MAJOR ||
        assessment.severity === DeviationSeverity.MODERATE
          ? assessment.distanceMeters
          : null;
      if (assessment.isMovingAwayFromTarget && assessment.awayMovementReason) {
        this.movingAwayWarning = assessment.awayMovementReason;
        if (!this.hasTriggeredAwayVoice) {
          this.hasTriggeredAwayVoice = true;
          this.triggerHaptic('warning');
          VoiceGuidanceService.getInstance().speak(
            'Notice: you appear to be moving farther from your next stop. Check your direction, or tap Reroute.',
            { priority: true }
          );
        }
      } else {
        this.movingAwayWarning = null;
        this.hasTriggeredAwayVoice = false;
      }
    }

    const progress = evaluateStageProgress(this.stages, this.currentStageIndex, loc);

    // Live in-app turn-by-turn walking guidance & voice announcements during walking stages
    if (stage.needsWalkingDirections && this.activeWalkingSteps.length > 0) {
      const walkProg = evaluateWalkingStepProgress(
        this.activeWalkingSteps,
        loc,
        this.activeWalkingStepIndex
      );
      this.activeWalkingStepIndex = walkProg.activeStepIndex;
      this.nextWalkingTurnText =
        walkProg.nextTurnStep?.instruction ?? walkProg.activeStep?.instruction ?? null;
      this.distanceToNextTurnMeters = walkProg.distanceToNextTurnMeters;

      if (walkProg.turnSpokenAnnouncement && walkProg.nextTurnStep) {
        const turnKey = `${stage.id}:turn:${walkProg.activeStepIndex + 1}`;
        if (!this.hapticWalkingTurnKeys.has(turnKey)) {
          this.hapticWalkingTurnKeys.add(turnKey);
          this.triggerHaptic('cue');
        }
        if (!this.spokenWalkingTurnKeys.has(turnKey)) {
          this.spokenWalkingTurnKeys.add(turnKey);
          VoiceGuidanceService.getInstance().speak(walkProg.turnSpokenAnnouncement, {
            priority: false,
          });
        }
      }
    }

    // Announce timely approach cues ONCE per stage (never on every GPS tick!)
    if (progress.approachAnnouncement) {
      if (!this.hapticApproachStageIds.has(stage.id)) {
        this.hapticApproachStageIds.add(stage.id);
        this.triggerHaptic('cue');
      }
      if (!this.spokenApproachStageIds.has(stage.id)) {
        this.spokenApproachStageIds.add(stage.id);
        VoiceGuidanceService.getInstance().speak(progress.approachAnnouncement, {
          priority: true,
        });
        NavigationEventBus.publish(NavigationEventType.StopApproaching, {
          stageId: stage.id,
          legIndex: stage.legIndex,
        });
      }
    }

    // Only auto-complete when genuinely within 45m (accurate GPS) of final destination in Stage E
    if (stage.kind === 'final_walk' && progress.hasReachedTarget) {
      this.confirmCurrentStage();
      return;
    }

    this.emitSnapshot();
  }

  private speakStageIntro(stage: JourneyStage) {
    if (!stage.spokenInstruction) return;
    if (this.spokenStageIntroIds.has(stage.id)) return;
    this.spokenStageIntroIds.add(stage.id);
    VoiceGuidanceService.getInstance().speak(stage.spokenInstruction, {
      priority: true,
    });
  }

  private onOffRoute(event: NavigationEvent) {
    if (!this.started || this.state === NavigationState.ARRIVED) return;
    const { severity, minD, isMovingAwayFromTarget, reason } = event.payload as {
      severity: DeviationSeverity;
      minD?: number;
      isMovingAwayFromTarget?: boolean;
      reason?: string | null;
    };
    if (typeof minD === 'number' && (severity === DeviationSeverity.MAJOR || severity === DeviationSeverity.MODERATE)) {
      this.offRouteDistanceMeters = minD;
    }
    if (isMovingAwayFromTarget && reason) {
      this.movingAwayWarning = reason;
    }
    if (severity === DeviationSeverity.MAJOR) {
      this.transitionState(NavigationState.REROUTE_RECOMMENDED);
      if (!this.hasTriggeredHapticOffRoute) {
        this.hasTriggeredHapticOffRoute = true;
        this.triggerHaptic('warning');
      }
      if (!this.hasSpokenOffRoute) {
        this.hasSpokenOffRoute = true;
        VoiceGuidanceService.getInstance().speak(
          'You appear off route. Tap reroute if you need updated directions.',
          { priority: true }
        );
      }
      this.emitSnapshot();
    }
  }

  private transitionState(newState: NavigationState) {
    if (this.state !== newState) {
      this.state = newState;
    }
  }

  getState(): NavigationState {
    return this.state;
  }

  getStages(): JourneyStage[] {
    return this.stages;
  }

  getCurrentStageIndex(): number {
    return this.currentStageIndex;
  }

  getSnapshot(): NavigationSnapshot {
    const currentStage = this.stages[this.currentStageIndex] ?? null;
    const progress = evaluateStageProgress(
      this.stages,
      this.currentStageIndex,
      this.passengerLocation
    );
    return {
      state: this.state,
      stages: this.stages,
      currentStageIndex: this.currentStageIndex,
      currentStage,
      progress,
      passengerLocation: this.passengerLocation,
      gpsStatusMessage: this.gpsStatusMessage,
      offRouteDistanceMeters: this.offRouteDistanceMeters,
      movingAwayWarning: this.movingAwayWarning,
      activeWalkingStepIndex: this.activeWalkingStepIndex,
      nextWalkingTurnText: this.nextWalkingTurnText,
      distanceToNextTurnMeters: this.distanceToNextTurnMeters,
    };
  }

  private emitSnapshot() {
    const snap = this.getSnapshot();
    this.snapshotListeners.forEach((listener) => {
      try {
        listener(snap);
      } catch {
        // isolate UI listener errors
      }
    });
  }
}
