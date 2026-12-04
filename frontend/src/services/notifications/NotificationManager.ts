import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

export enum NotificationPriority {
  CRITICAL = 'CRITICAL',
  HIGH = 'HIGH',
  NORMAL = 'NORMAL',
  LOW = 'LOW',
  SILENT = 'SILENT',
}

export interface NotificationPayload {
  title: string;
  body: string;
  priority: NotificationPriority;
  data?: Record<string, any>;
}

export class NotificationManager {
  private static instance: NotificationManager;

  private constructor() {
    if (Platform.OS !== 'web') {
      try {
        Notifications.setNotificationHandler({
          handleNotification: async () => ({
            shouldShowAlert: true,
            shouldPlaySound: true,
            shouldSetBadge: false,
            shouldShowBanner: true,
            shouldShowList: true,
          }),
        });
      } catch {
        // Ignore handler error if native module unavailable
      }
    }
  }

  static getInstance(): NotificationManager {
    if (!this.instance) {
      this.instance = new NotificationManager();
    }
    return this.instance;
  }

  async sendLocalNotification(payload: NotificationPayload): Promise<void> {
    if (payload.priority === NotificationPriority.SILENT) {
      return;
    }

    if (Platform.OS === 'web') {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        try {
          new Notification(payload.title, { body: payload.body });
        } catch {
          // Ignore web notification constructor errors in restricted contexts
        }
      }
      return;
    }

    try {
      await Notifications.scheduleNotificationAsync({
        content: {
          title: payload.title,
          body: payload.body,
          data: payload.data,
          sound: payload.priority === NotificationPriority.CRITICAL ? 'default' : undefined,
        },
        trigger: null,
      });
    } catch (err) {
      console.warn('[NotificationManager] Failed to schedule local notification:', err);
    }
  }
}
