import { apiClient } from '../api/client';
import { JourneyObject, RoutingPreferences, RouteGenerationResult } from '../types/routing';
import { isDemoFallbackAllowed } from '../store/useSettingsStore';
import { MOCK_TRANSIT_ENV } from '../utils/mock-data';
import {
  classifyEmptyRouteResponse,
  classifyRoutingRequestError,
  formatLagosIsoTimestamp,
} from '../utils/departureTime';

export interface RouteQueryParams {
  originLat: number;
  originLng: number;
  originStopId?: string | null;
  originName?: string;
  destStopId?: string | null;
  destLat?: number | null;
  destLng?: number | null;
  destName?: string;
  prefs?: RoutingPreferences;
  departureTime?: string;
  signal?: AbortSignal;
}

export interface RerouteQueryParams {
  currentLat: number;
  currentLng: number;
  destStopId?: string | null;
  destLat?: number | null;
  destLng?: number | null;
  destName?: string;
  previousJourneyId: string;
  prefs?: RoutingPreferences;
  departureTime?: string;
  signal?: AbortSignal;
}

export class RoutingRepository {
  async generateRoutes(
    originLat: number,
    originLng: number,
    destStopId: string | null,
    prefs?: RoutingPreferences,
    departureTime?: string,
    extra?: Partial<RouteQueryParams>
  ): Promise<RouteGenerationResult> {
    const preferences: RoutingPreferences = prefs || {
      minimize_walking: false,
      prefer_cheapest: false,
      prefer_fastest: true,
      max_transfers: null,
    };

    const requestedDepartureIso = departureTime || formatLagosIsoTimestamp(new Date());

    try {
      const response = await apiClient.post(
        '/routing/generate',
        {
          origin_lat: originLat,
          origin_lng: originLng,
          origin_type: extra?.originStopId ? 'Bus Stop' : 'Custom',
          origin_name: extra?.originName || null,
          origin_bus_stop_id: extra?.originStopId || null,
          destination_id: destStopId || null,
          destination_name: extra?.destName || null,
          destination_lat: extra?.destLat ?? null,
          destination_lng: extra?.destLng ?? null,
          departure_time: requestedDepartureIso,
          preferences,
        },
        extra?.signal ? { signal: extra.signal } : undefined
      );

      const envelope = response.data;
      const payload = envelope?.data || envelope;
      const journeys: JourneyObject[] = (payload?.journeys || []).map((j: JourneyObject) => ({
        ...j,
        isDemoData: false,
      }));

      if (journeys.length === 0) {
        const classified = classifyEmptyRouteResponse({
          dataSource: payload?.data_source,
          emptyReason: payload?.empty_reason,
          serviceWindowHint: payload?.service_window_hint,
          serverMessage: envelope?.message,
          departureIso: requestedDepartureIso,
        });
        return {
          journeys: [],
          dataSource: payload?.data_source === 'unavailable' ? 'unavailable' : 'live_graph',
          graphSnapshotVersion: payload?.graph_snapshot_version || null,
          errorMessage: classified.message,
          failureReason: classified.failureReason,
          serviceWindowHint: classified.serviceWindowHint,
          nextServiceDepartureTime: payload?.next_service_departure_time || null,
          coverageDetail: payload?.coverage_detail || null,
        };
      }

      return {
        journeys,
        dataSource: 'live_graph',
        graphSnapshotVersion: payload?.graph_snapshot_version || journeys[0].graph_snapshot_version,
      };
    } catch (error: any) {
      const classified = classifyRoutingRequestError(error);
      if (classified.failureReason === 'canceled') {
        return {
          journeys: [],
          dataSource: 'live_graph',
          failureReason: 'canceled',
        };
      }

      const allowDemo = isDemoFallbackAllowed();

      if (!allowDemo) {
        return {
          journeys: [],
          dataSource: 'unavailable',
          errorMessage: classified.message,
          failureReason: classified.failureReason,
          httpStatus: classified.httpStatus,
        };
      }

      const demoJourneys = this._buildLabeledDemoJourneys(
        originLat,
        originLng,
        destStopId,
        requestedDepartureIso,
        extra?.originName,
        extra?.destName,
        extra?.destLat,
        extra?.destLng
      );

      return {
        journeys: demoJourneys,
        dataSource: 'demo_preview',
        graphSnapshotVersion: 'demo-preview',
      };
    }
  }

  async rerouteJourney(params: RerouteQueryParams): Promise<RouteGenerationResult> {
    const preferences: RoutingPreferences = params.prefs || {
      minimize_walking: false,
      prefer_cheapest: false,
      prefer_fastest: true,
      max_transfers: null,
    };

    const requestedDepartureIso = params.departureTime || formatLagosIsoTimestamp(new Date());

    try {
      const response = await apiClient.post(
        '/routing/reroute',
        {
          current_lat: params.currentLat,
          current_lng: params.currentLng,
          destination_id: params.destStopId || null,
          destination_name: params.destName || null,
          destination_lat: params.destLat ?? null,
          destination_lng: params.destLng ?? null,
          previous_journey_id: params.previousJourneyId,
          departure_time: requestedDepartureIso,
          preferences,
        },
        params.signal ? { signal: params.signal } : undefined
      );

      const envelope = response.data;
      const payload = envelope?.data || envelope;
      const journeys: JourneyObject[] = (payload?.journeys || []).map((j: JourneyObject) => ({
        ...j,
        isDemoData: false,
      }));

      if (journeys.length === 0) {
        const classified = classifyEmptyRouteResponse({
          dataSource: payload?.data_source,
          emptyReason: payload?.empty_reason,
          serviceWindowHint: payload?.service_window_hint,
          serverMessage: envelope?.message,
          departureIso: requestedDepartureIso,
        });
        return {
          journeys: [],
          dataSource: payload?.data_source === 'unavailable' ? 'unavailable' : 'live_graph',
          graphSnapshotVersion: payload?.graph_snapshot_version || null,
          errorMessage: classified.message,
          failureReason: classified.failureReason,
          serviceWindowHint: classified.serviceWindowHint,
          nextServiceDepartureTime: payload?.next_service_departure_time || null,
          coverageDetail: payload?.coverage_detail || null,
        };
      }

      return {
        journeys,
        dataSource: 'live_graph',
        graphSnapshotVersion: payload?.graph_snapshot_version || journeys[0].graph_snapshot_version,
      };
    } catch (error: any) {
      const classified = classifyRoutingRequestError(error);
      if (classified.failureReason === 'canceled') {
        return {
          journeys: [],
          dataSource: 'live_graph',
          failureReason: 'canceled',
        };
      }
      return {
        journeys: [],
        dataSource: 'unavailable',
        errorMessage:
          classified.message ||
          'Rerouting failed because the Rydr routing server could not be reached.',
        failureReason: classified.failureReason,
        httpStatus: classified.httpStatus,
      };
    }
  }

  private _buildLabeledDemoJourneys(
    originLat: number,
    originLng: number,
    destStopId: string | null,
    departureTime?: string,
    originName?: string,
    destName?: string,
    destLat?: number | null,
    destLng?: number | null
  ): JourneyObject[] {
    const depMs = departureTime ? new Date(departureTime).getTime() : Date.now();
    const startStop = MOCK_TRANSIT_ENV.stops[1]; // Yaba
    const matchedEnd = MOCK_TRANSIT_ENV.stops.find((s) => s.id === destStopId) || MOCK_TRANSIT_ENV.stops[3];
    const finalDestName = destName || matchedEnd.name;
    const finalDestLat = destLat ?? matchedEnd.lat;
    const finalDestLng = destLng ?? matchedEnd.lng;
    const startLabel = originName || startStop.name;
    const cmsStop = MOCK_TRANSIT_ENV.stops[2];

    return [
      {
        id: `demo-brt-${depMs}`,
        summary: 'Walk → BRT → Walk',
        origin_name: startLabel,
        destination_name: finalDestName,
        transport_modes: ['walk', 'brt'],
        departure_time: new Date(depMs).toISOString(),
        arrival_time: new Date(depMs + 42 * 60000).toISOString(),
        metrics: [
          { type: 'duration', value: '42 min', label: 'Est. Time' },
          { type: 'fare', value: '~₦750', label: 'Est. Fare' },
          { type: 'walk', value: '520m', label: 'Walk' },
        ],
        badges: [
          { label: 'RECOMMENDED', color: '#0F9D68' },
          { label: 'FASTEST', color: '#2563EB' },
          { label: 'FEWEST TRANSFERS', color: '#7C3AED' },
        ],
        timeline: [
          { mode: 'walk', duration_minutes: 5 },
          { mode: 'brt', duration_minutes: 33 },
          { mode: 'walk', duration_minutes: 4 },
        ],
        total_duration_minutes: 42,
        total_walking_meters: 520,
        total_fare: 750,
        fare_type: 'model_estimate',
        duration_type: 'model_estimate',
        number_of_transfers: 0,
        confidence_score: 0.88,
        explanation: 'Direct BRT corridor option. Development preview estimate — connect backend for live routing.',
        generated_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 15 * 60000).toISOString(),
        graph_snapshot_version: 'demo-preview',
        routing_algorithm_version: '2.0',
        isDemoData: true,
        legs: [
          {
            mode: 'walk',
            start_name: startLabel,
            end_name: `${startStop.name} BRT Bay`,
            start_lat: originLat,
            start_lng: originLng,
            end_lat: startStop.lat,
            end_lng: startStop.lng,
            departure_time: new Date(depMs).toISOString(),
            arrival_time: new Date(depMs + 5 * 60000).toISOString(),
            duration_minutes: 5,
            distance_meters: 320,
            polyline: null,
            coordinates: [
              [originLat, originLng],
              [startStop.lat, startStop.lng],
            ],
            route_id: null,
            operator: null,
            wait_time_minutes: 0,
            fare_estimate: 0,
            fare_type: 'verified',
            instruction: `Walk 5 min (320m) from ${startLabel} to ${startStop.name} BRT Bay.`,
          },
          {
            mode: 'brt',
            start_name: `${startStop.name} BRT Bay`,
            end_name: finalDestName,
            start_lat: startStop.lat,
            start_lng: startStop.lng,
            end_lat: finalDestLat,
            end_lng: finalDestLng,
            departure_time: new Date(depMs + 5 * 60000).toISOString(),
            arrival_time: new Date(depMs + 38 * 60000).toISOString(),
            duration_minutes: 33,
            distance_meters: 14200,
            polyline: null,
            coordinates: [
              [startStop.lat, startStop.lng],
              [cmsStop.lat, cmsStop.lng],
              [finalDestLat, finalDestLng],
            ],
            route_id: 'brt-oshodi-tbs',
            route_name: 'Lagos Mainland – Island BRT',
            operator: 'LAMATA / Primero BRT',
            wait_time_minutes: 4,
            fare_estimate: 750,
            fare_type: 'model_estimate',
            instruction: `Board BRT toward ${finalDestName} at ${startStop.name} BRT Bay, ride 33 min, and alight at ${finalDestName}.`,
          },
          {
            mode: 'walk',
            start_name: finalDestName,
            end_name: `${finalDestName} Arrival`,
            start_lat: finalDestLat,
            start_lng: finalDestLng,
            end_lat: finalDestLat + 0.001,
            end_lng: finalDestLng + 0.001,
            departure_time: new Date(depMs + 38 * 60000).toISOString(),
            arrival_time: new Date(depMs + 42 * 60000).toISOString(),
            duration_minutes: 4,
            distance_meters: 200,
            polyline: null,
            coordinates: [
              [finalDestLat, finalDestLng],
              [finalDestLat + 0.001, finalDestLng + 0.001],
            ],
            route_id: null,
            operator: null,
            wait_time_minutes: 0,
            fare_estimate: 0,
            fare_type: 'verified',
            instruction: `Walk 4 min (200m) to reach your destination at ${finalDestName}.`,
          },
        ],
      },
      {
        id: `demo-danfo-${depMs}`,
        summary: 'Walk → Danfo → Transfer → Danfo',
        origin_name: startLabel,
        destination_name: finalDestName,
        transport_modes: ['walk', 'danfo'],
        departure_time: new Date(depMs + 3 * 60000).toISOString(),
        arrival_time: new Date(depMs + 54 * 60000).toISOString(),
        metrics: [
          { type: 'duration', value: '51 min', label: 'Est. Time' },
          { type: 'fare', value: '~₦450', label: 'Est. Fare' },
          { type: 'walk', value: '280m', label: 'Walk' },
        ],
        badges: [{ label: 'CHEAPEST', color: '#059669' }],
        timeline: [
          { mode: 'walk', duration_minutes: 3 },
          { mode: 'danfo', duration_minutes: 22 },
          { mode: 'walk', duration_minutes: 2 },
          { mode: 'danfo', duration_minutes: 24 },
        ],
        total_duration_minutes: 51,
        total_walking_meters: 280,
        total_fare: 450,
        fare_type: 'model_estimate',
        duration_type: 'model_estimate',
        number_of_transfers: 1,
        confidence_score: 0.76,
        explanation: '1 transfer at CMS Bus Terminal. Lower estimated fare; travel time varies with Lagos traffic.',
        generated_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 15 * 60000).toISOString(),
        graph_snapshot_version: 'demo-preview',
        routing_algorithm_version: '2.0',
        isDemoData: true,
        legs: [
          {
            mode: 'walk',
            start_name: startLabel,
            end_name: `${startStop.name} Motor Park`,
            start_lat: originLat,
            start_lng: originLng,
            end_lat: startStop.lat,
            end_lng: startStop.lng,
            departure_time: new Date(depMs + 3 * 60000).toISOString(),
            arrival_time: new Date(depMs + 6 * 60000).toISOString(),
            duration_minutes: 3,
            distance_meters: 180,
            polyline: null,
            coordinates: [
              [originLat, originLng],
              [startStop.lat, startStop.lng],
            ],
            route_id: null,
            operator: null,
            wait_time_minutes: 0,
            fare_estimate: 0,
            fare_type: 'verified',
            instruction: `Walk 3 min (180m) to ${startStop.name} Motor Park.`,
          },
          {
            mode: 'danfo',
            start_name: `${startStop.name} Motor Park`,
            end_name: cmsStop.name,
            start_lat: startStop.lat,
            start_lng: startStop.lng,
            end_lat: cmsStop.lat,
            end_lng: cmsStop.lng,
            departure_time: new Date(depMs + 6 * 60000).toISOString(),
            arrival_time: new Date(depMs + 28 * 60000).toISOString(),
            duration_minutes: 22,
            distance_meters: 7200,
            polyline: null,
            coordinates: [
              [startStop.lat, startStop.lng],
              [cmsStop.lat, cmsStop.lng],
            ],
            route_id: 'danfo-yaba-cms',
            route_name: 'Yaba – Costain – CMS Danfo',
            operator: 'Commercial Danfo',
            wait_time_minutes: 3,
            fare_estimate: 200,
            fare_type: 'model_estimate',
            instruction: `Board Danfo at ${startStop.name} Motor Park toward ${cmsStop.name} (22 min · Est. ₦200).`,
          },
          {
            mode: 'walk',
            start_name: cmsStop.name,
            end_name: `${cmsStop.name} Island Loading Bay`,
            start_lat: cmsStop.lat,
            start_lng: cmsStop.lng,
            end_lat: cmsStop.lat + 0.0005,
            end_lng: cmsStop.lng + 0.0008,
            departure_time: new Date(depMs + 28 * 60000).toISOString(),
            arrival_time: new Date(depMs + 30 * 60000).toISOString(),
            duration_minutes: 2,
            distance_meters: 100,
            polyline: null,
            coordinates: [
              [cmsStop.lat, cmsStop.lng],
              [cmsStop.lat + 0.0005, cmsStop.lng + 0.0008],
            ],
            route_id: null,
            operator: null,
            wait_time_minutes: 0,
            fare_estimate: 0,
            fare_type: 'verified',
            instruction: `Walk 2 min (100m) to transfer at ${cmsStop.name} Island Loading Bay.`,
          },
          {
            mode: 'danfo',
            start_name: `${cmsStop.name} Island Loading Bay`,
            end_name: finalDestName,
            start_lat: cmsStop.lat + 0.0005,
            start_lng: cmsStop.lng + 0.0008,
            end_lat: finalDestLat,
            end_lng: finalDestLng,
            departure_time: new Date(depMs + 30 * 60000).toISOString(),
            arrival_time: new Date(depMs + 54 * 60000).toISOString(),
            duration_minutes: 24,
            distance_meters: 9400,
            polyline: null,
            coordinates: [
              [cmsStop.lat + 0.0005, cmsStop.lng + 0.0008],
              [finalDestLat, finalDestLng],
            ],
            route_id: 'danfo-cms-lekki-ajah',
            route_name: 'CMS – Victoria Island – Lekki Danfo',
            operator: 'Commercial Danfo',
            wait_time_minutes: 3,
            fare_estimate: 250,
            fare_type: 'model_estimate',
            instruction: `Transfer and board Danfo toward ${finalDestName} at ${cmsStop.name} (24 min · Est. ₦250).`,
          },
        ],
      },
    ];
  }
}
