import { Platform } from 'react-native';
import { useSettingsStore } from '../../store/useSettingsStore';

/**
 * Voice Guidance Service (TTS) for critical Rydr journey transitions
 * (boarding, approaching transfer, alighting, off-route warnings).
 * Uses Web Speech API on web and falls back gracefully on native if `expo-speech` is installed.
 */
export class VoiceGuidanceService {
  private static instance: VoiceGuidanceService;
  private lastSpokenText = '';
  private lastSpokenAt = 0;

  private constructor() {}

  static getInstance(): VoiceGuidanceService {
    if (!this.instance) {
      this.instance = new VoiceGuidanceService();
    }
    return this.instance;
  }

  isSupported(): boolean {
    if (Platform.OS === 'web') {
      return typeof window !== 'undefined' && 'speechSynthesis' in window;
    }
    try {
      // Optional native expo-speech module check without hard bundling crash
      const speech = require('expo-speech');
      return Boolean(speech && typeof speech.speak === 'function');
    } catch {
      return false;
    }
  }

  speak(text: string, priority: boolean = false): void {
    const enabled = useSettingsStore.getState().voiceGuidanceEnabled;
    if (!enabled || !text.trim()) return;

    const now = Date.now();
    if (!priority && text === this.lastSpokenText && now - this.lastSpokenAt < 15000) {
      return;
    }

    this.lastSpokenText = text;
    this.lastSpokenAt = now;

    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try {
          if (priority) {
            window.speechSynthesis.cancel();
          }
          const utterance = new SpeechSynthesisUtterance(text);
          utterance.lang = 'en-NG';
          utterance.rate = 0.98;
          window.speechSynthesis.speak(utterance);
        } catch {
          // Ignore browser autoplay/speech restriction errors
        }
      }
      return;
    }

    try {
      const Speech = require('expo-speech');
      if (priority && Speech.stop) {
        Speech.stop();
      }
      Speech.speak(text, { language: 'en-NG', rate: 0.95 });
    } catch {
      // Native TTS module not installed in current Expo binary; keep visual guidance unaffected
    }
  }

  stop(): void {
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // ignore
        }
      }
      return;
    }
    try {
      const Speech = require('expo-speech');
      Speech.stop?.();
    } catch {
      // ignore
    }
  }
}
