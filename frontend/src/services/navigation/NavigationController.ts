import { JourneyObject } from '../../types/routing';
import { LocationTrackingProvider, LocationData, ProfileAwareLocationTracker } from './LocationTrackingProvider';
import { GPSFilterLayer } from './GPSFilterLayer';
import { ProgressEngine, ProgressMetrics } from './ProgressEngine';
import { RouteDeviationDetector, DeviationSeverity } from './RouteDeviationDetector';
import { InstructionEngine, Instruction } from './InstructionEngine';
import { NavigationEventBus, NavigationEventType, NavigationEvent } from './NavigationEventBus';
import { VoiceGuidanceService } from '../voice/VoiceGuidanceService';

export enum NavigationState {
  INITIALIZING = 'INITIALIZING',
  ACTIVE = 'ACTIVE',
  ARRIVED = 'ARRIVED',
  CANCELLED = 'CANCELLED',
  GPS_UNAVAILABLE = 'GPS_UNAVAILABLE',
  GPS_DEGRADED = 'GPS_DEGRADED',
  REROUTE_RECOMMENDED = 'REROUTE_RECOMMENDED',
  REROUTING = 'REROUTING',
  REROUTE_FAILED = 'REROUTE_FAILED',
}

export class NavigationController {
  private state: NavigationState = NavigationState.INITIALIZING;
  private journey: JourneyObject;

  private tracker: LocationTrackingProvider;
  private filterLayer: GPSFilterLayer;
  private progressEngine: ProgressEngine;
  private deviationDetector: RouteDeviationDetector;
  private instructionEngine: InstructionEngine;

  private subscriptions: Array<() => void> = [];
  private lastSpokenInstruction = '';

  constructor(journey: JourneyObject) {
    this.journey = journey;
    this.tracker = new ProfileAwareLocationTracker();
    this.filterLayer = new GPSFilterLayer();

    this.progressEngine = new ProgressEngine(journey);
    this.deviationDetector = new RouteDeviationDetector(journey);
    this.instructionEngine = new InstructionEngine(journey);

    this.setupSubscriptions();
  }

  private setupSubscriptions() {
    this.subscriptions.push(
      NavigationEventBus.subscribe(NavigationEventType.PositionUpdated, this.onPositionUpdated.bind(this)),
      NavigationEventBus.subscribe(NavigationEventType.GPSDegraded, () => this.transitionState(NavigationState.GPS_DEGRADED)),
      NavigationEventBus.subscribe(NavigationEventType.OffRouteDetected, this.onOffRoute.bind(this)),
      NavigationEventBus.subscribe(NavigationEventType.JourneyCompleted, () => {
        this.transitionState(NavigationState.ARRIVED);
        VoiceGuidanceService.getInstance().speak('You have arrived at your destination.', true);
      })
    );
  }

  start() {
    this.transitionState(NavigationState.INITIALIZING);

    // Emit initial first-step instruction immediately so passenger always sees what to do next
    const firstLeg = this.journey?.legs?.[0];
    if (firstLeg) {
      const initialMetrics: ProgressMetrics = {
        currentLegIndex: 0,
        distanceRemainingMeters: this.journey.legs.reduce((acc, l) => acc + l.distance_meters, 0),
        etaRemainingMinutes: this.journey.total_duration_minutes,
        percentageComplete: 0,
      };
      const initialInstruction = this.instructionEngine.generateInstruction(initialMetrics);
      NavigationEventBus.publish(NavigationEventType.ProgressUpdated, initialMetrics);
      NavigationEventBus.publish(NavigationEventType.InstructionGenerated, initialInstruction);
      this.speakIfChanged(initialInstruction);
    }

    this.tracker
      .startTracking(
        (loc) => this.filterLayer.process(loc),
        () => this.transitionState(NavigationState.GPS_UNAVAILABLE)
      )
      .then(() => {
        if (this.state === NavigationState.INITIALIZING) {
          this.transitionState(NavigationState.ACTIVE);
        }
      })
      .catch(() => {
        this.transitionState(NavigationState.GPS_UNAVAILABLE);
      });
  }

  stop() {
    this.tracker.stopTracking();
    this.subscriptions.forEach((unsub) => unsub());
    this.subscriptions = [];
    VoiceGuidanceService.getInstance().stop();
    this.transitionState(NavigationState.CANCELLED);
  }

  private onPositionUpdated(event: NavigationEvent) {
    if (this.state !== NavigationState.ACTIVE && this.state !== NavigationState.GPS_DEGRADED) return;

    if (this.state === NavigationState.GPS_DEGRADED) {
      this.transitionState(NavigationState.ACTIVE);
    }

    const loc = event.payload as LocationData;
    const progress = this.progressEngine.processPosition(loc);
    this.deviationDetector.evaluatePosition(loc, progress.currentLegIndex);

    const instruction = this.instructionEngine.generateInstruction(progress);
    NavigationEventBus.publish(NavigationEventType.ProgressUpdated, progress);
    NavigationEventBus.publish(NavigationEventType.InstructionGenerated, instruction);
    this.speakIfChanged(instruction);
  }

  private speakIfChanged(instruction: Instruction) {
    if (!instruction?.primaryText) return;
    if (instruction.primaryText !== this.lastSpokenInstruction) {
      this.lastSpokenInstruction = instruction.primaryText;
      VoiceGuidanceService.getInstance().speak(instruction.primaryText, instruction.isApproaching);
    }
  }

  private onOffRoute(event: NavigationEvent) {
    const { severity } = event.payload as { severity: DeviationSeverity };
    if (severity === DeviationSeverity.MAJOR) {
      this.transitionState(NavigationState.REROUTE_RECOMMENDED);
      VoiceGuidanceService.getInstance().speak('You appear off route. Tap reroute for an updated journey.', true);
    }
  }

  private transitionState(newState: NavigationState) {
    if (this.state !== newState) {
      this.state = newState;
    }
  }

  getState() {
    return this.state;
  }
}
