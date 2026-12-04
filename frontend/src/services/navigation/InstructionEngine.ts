import { JourneyObject } from '../../types/routing';
import { ProgressMetrics } from './ProgressEngine';
import { NavigationEventBus, NavigationEventType } from './NavigationEventBus';

export interface Instruction {
  primaryText: string;
  secondaryText?: string;
  icon: string;
  isApproaching: boolean;
}

export class InstructionEngine {
  private journey: JourneyObject;

  constructor(journey: JourneyObject) {
    this.journey = journey;
  }

  generateInstruction(metrics: ProgressMetrics): Instruction {
    const leg = this.journey.legs[metrics.currentLegIndex];
    if (!leg) {
      return {
        primaryText: 'You have arrived!',
        icon: 'flag-checkered',
        isApproaching: true
      };
    }

    const isApproaching = metrics.distanceRemainingMeters < 200; // less than 200m away

    if (isApproaching && metrics.currentLegIndex < this.journey.legs.length - 1) {
      // Approaching transfer
      NavigationEventBus.publish(NavigationEventType.StopApproaching, { legIndex: metrics.currentLegIndex });
      return {
        primaryText: `Prepare to transfer at ${leg.end_name}`,
        secondaryText: `In ${metrics.distanceRemainingMeters}m`,
        icon: 'transfer',
        isApproaching: true
      };
    }

    if (leg.mode === 'walk') {
      return {
        primaryText: `Walk to ${leg.end_name}`,
        secondaryText: `${metrics.distanceRemainingMeters}m remaining`,
        icon: 'walk',
        isApproaching: false
      };
    }

    return {
      primaryText: `Take ${leg.mode} to ${leg.end_name}`,
      secondaryText: `Operator: ${leg.operator || 'Unknown'}`,
      icon: 'bus',
      isApproaching: false
    };
  }
}
