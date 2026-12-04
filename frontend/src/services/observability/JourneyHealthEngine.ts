import { NavigationEventBus, NavigationEventType } from '../navigation/NavigationEventBus';

export interface JourneyHealthMetrics {
  score: number; // 0 to 100
  gpsDrops: number;
  routeDeviations: number;
  backgroundStalls: number;
}

export class JourneyHealthEngine {
  private static instance: JourneyHealthEngine;
  
  private metrics: JourneyHealthMetrics = {
    score: 100,
    gpsDrops: 0,
    routeDeviations: 0,
    backgroundStalls: 0
  };

  private constructor() {
    this.subscribeToEvents();
  }

  static getInstance(): JourneyHealthEngine {
    if (!this.instance) {
      this.instance = new JourneyHealthEngine();
    }
    return this.instance;
  }

  private subscribeToEvents() {
    NavigationEventBus.subscribe(NavigationEventType.GPSDegraded, (e) => {
      const reason = (e.payload as any)?.reason;
      if (reason === 'BACKGROUND_STALLED') {
        this.metrics.backgroundStalls += 1;
        this.metrics.score = Math.max(0, this.metrics.score - 15);
      } else {
        this.metrics.gpsDrops += 1;
        this.metrics.score = Math.max(0, this.metrics.score - 5);
      }
    });

    NavigationEventBus.subscribe(NavigationEventType.OffRouteDetected, () => {
      this.metrics.routeDeviations += 1;
      this.metrics.score = Math.max(0, this.metrics.score - 10);
    });
  }

  getHealthScore(): number {
    return this.metrics.score;
  }

  getMetrics(): JourneyHealthMetrics {
    return { ...this.metrics };
  }

  reset() {
    this.metrics = {
      score: 100,
      gpsDrops: 0,
      routeDeviations: 0,
      backgroundStalls: 0
    };
  }
}
