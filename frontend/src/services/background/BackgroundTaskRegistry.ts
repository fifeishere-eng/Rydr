import { LocationData } from '../navigation/LocationTrackingProvider';

export type BackgroundLocationCallback = (location: LocationData) => void;

export class BackgroundTaskRegistry {
  private static instance: BackgroundTaskRegistry;
  private isRegistered: boolean = false;
  private callback: BackgroundLocationCallback | null = null;
  private mockIntervalId: any = null;

  private constructor() {}

  static getInstance(): BackgroundTaskRegistry {
    if (!this.instance) {
      this.instance = new BackgroundTaskRegistry();
    }
    return this.instance;
  }

  async registerLocationTask(callback: BackgroundLocationCallback): Promise<void> {
    if (this.isRegistered) return;
    
    // In Expo, this is Location.startLocationUpdatesAsync(TASK_NAME, options);
    // and TaskManager.defineTask(TASK_NAME, ({ data, error }) => callback(data.locations[0]))
    
    this.isRegistered = true;
    this.callback = callback;
    console.log('[BackgroundTaskRegistry] Registered headless background task');
  }

  async unregisterLocationTask(): Promise<void> {
    if (!this.isRegistered) return;
    
    // In Expo, this is Location.stopLocationUpdatesAsync(TASK_NAME);
    this.isRegistered = false;
    this.callback = null;
    this.stopMockBackgroundLocation();
    console.log('[BackgroundTaskRegistry] Unregistered headless background task');
  }

  // --- Mock Methods for MVP ---
  
  startMockBackgroundLocation(intervalMs: number = 10000) {
    if (!this.isRegistered || !this.callback) return;
    
    this.stopMockBackgroundLocation();
    
    console.log(`[BackgroundTaskRegistry] Simulating background location updates every ${intervalMs}ms`);
    this.mockIntervalId = setInterval(() => {
      if (this.callback) {
        this.callback({
          latitude: 6.450 + (Math.random() - 0.5) * 0.005,
          longitude: 3.400 + (Math.random() - 0.5) * 0.005,
          accuracy: 50, // lower accuracy in background
          speed: 4.0, 
          timestamp: Date.now()
        });
      }
    }, intervalMs);
  }

  stopMockBackgroundLocation() {
    if (this.mockIntervalId) {
      clearInterval(this.mockIntervalId);
      this.mockIntervalId = null;
    }
  }
}
