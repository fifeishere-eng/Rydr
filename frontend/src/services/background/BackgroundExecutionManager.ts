import { TrackingProfile } from './TrackingProfile';
import { AppLifecycleObserver, AppStateStatus } from './AppLifecycleObserver';
import { BackgroundTaskRegistry } from './BackgroundTaskRegistry';

export class BackgroundExecutionManager {
  private static instance: BackgroundExecutionManager;
  private currentProfile: TrackingProfile = TrackingProfile.STATIONARY;
  private isExecuting: boolean = false;
  private lifecycleUnsub: (() => void) | null = null;

  private constructor() {
    this.lifecycleUnsub = AppLifecycleObserver.getInstance().subscribe(this.handleAppStateChange.bind(this));
  }

  static getInstance(): BackgroundExecutionManager {
    if (!this.instance) {
      this.instance = new BackgroundExecutionManager();
    }
    return this.instance;
  }

  startExecution() {
    if (this.isExecuting) return;
    this.isExecuting = true;
    console.log('[BackgroundExecutionManager] Started background execution monitoring');
    
    // Evaluate initial profile
    const appState = AppLifecycleObserver.getInstance().getCurrentState();
    this.handleAppStateChange(appState);
  }

  stopExecution() {
    this.isExecuting = false;
    this.setProfile(TrackingProfile.STATIONARY);
    console.log('[BackgroundExecutionManager] Stopped background execution monitoring');
  }

  private handleAppStateChange(state: AppStateStatus) {
    if (!this.isExecuting) return;

    console.log(`[BackgroundExecutionManager] App state changed to: ${state}`);
    
    if (state === AppStateStatus.ACTIVE) {
      this.setProfile(TrackingProfile.HIGH_ACCURACY_NAVIGATION);
    } else {
      this.setProfile(TrackingProfile.LOW_POWER_NAVIGATION);
    }
  }

  private setProfile(profile: TrackingProfile) {
    if (this.currentProfile === profile) return;
    
    console.log(`[BackgroundExecutionManager] Switching TrackingProfile to: ${profile}`);
    this.currentProfile = profile;
    
    const taskRegistry = BackgroundTaskRegistry.getInstance();
    
    // In a real app, this would dynamically change the Location config options.
    switch (profile) {
      case TrackingProfile.HIGH_ACCURACY_NAVIGATION:
        // E.g., timeInterval: 1000, distanceInterval: 1, accuracy: High
        taskRegistry.stopMockBackgroundLocation();
        break;
      case TrackingProfile.LOW_POWER_NAVIGATION:
        // E.g., timeInterval: 10000, distanceInterval: 50, accuracy: Balanced
        // Start headless task to feed background updates
        taskRegistry.startMockBackgroundLocation(10000);
        break;
      case TrackingProfile.PASSIVE_MONITORING:
        // E.g., distanceInterval: 500, accuracy: Low
        taskRegistry.startMockBackgroundLocation(60000);
        break;
      case TrackingProfile.STATIONARY:
      default:
        taskRegistry.stopMockBackgroundLocation();
        break;
    }
  }

  getCurrentProfile(): TrackingProfile {
    return this.currentProfile;
  }
}
