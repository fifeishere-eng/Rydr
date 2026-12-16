export interface RoutingPreferences {
  minimize_walking: boolean;
  prefer_cheapest: boolean;
  prefer_fastest: boolean;
  max_transfers: number | null;
  max_direct_walk_meters?: number | null;
  max_access_walk_meters?: number | null;
  max_transfer_walk_meters?: number | null;
  max_egress_walk_meters?: number | null;
  max_total_walk_meters?: number | null;
}

export interface LegStop {
  id?: string | null;
  name: string;
  lat: number;
  lng: number;
}

export interface InterchangeHubInfo {
  stop_id?: string | null;
  stop_name?: string | null;
  is_interchange?: boolean;
  hub_role?: string | null;
  connecting_modes?: string[];
  connecting_route_count?: number;
  bay_layout?: string | null;
  safety_landmark?: string | null;
  transfer_tip?: string | null;
}

export interface JourneyLeg {
  mode: string; // 'walk', 'danfo', 'brt', 'keke', 'bus', 'ferry', 'shuttle'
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
  stops?: LegStop[];
  geometry_source?: 'corridor_direct' | 'osm_road_approx' | 'verified_transit_path' | 'mixed' | string;
  route_id: string | null;
  route_name?: string | null;
  operator: string | null;
  wait_time_minutes: number;
  fare_estimate: number;
  fare_type?: 'verified' | 'provider_estimate' | 'model_estimate' | 'user_confirmed' | string;
  duration_type?: string;
  instruction?: string | null;
  verification_status?: string;
  interchange_hub?: InterchangeHubInfo | null;
  transfer_tip?: string | null;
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
  verification_status?: string;
  generated_at: string;
  expires_at: string;
  graph_snapshot_version: string;
  routing_algorithm_version: string;
  isDemoData?: boolean;
}

export type RouteFailureReason =
  | 'no_scheduled_service'
  | 'no_nearby_transit_stop'
  | 'no_connecting_route'
  | 'graph_unavailable'
  | 'transit_data_unverified'
  | 'outside_service_area'
  | 'backend_error'
  | 'timeout_error'
  | 'service_unreachable'
  | 'network_error'
  | 'canceled';

export type DepartureTimeMode = 'now' | 'time' | 'datetime';

export interface RouteGenerationResult {
  journeys: JourneyObject[];
  dataSource: 'live_graph' | 'demo_preview' | 'unavailable';
  graphSnapshotVersion?: string | null;
  errorMessage?: string;
  failureReason?: RouteFailureReason;
  serviceWindowHint?: string | null;
  nextServiceDepartureTime?: string | null;
  coverageDetail?: Record<string, any> | null;
  httpStatus?: number;
}

export interface RouteGenerationResponse {
  journeys: JourneyObject[];
  data_source?: string;
  graph_snapshot_version?: string | null;
  empty_reason?: string | null;
  service_window_hint?: string | null;
  next_service_departure_time?: string | null;
  coverage_detail?: Record<string, any> | null;
}
