import { JourneySessionState } from '../../types/lifecycle';
import { SafeStorage } from '../../utils/storage';

const SESSION_KEY = '@rydr_active_journey_session';
const LEGACY_SESSION_KEY = '@busride_active_journey_session';

/**
 * Durable journey session persistence backed by SafeStorage
 * (expo-secure-store on native iOS/Android, localStorage on web, with safe fallback).
 */
export class SessionPersistenceEngine {
  static async saveSession(session: JourneySessionState): Promise<void> {
    try {
      const jsonValue = JSON.stringify(session);
      await SafeStorage.setItemAsync(SESSION_KEY, jsonValue);
    } catch (e) {
      console.error('[SessionPersistence] Failed to save session', e);
    }
  }

  static async loadActiveSession(): Promise<JourneySessionState | null> {
    try {
      let jsonValue = await SafeStorage.getItemAsync(SESSION_KEY);
      if (!jsonValue) {
        // One-time read fallback for legacy pre-rebrand persisted session
        jsonValue = await SafeStorage.getItemAsync(LEGACY_SESSION_KEY);
      }
      if (jsonValue != null) {
        const session: JourneySessionState = JSON.parse(jsonValue);
        if (
          session.lifecycleState === 'CONFIRMED' ||
          session.lifecycleState === 'NAVIGATING' ||
          session.lifecycleState === 'PAUSED'
        ) {
          return session;
        }
      }
      return null;
    } catch (e) {
      console.error('[SessionPersistence] Failed to load session', e);
      return null;
    }
  }

  static async clearSession(): Promise<void> {
    try {
      await SafeStorage.deleteItemAsync(SESSION_KEY);
      await SafeStorage.deleteItemAsync(LEGACY_SESSION_KEY);
    } catch (e) {
      console.error('[SessionPersistence] Failed to clear session', e);
    }
  }
}
