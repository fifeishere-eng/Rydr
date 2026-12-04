import { AppState, AppStateStatus as RNAppStateStatus } from 'react-native';

export enum AppStateStatus {
  ACTIVE = 'active',
  BACKGROUND = 'background',
  INACTIVE = 'inactive',
}

export type AppStateListener = (state: AppStateStatus) => void;

export class AppLifecycleObserver {
  private static instance: AppLifecycleObserver;
  private currentState: AppStateStatus = AppStateStatus.ACTIVE;
  private listeners: AppStateListener[] = [];

  private constructor() {
    this.currentState = this.mapRNState(AppState.currentState);
    try {
      AppState.addEventListener('change', (nextAppState: RNAppStateStatus) => {
        this.handleStateChange(this.mapRNState(nextAppState));
      });
    } catch {
      // Safe fallback in environments without native AppState bridge
    }
  }

  private mapRNState(state: RNAppStateStatus): AppStateStatus {
    if (state === 'background') return AppStateStatus.BACKGROUND;
    if (state === 'inactive') return AppStateStatus.INACTIVE;
    return AppStateStatus.ACTIVE;
  }

  static getInstance(): AppLifecycleObserver {
    if (!this.instance) {
      this.instance = new AppLifecycleObserver();
    }
    return this.instance;
  }

  subscribe(listener: AppStateListener): () => void {
    this.listeners.push(listener);
    listener(this.currentState);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  private handleStateChange(newState: AppStateStatus) {
    if (this.currentState !== newState) {
      this.currentState = newState;
      this.listeners.forEach((l) => l(newState));
    }
  }

  simulateStateChange(newState: AppStateStatus) {
    this.handleStateChange(newState);
  }

  getCurrentState(): AppStateStatus {
    return this.currentState;
  }
}
