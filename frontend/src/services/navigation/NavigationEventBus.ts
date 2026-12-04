export enum NavigationEventType {
  PositionUpdated = 'PositionUpdated',
  ProgressUpdated = 'ProgressUpdated',
  LegStarted = 'LegStarted',
  LegCompleted = 'LegCompleted',
  StopApproaching = 'StopApproaching',
  OffRouteDetected = 'OffRouteDetected',
  RerouteTriggered = 'RerouteTriggered',
  RerouteCompleted = 'RerouteCompleted',
  GPSDegraded = 'GPSDegraded',
  InstructionGenerated = 'InstructionGenerated',
  JourneyCompleted = 'JourneyCompleted',
}

export interface NavigationEvent<T = any> {
  type: NavigationEventType;
  timestamp: number;
  payload?: T;
}

type EventHandler = (event: NavigationEvent) => void;

class NavigationEventBusImpl {
  private listeners: Map<NavigationEventType, Set<EventHandler>> = new Map();

  subscribe(eventType: NavigationEventType, handler: EventHandler): () => void {
    if (!this.listeners.has(eventType)) {
      this.listeners.set(eventType, new Set());
    }
    this.listeners.get(eventType)!.add(handler);
    return () => {
      this.listeners.get(eventType)?.delete(handler);
    };
  }

  publish<T>(eventType: NavigationEventType, payload?: T): void {
    const event: NavigationEvent<T> = {
      type: eventType,
      timestamp: Date.now(),
      payload,
    };
    const handlers = this.listeners.get(eventType);
    if (handlers) {
      handlers.forEach((handler) => {
        try {
          handler(event);
        } catch (err) {
          console.error(`[NavigationEventBus] Handler error for ${eventType}:`, err);
        }
      });
    }
  }

  clear(): void {
    this.listeners.clear();
  }
}

export const NavigationEventBus = new NavigationEventBusImpl();
