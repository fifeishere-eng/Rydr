import { LocationData } from '../navigation/LocationTrackingProvider';

export type BackgroundLocationCallback = (location: LocationData) => void;

/**
 * Background location task registry.
 *
 * Rydr uses foreground device location tracking as the baseline across Web, Expo Go,
 * and standard mobile builds. Real OS background location updates require a native
 * Expo Dev Client / EAS build configured with `expo-task-manager` and explicit
 * Always-Allow location approval — this registry NEVER fabricates mock coordinates.
 */
export class BackgroundTaskRegistry {
  private static instance: BackgroundTaskRegistry;
  private isRegistered: boolean = false;
  private callback: BackgroundLocationCallback | null = null;

  private constructor() {}

  static getInstance(): BackgroundTaskRegistry {
    if (!this.instance) {
      this.instance = new BackgroundTaskRegistry();
    }
    return this.instance;
  }

  async registerLocationTask(callback: BackgroundLocationCallback): Promise<void> {
    if (this.isRegistered) return;
    this.isRegistered = true;
    this.callback = callback;
  }

  async unregisterLocationTask(): Promise<void> {
    this.isRegistered = false;
    this.callback = null;
  }

  isBackgroundTaskActive(): boolean {
    return false;
  }

  getCallback(): BackgroundLocationCallback | null {
    return this.callback;
  }
}
