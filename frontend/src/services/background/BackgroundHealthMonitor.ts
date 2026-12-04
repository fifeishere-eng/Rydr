import { NavigationEventBus, NavigationEventType } from '../navigation/NavigationEventBus';
import { BackgroundExecutionManager } from './BackgroundExecutionManager';
import { TrackingProfile } from './TrackingProfile';

export class BackgroundHealthMonitor {
  private static instance: BackgroundHealthMonitor;
  private lastGpsUpdate: number = 0;
  private monitorInterval: any = null;
  private stalledThresholdMs: number = 60000; // 1 minute without GPS in background = stalled

  private constructor() {
    NavigationEventBus.subscribe(NavigationEventType.PositionUpdated, () => {
      this.lastGpsUpdate = Date.now();
    });
  }

  static getInstance(): BackgroundHealthMonitor {
    if (!this.instance) {
      this.instance = new BackgroundHealthMonitor();
    }
    return this.instance;
  }

  startMonitoring() {
    if (this.monitorInterval) return;
    this.lastGpsUpdate = Date.now();
    
    this.monitorInterval = setInterval(() => {
      this.checkHealth();
    }, 10000); // Check every 10 seconds
    
    console.log('[BackgroundHealthMonitor] Started');
  }

  stopMonitoring() {
    if (this.monitorInterval) {
      clearInterval(this.monitorInterval);
      this.monitorInterval = null;
    }
    console.log('[BackgroundHealthMonitor] Stopped');
  }

  private checkHealth() {
    const profile = BackgroundExecutionManager.getInstance().getCurrentProfile();
    
    // If we're stationary, we don't expect frequent updates anyway
    if (profile === TrackingProfile.STATIONARY || profile === TrackingProfile.PASSIVE_MONITORING) {
      return;
    }

    const timeSinceLastUpdate = Date.now() - this.lastGpsUpdate;
    if (timeSinceLastUpdate > this.stalledThresholdMs) {
      console.warn(`[BackgroundHealthMonitor] Background execution appears STALLED. No GPS for ${timeSinceLastUpdate}ms.`);
      NavigationEventBus.publish(
        NavigationEventType.GPSDegraded,
        { reason: 'BACKGROUND_STALLED', timeSinceLastUpdate }
      );
    }
  }
}
