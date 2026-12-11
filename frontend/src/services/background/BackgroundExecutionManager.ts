import { TrackingProfile } from './TrackingProfile';
import { AppLifecycleObserver, AppStateStatus } from './AppLifecycleObserver';

/**
 * Tracks foreground/background app-state transitions for active journey tracking.
 * Foreground GPS tracking is the active baseline; no mock background GPS coordinates
 * are ever synthesized when the app moves to the background.
 */
export class BackgroundExecutionManager {
  private static instance: BackgroundExecutionManager;
  private currentProfile: TrackingProfile = TrackingProfile.STATIONARY;
  private isExecuting: boolean = false;
  private lifecycleUnsub: (() => void) | null = null;

  private constructor() {
    this.lifecycleUnsub = AppLifecycleObserver.getInstance().subscribe(
      this.handleAppStateChange.bind(this)
    );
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
    const appState = AppLifecycleObserver.getInstance().getCurrentState();
    this.handleAppStateChange(appState);
  }

  stopExecution() {
    this.isExecuting = false;
    this.currentProfile = TrackingProfile.STATIONARY;
  }

  private handleAppStateChange(state: AppStateStatus) {
    if (!this.isExecuting) return;
    if (state === AppStateStatus.ACTIVE) {
      this.currentProfile = TrackingProfile.HIGH_ACCURACY_NAVIGATION;
    } else {
      this.currentProfile = TrackingProfile.LOW_POWER_NAVIGATION;
    }
  }

  getCurrentProfile(): TrackingProfile {
    return this.currentProfile;
  }
}
