import { JourneyLeg, JourneyObject, LegStop } from '../../types/routing';
import { LocationData } from './LocationTrackingProvider';
import { isValidLatLng } from '../../components/map/mapTypes';
import {
  estimateWalkingMinutesFromMeters,
  haversineDistanceMeters,
} from './WalkingDirectionsService';

export type JourneyStageKind =
  | 'access_to_boarding'
  | 'boarding'
  | 'in_transit'
  | 'transfer_walk'
  | 'final_walk'
  | 'arrived';

export interface JourneyStage {
  id: string;
  kind: JourneyStageKind;
  stageCode: 'A' | 'B' | 'C' | 'D' | 'E' | 'DONE';
  legIndex: number;
  stepNumber: number; // Synchronized with map markers & journey checklist
  mode: string;
  modeLabel: string;
  title: string;
  instruction: string;
  spokenInstruction: string;
  subInstruction: string;
  afterThisText?: string;
  headingToward?: string;
  boardingStopName?: string;
  alightingStopName?: string;
  routeName?: string | null;
  operator?: string | null;
  fareEstimate?: number;
  fareType?: string;
  isTransferBoarding?: boolean;
  startLat?: number;
  startLng?: number;
  startName?: string;
  targetLat: number;
  targetLng: number;
  targetName: string;
  estimatedMinutes: number;
  estimatedDistanceMeters: number;
  intermediateStops: LegStop[];
  primaryActionLabel: string;
  needsWalkingDirections: boolean;
  isTransitRide: boolean;
}

export interface LiveStageProgress {
  distanceToTargetMeters: number | null;
  estimatedMinutesRemaining: number;
  totalJourneyMinutesRemaining: number;
  percentageComplete: number;
  remainingStopsCount: number | null;
  nextIntermediateStopName: string | null;
  isApproachingTarget: boolean;
  hasReachedTarget: boolean;
  approachAnnouncement: string | null;
}

export interface BuildStagesOptions {
  passengerStartCoords?: { latitude: number; longitude: number } | null;
  hasLivePassengerGps?: boolean;
  destinationLat?: number | null;
  destinationLng?: number | null;
  destinationName?: string | null;
}

const MODE_LABELS: Record<string, string> = {
  walk: 'Walk',
  brt: 'BRT bus',
  danfo: 'Danfo',
  keke: 'Keke Napep',
  bus: 'Bus',
  ferry: 'Ferry',
};

export function formatModeSpeechLabel(mode: string): string {
  return MODE_LABELS[(mode || 'bus').toLowerCase()] || mode;
}

export function formatDistanceHuman(meters: number | null | undefined): string {
  if (typeof meters !== 'number' || !Number.isFinite(meters) || meters < 0) {
    return '';
  }
  if (meters < 1000) {
    return `${Math.round(meters)} m`;
  }
  return `${(meters / 1000).toFixed(1)} km`;
}

/**
 * Extracts real ordered intermediate stops (excluding start & end) when provided by the backend.
 * Never fabricates intermediate stops.
 */
function extractIntermediateStops(leg: JourneyLeg): LegStop[] {
  if (!Array.isArray(leg.stops) || leg.stops.length <= 2) {
    return [];
  }
  return leg.stops.slice(1, -1);
}

/**
 * Builds the complete sequential passenger navigation stages (Stages A–E) strictly from
 * real `JourneyObject` legs and verified passenger coordinates.
 *
 * Product guarantees:
 * - Tracks the PASSENGER, never vehicles.
 * - Never invents a starting location or access walk when the user picked a manual stop without GPS.
 * - Never invents vehicle arrival times, stops, or routes.
 */
export function buildJourneyStages(
  journey: JourneyObject,
  options: BuildStagesOptions = {}
): JourneyStage[] {
  const legs = Array.isArray(journey.legs) ? journey.legs : [];
  if (legs.length === 0) return [];

  const stages: JourneyStage[] = [];
  const firstLeg = legs[0];
  const lastLeg = legs[legs.length - 1];
  const finalDestName = options.destinationName || journey.destination_name || lastLeg.end_name;

  // Stage A — Navigate from passenger's real GPS location to first boarding point.
  // Only inserted when live GPS is genuinely available and > 60m away from the first stop.
  if (
    firstLeg.mode.toLowerCase() !== 'walk' &&
    options.hasLivePassengerGps &&
    options.passengerStartCoords &&
    isValidLatLng(options.passengerStartCoords.latitude, options.passengerStartCoords.longitude) &&
    isValidLatLng(firstLeg.start_lat, firstLeg.start_lng)
  ) {
    const accessMeters = haversineDistanceMeters(
      options.passengerStartCoords.latitude,
      options.passengerStartCoords.longitude,
      firstLeg.start_lat,
      firstLeg.start_lng
    );

    if (accessMeters >= 60) {
      const accessMinutes = estimateWalkingMinutesFromMeters(accessMeters, false);
      const firstModeLabel = formatModeSpeechLabel(firstLeg.mode);
      stages.push({
        id: `stage-access-0`,
        kind: 'access_to_boarding',
        stageCode: 'A',
        legIndex: 0,
        stepNumber: 1,
        mode: 'walk',
        modeLabel: 'Walk',
        title: `Head to ${firstLeg.start_name}`,
        instruction: `Walk approximately ${accessMinutes} min (${formatDistanceHuman(
          accessMeters
        )} est.) to ${firstLeg.start_name}.`,
        spokenInstruction: `Walk approximately ${accessMinutes} ${
          accessMinutes === 1 ? 'minute' : 'minutes'
        } to ${firstLeg.start_name}.`,
        subInstruction: `First boarding stop for your ${firstModeLabel} towards ${firstLeg.end_name}.`,
        afterThisText: `At ${firstLeg.start_name}, board a ${firstModeLabel} towards ${firstLeg.end_name}.`,
        boardingStopName: firstLeg.start_name,
        startLat: options.passengerStartCoords.latitude,
        startLng: options.passengerStartCoords.longitude,
        startName: 'Your Current Location',
        targetLat: firstLeg.start_lat,
        targetLng: firstLeg.start_lng,
        targetName: firstLeg.start_name,
        estimatedMinutes: accessMinutes,
        estimatedDistanceMeters: accessMeters,
        intermediateStops: [],
        primaryActionLabel: "I've arrived at the stop",
        needsWalkingDirections: true,
        isTransitRide: false,
      });
    }
  }

  let seenTransit = false;

  for (let idx = 0; idx < legs.length; idx++) {
    const leg = legs[idx];
    const mode = (leg.mode || 'bus').toLowerCase();
    const modeLabel = formatModeSpeechLabel(mode);
    const nextLeg = idx < legs.length - 1 ? legs[idx + 1] : null;
    const isLastLeg = idx === legs.length - 1;
    const stepNumber = idx + 1;

    if (mode === 'walk') {
      const walkMinutes = Math.max(
        1,
        leg.duration_minutes || estimateWalkingMinutesFromMeters(leg.distance_meters, true)
      );
      if (idx === 0 && !seenTransit) {
        // Stage A from itinerary's own first-mile walking leg
        const nextMode = nextLeg ? formatModeSpeechLabel(nextLeg.mode) : null;
        stages.push({
          id: `stage-access-leg-${idx}`,
          kind: 'access_to_boarding',
          stageCode: 'A',
          legIndex: idx,
          stepNumber,
          mode: 'walk',
          modeLabel: 'Walk',
          title: `Walk to ${leg.end_name}`,
          instruction: `Walk approximately ${walkMinutes} min (${formatDistanceHuman(
            leg.distance_meters
          )}) to ${leg.end_name}.`,
          spokenInstruction: `Walk approximately ${walkMinutes} ${
            walkMinutes === 1 ? 'minute' : 'minutes'
          } to ${leg.end_name}.`,
          subInstruction: nextLeg
            ? `Next: board a ${nextMode} towards ${nextLeg.end_name}.`
            : `Head towards ${leg.end_name}.`,
          afterThisText: nextLeg
            ? `Then board a ${nextMode} towards ${nextLeg.end_name}.`
            : undefined,
          boardingStopName: leg.end_name,
          startLat: leg.start_lat,
          startLng: leg.start_lng,
          startName: leg.start_name,
          targetLat: leg.end_lat,
          targetLng: leg.end_lng,
          targetName: leg.end_name,
          estimatedMinutes: walkMinutes,
          estimatedDistanceMeters: leg.distance_meters,
          intermediateStops: [],
          primaryActionLabel: "I've arrived at the stop",
          needsWalkingDirections: true,
          isTransitRide: false,
        });
      } else if (isLastLeg) {
        // Stage E — Final walking leg to destination
        stages.push({
          id: `stage-final-walk-${idx}`,
          kind: 'final_walk',
          stageCode: 'E',
          legIndex: idx,
          stepNumber,
          mode: 'walk',
          modeLabel: 'Walk',
          title: `Walk to ${leg.end_name}`,
          instruction: `Walk approximately ${walkMinutes} min (${formatDistanceHuman(
            leg.distance_meters
          )}) to your destination at ${leg.end_name}.`,
          spokenInstruction: `Walk approximately ${walkMinutes} ${
            walkMinutes === 1 ? 'minute' : 'minutes'
          } to your destination, ${leg.end_name}.`,
          subInstruction: `Final stage from ${leg.start_name}.`,
          startLat: leg.start_lat,
          startLng: leg.start_lng,
          startName: leg.start_name,
          targetLat: leg.end_lat,
          targetLng: leg.end_lng,
          targetName: leg.end_name,
          estimatedMinutes: walkMinutes,
          estimatedDistanceMeters: leg.distance_meters,
          intermediateStops: [],
          primaryActionLabel: "I've arrived at my destination",
          needsWalkingDirections: true,
          isTransitRide: false,
        });
      } else {
        // Stage D — Transfer walk between two stops
        const nextMode = nextLeg ? formatModeSpeechLabel(nextLeg.mode) : 'vehicle';
        const nextHeading = nextLeg ? nextLeg.end_name : leg.end_name;
        stages.push({
          id: `stage-transfer-walk-${idx}`,
          kind: 'transfer_walk',
          stageCode: 'D',
          legIndex: idx,
          stepNumber,
          mode: 'walk',
          modeLabel: 'Walk',
          title: `Transfer walk to ${leg.end_name}`,
          instruction: `Walk approximately ${walkMinutes} min (${formatDistanceHuman(
            leg.distance_meters
          )}) from ${leg.start_name} to ${leg.end_name}.`,
          spokenInstruction: `Walk to ${leg.end_name}, about ${walkMinutes} ${
            walkMinutes === 1 ? 'minute' : 'minutes'
          } away, for your ${nextMode} towards ${nextHeading}.`,
          subInstruction: nextLeg
            ? `At ${leg.end_name}, look for a ${nextMode} heading towards ${nextHeading}.`
            : `Continue to ${leg.end_name}.`,
          afterThisText: nextLeg
            ? `Board ${nextMode} heading towards ${nextHeading}.`
            : undefined,
          boardingStopName: leg.end_name,
          headingToward: nextHeading,
          startLat: leg.start_lat,
          startLng: leg.start_lng,
          startName: leg.start_name,
          targetLat: leg.end_lat,
          targetLng: leg.end_lng,
          targetName: leg.end_name,
          estimatedMinutes: walkMinutes,
          estimatedDistanceMeters: leg.distance_meters,
          intermediateStops: [],
          primaryActionLabel: "I've reached the next stop",
          needsWalkingDirections: true,
          isTransitRide: false,
        });
      }
      continue;
    }

    // Transit leg: Stage B (Boarding / Transfer Boarding) + Stage C (In-Transit Tracking)
    const isTransferBoarding = seenTransit;
    seenTransit = true;

    const fareText =
      leg.fare_estimate > 0
        ? leg.fare_type === 'verified'
          ? `Fare: ₦${Math.round(leg.fare_estimate)}`
          : `Est. fare: ~₦${Math.round(leg.fare_estimate)}`
        : null;

    const routeDetail = [leg.route_name, leg.operator, fareText].filter(Boolean).join(' · ');
    const afterAlightSummary = nextLeg
      ? nextLeg.mode.toLowerCase() === 'walk'
        ? `After alighting at ${leg.end_name}, walk to ${nextLeg.end_name}.`
        : `After alighting at ${leg.end_name}, transfer to ${formatModeSpeechLabel(
            nextLeg.mode
          )} towards ${nextLeg.end_name}.`
      : `Alight at ${leg.end_name} to reach your destination.`;

    const boardingIntro = isTransferBoarding
      ? `Transfer at ${leg.start_name}. Look for a ${modeLabel} heading towards ${leg.end_name}.`
      : `You're at ${leg.start_name}. Look for a ${modeLabel} heading towards ${leg.end_name}.`;

    const spokenBoarding = isTransferBoarding
      ? `At ${leg.start_name}, look for a ${modeLabel} heading towards ${leg.end_name}. Confirm when you have boarded.`
      : `Look for a ${modeLabel} heading towards ${leg.end_name}. Tap I've boarded once you are on board.`;

    stages.push({
      id: `stage-board-${idx}`,
      kind: 'boarding',
      stageCode: isTransferBoarding ? 'D' : 'B',
      legIndex: idx,
      stepNumber,
      mode,
      modeLabel,
      title: isTransferBoarding
        ? `Transfer · Board ${modeLabel}`
        : `Board ${modeLabel} at ${leg.start_name}`,
      instruction: boardingIntro,
      spokenInstruction: spokenBoarding,
      subInstruction: routeDetail || `Alight at ${leg.end_name}.`,
      afterThisText: afterAlightSummary,
      headingToward: leg.end_name,
      boardingStopName: leg.start_name,
      alightingStopName: leg.end_name,
      routeName: leg.route_name,
      operator: leg.operator,
      fareEstimate: leg.fare_estimate,
      fareType: leg.fare_type,
      isTransferBoarding,
      startLat: leg.start_lat,
      startLng: leg.start_lng,
      startName: leg.start_name,
      targetLat: leg.start_lat,
      targetLng: leg.start_lng,
      targetName: leg.start_name,
      estimatedMinutes: leg.wait_time_minutes || 0,
      estimatedDistanceMeters: 0,
      intermediateStops: [],
      primaryActionLabel: "I've boarded",
      needsWalkingDirections: false,
      isTransitRide: false,
    });

    const intermediateStops = extractIntermediateStops(leg);
    const stopsHint =
      intermediateStops.length > 0
        ? `Passing ${intermediateStops.map((s) => s.name).join(' → ')} (${
            intermediateStops.length
          } intermediate ${intermediateStops.length === 1 ? 'stop' : 'stops'}).`
        : `Estimated ride time: ~${leg.duration_minutes} min.`;

    stages.push({
      id: `stage-ride-${idx}`,
      kind: 'in_transit',
      stageCode: 'C',
      legIndex: idx,
      stepNumber,
      mode,
      modeLabel,
      title: `Ride ${modeLabel} to ${leg.end_name}`,
      instruction: `Stay on board towards ${leg.end_name}. Alight at ${leg.end_name}.`,
      spokenInstruction: `You've boarded. Stay on the ${modeLabel}. Your alighting stop is ${leg.end_name}.`,
      subInstruction: stopsHint,
      afterThisText: afterAlightSummary,
      headingToward: leg.end_name,
      boardingStopName: leg.start_name,
      alightingStopName: leg.end_name,
      routeName: leg.route_name,
      operator: leg.operator,
      fareEstimate: leg.fare_estimate,
      fareType: leg.fare_type,
      startLat: leg.start_lat,
      startLng: leg.start_lng,
      startName: leg.start_name,
      targetLat: leg.end_lat,
      targetLng: leg.end_lng,
      targetName: leg.end_name,
      estimatedMinutes: Math.max(1, leg.duration_minutes),
      estimatedDistanceMeters: leg.distance_meters,
      intermediateStops,
      primaryActionLabel: "I've alighted",
      needsWalkingDirections: false,
      isTransitRide: true,
    });

    // If the next transit leg starts at a meaningfully different coordinate (> 45m away)
    // and there isn't already an explicit `walk` leg between them, insert a Stage D transfer walk.
    if (
      nextLeg &&
      nextLeg.mode.toLowerCase() !== 'walk' &&
      isValidLatLng(leg.end_lat, leg.end_lng) &&
      isValidLatLng(nextLeg.start_lat, nextLeg.start_lng)
    ) {
      const gapMeters = haversineDistanceMeters(
        leg.end_lat,
        leg.end_lng,
        nextLeg.start_lat,
        nextLeg.start_lng
      );
      if (gapMeters > 45) {
        const gapMin = estimateWalkingMinutesFromMeters(gapMeters, false);
        const nextMode = formatModeSpeechLabel(nextLeg.mode);
        stages.push({
          id: `stage-transfer-gap-${idx}`,
          kind: 'transfer_walk',
          stageCode: 'D',
          legIndex: idx + 1,
          stepNumber: idx + 2,
          mode: 'walk',
          modeLabel: 'Walk',
          title: `Walk to ${nextLeg.start_name}`,
          instruction: `Walk approximately ${gapMin} min (${formatDistanceHuman(
            gapMeters
          )} est.) from ${leg.end_name} to ${nextLeg.start_name}.`,
          spokenInstruction: `Your next boarding point, ${nextLeg.start_name}, is a short walk away.`,
          subInstruction: `Then look for a ${nextMode} heading towards ${nextLeg.end_name}.`,
          afterThisText: `Board ${nextMode} towards ${nextLeg.end_name}.`,
          boardingStopName: nextLeg.start_name,
          headingToward: nextLeg.end_name,
          startLat: leg.end_lat,
          startLng: leg.end_lng,
          startName: leg.end_name,
          targetLat: nextLeg.start_lat,
          targetLng: nextLeg.start_lng,
          targetName: nextLeg.start_name,
          estimatedMinutes: gapMin,
          estimatedDistanceMeters: gapMeters,
          intermediateStops: [],
          primaryActionLabel: "I've reached the next stop",
          needsWalkingDirections: true,
          isTransitRide: false,
        });
      }
    }
  }

  // Stage E — Final approach walk if destination coordinates are > 50m from the final alighting stop
  // and the itinerary did not already end with a `walk` leg.
  if (
    lastLeg.mode.toLowerCase() !== 'walk' &&
    typeof options.destinationLat === 'number' &&
    typeof options.destinationLng === 'number' &&
    isValidLatLng(options.destinationLat, options.destinationLng) &&
    isValidLatLng(lastLeg.end_lat, lastLeg.end_lng)
  ) {
    const finalWalkMeters = haversineDistanceMeters(
      lastLeg.end_lat,
      lastLeg.end_lng,
      options.destinationLat,
      options.destinationLng
    );
    if (finalWalkMeters > 50) {
      const finalWalkMin = estimateWalkingMinutesFromMeters(finalWalkMeters, false);
      stages.push({
        id: `stage-final-approach`,
        kind: 'final_walk',
        stageCode: 'E',
        legIndex: legs.length - 1,
        stepNumber: legs.length + 1,
        mode: 'walk',
        modeLabel: 'Walk',
        title: `Walk to ${finalDestName}`,
        instruction: `Walk approximately ${finalWalkMin} min (${formatDistanceHuman(
          finalWalkMeters
        )} est.) to ${finalDestName}.`,
        spokenInstruction: `Walk approximately ${finalWalkMin} ${
          finalWalkMin === 1 ? 'minute' : 'minutes'
        } to your destination.`,
        subInstruction: `Final walk after alighting at ${lastLeg.end_name}.`,
        startLat: lastLeg.end_lat,
        startLng: lastLeg.end_lng,
        startName: lastLeg.end_name,
        targetLat: options.destinationLat,
        targetLng: options.destinationLng,
        targetName: finalDestName,
        estimatedMinutes: finalWalkMin,
        estimatedDistanceMeters: finalWalkMeters,
        intermediateStops: [],
        primaryActionLabel: "I've arrived at my destination",
        needsWalkingDirections: true,
        isTransitRide: false,
      });
    }
  }

  // Terminal Arrived stage
  stages.push({
    id: 'stage-arrived',
    kind: 'arrived',
    stageCode: 'DONE',
    legIndex: Math.max(0, legs.length - 1),
    stepNumber: legs.length + 1,
    mode: 'walk',
    modeLabel: 'Arrived',
    title: 'Journey Completed',
    instruction: `You have arrived at ${finalDestName}.`,
    spokenInstruction: `You have arrived at your destination, ${finalDestName}.`,
    subInstruction: 'Thank you for travelling with Rydr.',
    targetLat: options.destinationLat ?? lastLeg.end_lat,
    targetLng: options.destinationLng ?? lastLeg.end_lng,
    targetName: finalDestName,
    estimatedMinutes: 0,
    estimatedDistanceMeters: 0,
    intermediateStops: [],
    primaryActionLabel: 'Done · Back to Home',
    needsWalkingDirections: false,
    isTransitRide: false,
  });

  return stages;
}

/**
 * Evaluates live passenger GPS against the current active stage without ever fabricating
 * coordinates or auto-boarding/auto-alighting the passenger.
 */
export function evaluateStageProgress(
  stages: JourneyStage[],
  stageIndex: number,
  passengerLocation: LocationData | null
): LiveStageProgress {
  const stage = stages[stageIndex];
  if (!stage || stage.kind === 'arrived') {
    return {
      distanceToTargetMeters: 0,
      estimatedMinutesRemaining: 0,
      totalJourneyMinutesRemaining: 0,
      percentageComplete: 100,
      remainingStopsCount: 0,
      nextIntermediateStopName: null,
      isApproachingTarget: false,
      hasReachedTarget: true,
      approachAnnouncement: null,
    };
  }

  const actionableCount = Math.max(1, stages.length - 1); // exclude terminal `arrived`
  const futureMinutes = stages
    .slice(stageIndex + 1)
    .reduce((acc, s) => acc + (s.estimatedMinutes || 0), 0);

  if (!passengerLocation || !isValidLatLng(passengerLocation.latitude, passengerLocation.longitude)) {
    const stageMins = Math.max(0, stage.estimatedMinutes);
    return {
      distanceToTargetMeters: null,
      estimatedMinutesRemaining: stageMins,
      totalJourneyMinutesRemaining: stageMins + futureMinutes,
      percentageComplete: Math.min(98, Math.round((stageIndex / actionableCount) * 100)),
      remainingStopsCount: stage.isTransitRide ? stage.intermediateStops.length + 1 : null,
      nextIntermediateStopName:
        stage.isTransitRide && stage.intermediateStops.length > 0
          ? stage.intermediateStops[0].name
          : null,
      isApproachingTarget: false,
      hasReachedTarget: false,
      approachAnnouncement: null,
    };
  }

  const distToTarget = haversineDistanceMeters(
    passengerLocation.latitude,
    passengerLocation.longitude,
    stage.targetLat,
    stage.targetLng
  );

  // Estimate remaining stage minutes using real GPS distance
  let stageRemainingMinutes = stage.estimatedMinutes;
  if (stage.needsWalkingDirections) {
    stageRemainingMinutes =
      distToTarget < 35 ? 1 : estimateWalkingMinutesFromMeters(distToTarget, false);
  } else if (stage.isTransitRide && stage.estimatedDistanceMeters > 0) {
    const ratio = Math.max(0.05, Math.min(1.4, distToTarget / stage.estimatedDistanceMeters));
    stageRemainingMinutes = Math.max(1, Math.round(stage.estimatedMinutes * ratio));
  }

  // Compute partial progress within the current stage
  const stageFraction =
    stage.estimatedDistanceMeters > 0
      ? Math.max(0, Math.min(1, 1 - distToTarget / Math.max(stage.estimatedDistanceMeters, 100)))
      : 0;
  const percentageComplete = Math.min(
    99,
    Math.round(((stageIndex + stageFraction) / actionableCount) * 100)
  );

  // Determine remaining real intermediate stops along an in-transit leg
  let remainingStopsCount: number | null = null;
  let nextIntermediateStopName: string | null = null;
  if (stage.isTransitRide) {
    if (stage.intermediateStops.length > 0) {
      // An intermediate stop is still ahead if its distance to the target alighting stop is
      // less than the passenger's current distance to the target alighting stop (+150m tolerance).
      const ahead = stage.intermediateStops.filter((stop) => {
        const stopToTarget = haversineDistanceMeters(
          stop.lat,
          stop.lng,
          stage.targetLat,
          stage.targetLng
        );
        return stopToTarget <= distToTarget + 150;
      });
      remainingStopsCount = ahead.length + 1; // +1 for the alighting stop itself
      nextIntermediateStopName = ahead[0]?.name ?? stage.targetName;
    } else {
      remainingStopsCount = 1;
      nextIntermediateStopName = stage.targetName;
    }
  }

  let isApproachingTarget = false;
  let hasReachedTarget = false;
  let approachAnnouncement: string | null = null;
  const goodFix =
    typeof passengerLocation.accuracy !== 'number' || passengerLocation.accuracy <= 65;

  if (stage.kind === 'access_to_boarding') {
    if (distToTarget <= 55 && goodFix) {
      hasReachedTarget = true;
      isApproachingTarget = true;
      approachAnnouncement = `You've arrived at ${stage.targetName}.`;
    } else if (distToTarget <= 140) {
      isApproachingTarget = true;
      approachAnnouncement = `You're approaching your boarding point, ${stage.targetName}.`;
    }
  } else if (stage.kind === 'in_transit') {
    const approachThreshold = stage.mode === 'keke' ? 350 : 650;
    if (distToTarget <= approachThreshold) {
      isApproachingTarget = true;
      approachAnnouncement = `You're approaching ${stage.targetName}. Get ready to alight.`;
    }
  } else if (stage.kind === 'transfer_walk') {
    if (distToTarget <= 55 && goodFix) {
      hasReachedTarget = true;
      isApproachingTarget = true;
      approachAnnouncement = `You've reached ${stage.targetName}.`;
    } else if (distToTarget <= 130) {
      isApproachingTarget = true;
      approachAnnouncement = `Your next boarding point, ${stage.targetName}, is just ahead.`;
    }
  } else if (stage.kind === 'final_walk') {
    if (distToTarget <= 45 && goodFix) {
      hasReachedTarget = true;
      isApproachingTarget = true;
      approachAnnouncement = `You have arrived at your destination.`;
    } else if (distToTarget <= 140) {
      isApproachingTarget = true;
      approachAnnouncement = `You're approaching your destination.`;
    }
  }

  return {
    distanceToTargetMeters: distToTarget,
    estimatedMinutesRemaining: stageRemainingMinutes,
    totalJourneyMinutesRemaining: stageRemainingMinutes + futureMinutes,
    percentageComplete,
    remainingStopsCount,
    nextIntermediateStopName,
    isApproachingTarget,
    hasReachedTarget,
    approachAnnouncement,
  };
}
