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

export interface VerificationDisplay {
  status: string;
  label: string;
  isVerified: boolean;
}

export function getVerificationDisplay(status?: string | null): VerificationDisplay {
  const normalized = (status || 'estimated').toLowerCase();
  switch (normalized) {
    case 'verified':
      return { status: normalized, label: 'Verified', isVerified: true };
    case 'provider_supplied':
      return { status: normalized, label: 'Feed Supplied', isVerified: false };
    case 'community_submitted':
      return { status: normalized, label: 'Community-Submitted', isVerified: false };
    case 'unverified':
      return { status: normalized, label: 'Unverified', isVerified: false };
    case 'disputed':
      return { status: normalized, label: 'Disputed', isVerified: false };
    case 'mixed':
      return { status: normalized, label: 'Mixed Verification', isVerified: false };
    case 'estimated':
    default:
      return { status: 'estimated', label: 'Estimated', isVerified: false };
  }
}

export interface RouteCardViewModel {
  id: string;
  summary: string;
  departureTime: string;
  arrivalTime: string;
  explanation: string;
  confidenceScore: number;
  verificationStatus: string;
  interchangeNames: string[];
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

    const provenanceInterchanges = Array.isArray(journey.provenance?.interchanges)
      ? journey.provenance?.interchanges
          .map((item: any) => item?.stop_name)
          .filter((name: any): name is string => typeof name === 'string' && name.length > 0)
      : [];
    const legInterchanges = (journey.legs || [])
      .map((leg) => leg.interchange_hub?.stop_name)
      .filter((name): name is string => typeof name === 'string' && name.length > 0);
    const interchangeNames = Array.from(
      new Set(provenanceInterchanges.length > 0 ? provenanceInterchanges : legInterchanges)
    );
    const verificationStatus =
      journey.verification_status ||
      (typeof journey.provenance?.verification_status === 'string'
        ? journey.provenance.verification_status
        : 'estimated');

    return {
      id: journey.id,
      summary: journey.summary,
      departureTime: journey.departure_time,
      arrivalTime: journey.arrival_time,
      explanation: journey.explanation || '',
      confidenceScore: journey.confidence_score ?? 0.8,
      verificationStatus,
      interchangeNames,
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
