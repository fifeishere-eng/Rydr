import { NavigationEventBus, NavigationEventType } from '../navigation/NavigationEventBus';
import { TelemetryOrchestrator } from './TelemetryOrchestrator';
import { TelemetryEvent, TelemetryPayload } from '../../types/telemetry';
import { JourneyLifecycleManager } from '../lifecycle/JourneyLifecycleManager';
import { SamplingPolicy } from './SamplingPolicy';
import { JourneyHealthEngine } from './JourneyHealthEngine';

export class NavigationTelemetryLogger {
  private static instance: NavigationTelemetryLogger;
  
  private constructor() {
    this.subscribeToEvents();
  }

  static getInstance(): NavigationTelemetryLogger {
    if (!this.instance) {
      this.instance = new NavigationTelemetryLogger();
    }
    return this.instance;
  }

  private subscribeToEvents() {
    NavigationEventBus.subscribe(NavigationEventType.GPSDegraded, () => {
      this.logEvent(TelemetryEvent.GPS_DEGRADED, true);
    });

    NavigationEventBus.subscribe(NavigationEventType.OffRouteDetected, (e) => {
      this.logEvent(TelemetryEvent.ROUTE_DEVIATED, true, { 
        distance_from_route_meters: (e.payload as any).distance 
      });
    });

    NavigationEventBus.subscribe(NavigationEventType.JourneyCompleted, () => {
      this.logEvent(TelemetryEvent.NAVIGATION_COMPLETED, true);
    });
  }

  private logEvent(eventType: TelemetryEvent, isCritical: boolean, additionalData: Record<string, any> = {}) {
    if (!SamplingPolicy.shouldLogTelemetryEvent(isCritical)) {
      return;
    }

    const session = JourneyLifecycleManager.getInstance().getCurrentSession();
    if (!session) return;

    const payload: TelemetryPayload = {
      schema_version: '1.0.0',
      app_version: '1.0.0', // from package.json in real app
      build_number: '1',
      platform: 'ios', // from Platform.OS in React Native
      device_model: 'iPhone 13', // from expo-device
      os_version: '15.0',
      trace_id: session.traceId,
      session_id: session.sessionId,
      event_type: eventType,
      timestamp: new Date().toISOString(),
      data: {
        journey_id: session.activeJourney?.id,
        health_score: JourneyHealthEngine.getInstance().getHealthScore(),
        ...additionalData
      }
    };

    TelemetryOrchestrator.getInstance().enqueueEvent(payload);
  }
}
