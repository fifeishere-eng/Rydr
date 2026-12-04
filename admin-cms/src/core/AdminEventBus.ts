type EventCallback = (payload: any) => void;

export enum AdminEventType {
  GRAPH_VERSION_ACTIVATED = 'GRAPH_VERSION_ACTIVATED',
  INCIDENT_CREATED = 'INCIDENT_CREATED',
  GPS_DEGRADED = 'GPS_DEGRADED',
  BACKGROUND_STALLED = 'BACKGROUND_STALLED',
  SYSTEM_HEALTH_UPDATED = 'SYSTEM_HEALTH_UPDATED',
}

export class AdminEventBus {
  private static instance: AdminEventBus;
  private listeners: Map<AdminEventType, Set<EventCallback>> = new Map();

  private constructor() {}

  static getInstance(): AdminEventBus {
    if (!this.instance) {
      this.instance = new AdminEventBus();
    }
    return this.instance;
  }

  subscribe(eventType: AdminEventType, callback: EventCallback) {
    if (!this.listeners.has(eventType)) {
      this.listeners.set(eventType, new Set());
    }
    this.listeners.get(eventType)!.add(callback);
    
    return () => {
      this.listeners.get(eventType)?.delete(callback);
    };
  }

  publish(eventType: AdminEventType, payload?: any) {
    if (this.listeners.has(eventType)) {
      this.listeners.get(eventType)!.forEach(callback => {
        try {
          callback(payload);
        } catch (e) {
          console.error(`[AdminEventBus] Error in callback for ${eventType}`, e);
        }
      });
    }
  }
}
