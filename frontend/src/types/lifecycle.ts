import { JourneyObject } from './routing';

export enum JourneyLifecycleState {
  DRAFT = 'DRAFT',             // Routes generated but not yet confirmed
  CONFIRMED = 'CONFIRMED',     // User has selected a route
  NAVIGATING = 'NAVIGATING',   // Active GPS tracking
  PAUSED = 'PAUSED',           // App in background, optional logic suspension
  COMPLETED = 'COMPLETED',     // Arrived at destination
  ARCHIVED = 'ARCHIVED',       // Session cleaned up and moved to historical storage
  ABANDONED = 'ABANDONED'      // User explicitly cancelled or app killed and recovered as stale
}

export interface BackgroundSession {
  trackingProfile: string;
  lastBackgroundUpdate: string | null;
  lastNotificationSent: string | null;
  executionMode: string;
}

export interface JourneySessionState {
  sessionId: string;
  traceId: string; // The unified trace ID for the entire lifecycle
  lifecycleState: JourneyLifecycleState;
  activeJourney: JourneyObject | null;
  startedAt: string | null;
  completedAt: string | null;
  lastKnownLat: number | null;
  lastKnownLng: number | null;
  graphSnapshotVersion: string;
  routingAlgorithmVersion: string;
  backgroundMetadata?: BackgroundSession;
}
