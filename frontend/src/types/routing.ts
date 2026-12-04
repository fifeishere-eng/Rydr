export interface RoutingPreferences {
  minimize_walking: boolean;
  prefer_cheapest: boolean;
  prefer_fastest: boolean;
  max_transfers: number | null;
}

export interface JourneyLeg {
  mode: string; // 'walk', 'danfo', 'brt', 'keke', 'bus', 'ferry'
  start_name: string;
  end_name: string;
  start_lat: number;
  start_lng: number;
  end_lat: number;
  end_lng: number;
  departure_time: string;
  arrival_time: string;
  duration_minutes: number;
  distance_meters: number;
  polyline: string | null;
  coordinates?: number[][]; // [[lat, lng], ...]
  route_id: string | null;
  route_name?: string | null;
  operator: string | null;
  wait_time_minutes: number;
  fare_estimate: number;
  fare_type?: 'verified' | 'provider_estimate' | 'model_estimate' | 'user_confirmed' | string;
  duration_type?: string;
  instruction?: string | null;
  verification_status?: string;
}

export interface Metric {
  type: string;
  value: string;
  label: string;
}

export interface Badge {
  label: string;
  color: string;
}

export interface TimelineItem {
  mode: string;
  duration_minutes: number;
}

export interface JourneyObject {
  id: string;
  summary: string;
  origin_name?: string;
  destination_name?: string;
  transport_modes?: string[];
  departure_time: string;
  arrival_time: string;
  metrics: Metric[];
  badges: Badge[];
  timeline: TimelineItem[];
  legs: JourneyLeg[];
  total_duration_minutes: number;
  total_walking_meters: number;
  total_fare: number;
  fare_type?: string;
  duration_type?: string;
  number_of_transfers: number;
  confidence_score: number;
  explanation: string;
  provenance?: Record<string, any>;
  generated_at: string;
  expires_at: string;
  graph_snapshot_version: string;
  routing_algorithm_version: string;
  isDemoData?: boolean;
}

export interface RouteGenerationResult {
  journeys: JourneyObject[];
  dataSource: 'live_graph' | 'demo_preview' | 'unavailable';
  graphSnapshotVersion?: string | null;
  errorMessage?: string;
}

export interface RouteGenerationResponse {
  journeys: JourneyObject[];
  data_source?: string;
  graph_snapshot_version?: string | null;
}
