export enum TelemetryEvent {
  GPS_DEGRADED = 'GPS_DEGRADED',
  GPS_RECOVERED = 'GPS_RECOVERED',
  ROUTE_DEVIATED = 'ROUTE_DEVIATED',
  BACKGROUND_STALLED = 'BACKGROUND_STALLED',
  BACKGROUND_RECOVERED = 'BACKGROUND_RECOVERED',
  NOTIFICATION_DELIVERED = 'NOTIFICATION_DELIVERED',
  NOTIFICATION_DISMISSED = 'NOTIFICATION_DISMISSED',
  NAVIGATION_STARTED = 'NAVIGATION_STARTED',
  NAVIGATION_COMPLETED = 'NAVIGATION_COMPLETED',
  NAVIGATION_CANCELLED = 'NAVIGATION_CANCELLED',
  REROUTE_TRIGGERED = 'REROUTE_TRIGGERED',
  REROUTE_COMPLETED = 'REROUTE_COMPLETED',
  CRASH_RECOVERED = 'CRASH_RECOVERED',
}

export interface TelemetryPayload {
  schema_version: string; // e.g. "1.0.0"
  app_version: string;
  build_number: string;
  platform: 'ios' | 'android' | 'web';
  device_model: string;
  os_version: string;
  
  trace_id: string;      // The unified Journey trace ID
  session_id: string;    // Auth/App session ID
  
  event_type: TelemetryEvent;
  timestamp: string;     // ISO 8601
  
  // Privacy-Filtered Data
  // NO RAW GPS
  data: {
    journey_id?: string;
    stop_id?: string;
    distance_from_route_meters?: number;
    battery_level?: number;
    accuracy_meters?: number;
    speed_mps?: number;
    health_score?: number;
    [key: string]: any;
  };
}
