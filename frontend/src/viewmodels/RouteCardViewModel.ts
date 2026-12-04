import { JourneyObject, JourneyLeg } from '../types/routing';

export interface RouteMetricVM {
  icon: string;
  value: string;
  label: string;
}

export interface RouteBadgeVM {
  label: string;
  color: string;
}

export interface RouteTimelineVM {
  mode: string;
  durationMinutes: number;
  widthPercentage: number;
}

export interface RouteCardViewModel {
  id: string;
  summary: string;
  departureTime: string;
  arrivalTime: string;
  explanation: string;
  confidenceScore: number;
  totalDurationMinutes: number;
  totalFare: number;
  fareType: string;
  totalWalkingMeters: number;
  numberOfTransfers: number;
  transportModes: string[];
  metrics: RouteMetricVM[];
  badges: RouteBadgeVM[];
  timeline: RouteTimelineVM[];
  legs: JourneyLeg[];
  isExpired: boolean;
  isDemoData: boolean;
}

export class RouteCardViewModelMapper {
  static fromDomain(journey: JourneyObject): RouteCardViewModel {
    const isExpired = new Date(journey.expires_at) < new Date();

    const metrics: RouteMetricVM[] = (journey.metrics || []).map((m) => ({
      icon: m.type === 'duration' ? 'clock' : m.type === 'fare' ? 'cash' : 'walk',
      value: m.value,
      label: m.label,
    }));

    const badges: RouteBadgeVM[] = (journey.badges || []).map((b) => ({
      label: b.label,
      color: b.color,
    }));

    const totalDuration = journey.total_duration_minutes > 0 ? journey.total_duration_minutes : 1;
    const timeline: RouteTimelineVM[] = (journey.timeline || []).map((t) => ({
      mode: t.mode,
      durationMinutes: t.duration_minutes,
      widthPercentage: Math.max(8, (t.duration_minutes / totalDuration) * 100),
    }));

    const derivedModes =
      journey.transport_modes && journey.transport_modes.length > 0
        ? journey.transport_modes
        : Array.from(new Set((journey.legs || []).map((l) => l.mode.toLowerCase())));

    return {
      id: journey.id,
      summary: journey.summary,
      departureTime: journey.departure_time,
      arrivalTime: journey.arrival_time,
      explanation: journey.explanation || '',
      confidenceScore: journey.confidence_score ?? 0.8,
      totalDurationMinutes: journey.total_duration_minutes,
      totalFare: journey.total_fare,
      fareType: journey.fare_type || 'model_estimate',
      totalWalkingMeters: journey.total_walking_meters,
      numberOfTransfers: journey.number_of_transfers,
      transportModes: derivedModes,
      metrics,
      badges,
      timeline,
      legs: journey.legs || [],
      isExpired,
      isDemoData: Boolean(journey.isDemoData),
    };
  }
}
