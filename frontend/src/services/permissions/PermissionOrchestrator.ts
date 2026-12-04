import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

export interface NavigationCapabilities {
  foreground_location: boolean;
  background_location: boolean;
  notifications: boolean;
  background_execution: boolean;
  battery_optimization_exempt: boolean;
}

export class PermissionOrchestrator {
  private static instance: PermissionOrchestrator;
  private currentCapabilities: NavigationCapabilities | null = null;

  private constructor() {}

  static getInstance(): PermissionOrchestrator {
    if (!this.instance) {
      this.instance = new PermissionOrchestrator();
    }
    return this.instance;
  }

  async checkCapabilities(): Promise<NavigationCapabilities> {
    if (Platform.OS === 'web') {
      const hasGeo = typeof navigator !== 'undefined' && 'geolocation' in navigator;
      const notifGranted =
        typeof Notification !== 'undefined' ? Notification.permission === 'granted' : false;
      this.currentCapabilities = {
        foreground_location: hasGeo,
        background_location: false,
        notifications: notifGranted,
        background_execution: false,
        battery_optimization_exempt: true,
      };
      return this.currentCapabilities;
    }

    try {
      const fg = await Location.getForegroundPermissionsAsync();
      let bgGranted = false;
      try {
        const bg = await Location.getBackgroundPermissionsAsync();
        bgGranted = bg.status === 'granted';
      } catch {
        bgGranted = false;
      }

      let notifGranted = false;
      try {
        const notif = await Notifications.getPermissionsAsync();
        notifGranted = notif.status === 'granted';
      } catch {
        notifGranted = false;
      }

      this.currentCapabilities = {
        foreground_location: fg.status === 'granted',
        background_location: bgGranted,
        notifications: notifGranted,
        background_execution: bgGranted,
        battery_optimization_exempt: true,
      };
      return this.currentCapabilities;
    } catch {
      this.currentCapabilities = {
        foreground_location: false,
        background_location: false,
        notifications: false,
        background_execution: false,
        battery_optimization_exempt: false,
      };
      return this.currentCapabilities;
    }
  }

  async requestRequiredCapabilities(): Promise<NavigationCapabilities> {
    if (Platform.OS === 'web') {
      let notifGranted = false;
      if (typeof Notification !== 'undefined' && Notification.requestPermission) {
        try {
          const perm = await Notification.requestPermission();
          notifGranted = perm === 'granted';
        } catch {
          notifGranted = false;
        }
      }
      this.currentCapabilities = {
        foreground_location: typeof navigator !== 'undefined' && 'geolocation' in navigator,
        background_location: false,
        notifications: notifGranted,
        background_execution: false,
        battery_optimization_exempt: true,
      };
      return this.currentCapabilities;
    }

    let fgGranted = false;
    let bgGranted = false;
    let notifGranted = false;

    try {
      const fg = await Location.requestForegroundPermissionsAsync();
      fgGranted = fg.status === 'granted';

      if (fgGranted) {
        try {
          const bg = await Location.requestBackgroundPermissionsAsync();
          bgGranted = bg.status === 'granted';
        } catch {
          bgGranted = false;
        }
      }
    } catch {
      fgGranted = false;
    }

    try {
      const notif = await Notifications.requestPermissionsAsync();
      notifGranted = notif.status === 'granted';
    } catch {
      notifGranted = false;
    }

    this.currentCapabilities = {
      foreground_location: fgGranted,
      background_location: bgGranted,
      notifications: notifGranted,
      background_execution: bgGranted,
      battery_optimization_exempt: true,
    };
    return this.currentCapabilities;
  }

  getCapabilities(): NavigationCapabilities | null {
    return this.currentCapabilities;
  }
}
