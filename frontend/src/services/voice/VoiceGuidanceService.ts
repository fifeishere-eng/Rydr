import { Platform } from 'react-native';
import {
  DEFAULT_VOICE_RATE,
  DEFAULT_VOICE_VOLUME,
  useSettingsStore,
} from '../../store/useSettingsStore';

export interface VoiceOption {
  id: string;
  name: string;
  language: string;
  quality?: string;
  isLocal?: boolean;
}

export interface SpeechCapabilities {
  engine: 'web_speech_synthesis' | 'expo_speech_native' | 'unavailable';
  supported: boolean;
  supportsVoiceSelection: boolean;
  supportsRate: boolean;
  supportsVolume: boolean;
  volumeNote: string | null;
}

export interface SpeakOptions {
  priority?: boolean;
  force?: boolean;
  bypassEnabledCheck?: boolean;
  rateOverride?: number;
  volumeOverride?: number;
  voiceIdOverride?: string | null;
}

// Novelty / robotic / harsh voices on macOS, iOS, Windows, and Linux that sound alarming in navigation
const EXCLUDED_VOICE_PATTERNS = [
  /\balbert\b/i,
  /\bbad news\b/i,
  /\bbahh\b/i,
  /\bbells\b/i,
  /\bboing\b/i,
  /\bbubbles\b/i,
  /\bcellos\b/i,
  /\beddy\b/i,
  /\bespeak\b/i,
  /\bflo\b/i,
  /\bfred\b/i,
  /\bgood news\b/i,
  /\bgrandma\b/i,
  /\bgrandpa\b/i,
  /\bjester\b/i,
  /\bjunior\b/i,
  /\bkathy\b/i,
  /\borgan\b/i,
  /\bralph\b/i,
  /\breed\b/i,
  /\brocko\b/i,
  /\bsandy\b/i,
  /\bshelley\b/i,
  /\bsuperstar\b/i,
  /\btrinoids\b/i,
  /\bwhisper\b/i,
  /\bwobble\b/i,
  /\bzarvox\b/i,
];

const PREFERRED_NATURAL_VOICE_NAMES = [
  /google uk english female/i,
  /google us english/i,
  /google uk english male/i,
  /\bsamantha\b/i,
  /\bserena\b/i,
  /\bdaniel\b/i,
  /\bmoira\b/i,
  /\bkaren\b/i,
  /\btessa\b/i,
  /\bmartha\b/i,
  /\barthur\b/i,
  /\bava\b/i,
  /\ballison\b/i,
  /\bsonia\b/i,
  /\blibby\b/i,
  /\bjenny\b/i,
  /\baria\b/i,
  /\bnatural\b/i,
  /\bneural\b/i,
  /\benhanced\b/i,
  /\bpremium\b/i,
  /\bsiri\b/i,
];

export function isNoveltyOrHarshVoice(name: string): boolean {
  return EXCLUDED_VOICE_PATTERNS.some((rx) => rx.test(name || ''));
}

export function scoreVoiceForNavigation(voice: VoiceOption): number {
  const lang = (voice.language || '').toLowerCase().replace('_', '-');
  const name = voice.name || '';
  if (!lang.startsWith('en')) return -1000;
  if (isNoveltyOrHarshVoice(name)) return -500;

  let score = 100;

  // Prefer natural, neural, or enhanced English voices
  for (let i = 0; i < PREFERRED_NATURAL_VOICE_NAMES.length; i++) {
    if (PREFERRED_NATURAL_VOICE_NAMES[i].test(name)) {
      score += 80 - Math.min(30, i * 2);
      break;
    }
  }

  if (/enhanced|premium|neural|natural/i.test(voice.quality || '')) {
    score += 45;
  }

  // Regional clarity preference for Nigerian English commuters (clear en-NG / en-GB / en-US / en-ZA)
  if (lang === 'en-ng') score += 40;
  else if (lang === 'en-gb') score += 32;
  else if (lang === 'en-za' || lang === 'en-ie' || lang === 'en-au') score += 24;
  else if (lang === 'en-us') score += 22;

  if (voice.isLocal) {
    score += 8;
  }

  return score;
}

/**
 * Filters available device voices to calm, clear English options sorted by naturalness,
 * and picks either the user's chosen voice (if available on this device) or the best natural English voice.
 */
export function selectBestNavigationVoice(
  voices: VoiceOption[],
  preferredId: string | null = null
): { best: VoiceOption | null; rankedEnglishVoices: VoiceOption[] } {
  const english = voices
    .filter((v) => /^en([-_]|$)/i.test(v.language || '') && !isNoveltyOrHarshVoice(v.name))
    .map((v) => ({ voice: v, score: scoreVoiceForNavigation(v) }))
    .sort((a, b) => b.score - a.score || a.voice.name.localeCompare(b.voice.name));

  // Deduplicate by normalized name+language so pickers stay clean
  const seen = new Set<string>();
  const rankedEnglishVoices: VoiceOption[] = [];
  for (const item of english) {
    const key = `${item.voice.name.toLowerCase()}|${item.voice.language.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      rankedEnglishVoices.push(item.voice);
    }
  }

  if (preferredId) {
    const exact = voices.find((v) => v.id === preferredId || v.name === preferredId);
    if (exact) {
      return { best: exact, rankedEnglishVoices };
    }
  }

  return {
    best: rankedEnglishVoices[0] ?? null,
    rankedEnglishVoices,
  };
}

/**
 * Formats navigation copy so speech engines read Lagos transit cues calmly and naturally.
 */
export function normalizeTextForSpeech(raw: string): string {
  return String(raw || '')
    .replace(/→/g, ' to ')
    .replace(/·/g, ', ')
    .replace(/~₦\s*(\d[\d,]*)/g, 'about $1 naira')
    .replace(/₦\s*(\d[\d,]*)/g, '$1 naira')
    .replace(/\bBRT\b/g, 'B R T')
    .replace(/\bCMS\b/g, 'C M S')
    .replace(/\bTBS\b/g, 'T B S')
    .replace(/\bVI\b/g, 'Victoria Island')
    .replace(/\best\.\s*/gi, 'estimated ')
    .replace(/\bmin\b/gi, 'minutes')
    .replace(/\s+/g, ' ')
    .trim();
}

function loadNativeExpoSpeech(): any | null {
  if (Platform.OS === 'web') return null;
  try {
    const mod = require('expo-speech');
    return mod && typeof mod.speak === 'function' ? mod : null;
  } catch {
    return null;
  }
}

/**
 * Calm, natural navigation voice guidance service.
 * - Web: uses browser `window.speechSynthesis` with scored English voice selection, rate, pitch=1.0, and utterance volume.
 * - iOS & Android: uses `expo-speech` (`AVSpeechSynthesizer` / Android `TextToSpeech`) with real device voice enumeration, rate, pitch=1.0, and utterance volume.
 * - Never speaks raw GPS ticks or overlaps superseded announcements.
 */
export class VoiceGuidanceService {
  private static instance: VoiceGuidanceService;
  private lastSpokenText = '';
  private lastSpokenAt = 0;
  private prioritySpeechActive = false;
  private lastPrioritySpokenAt = 0;
  private cachedWebVoices: SpeechSynthesisVoice[] = [];
  private webVoicesListenerBound = false;

  private constructor() {
    this.bindWebVoicesListener();
  }

  static getInstance(): VoiceGuidanceService {
    if (!this.instance) {
      this.instance = new VoiceGuidanceService();
    }
    return this.instance;
  }

  private bindWebVoicesListener() {
    if (Platform.OS !== 'web' || this.webVoicesListenerBound) return;
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;

    this.webVoicesListenerBound = true;
    const refresh = () => {
      try {
        const list = window.speechSynthesis.getVoices();
        if (Array.isArray(list) && list.length > 0) {
          this.cachedWebVoices = list;
        }
      } catch {
        // ignore
      }
    };
    refresh();
    try {
      window.speechSynthesis.addEventListener?.('voiceschanged', refresh);
    } catch {
      // Safari/older fallback
      window.speechSynthesis.onvoiceschanged = refresh;
    }
  }

  getCapabilities(): SpeechCapabilities {
    if (Platform.OS === 'web') {
      const supported =
        typeof window !== 'undefined' &&
        'speechSynthesis' in window &&
        typeof SpeechSynthesisUtterance !== 'undefined';
      return {
        engine: supported ? 'web_speech_synthesis' : 'unavailable',
        supported,
        supportsVoiceSelection: supported,
        supportsRate: supported,
        supportsVolume: supported,
        volumeNote: supported
          ? 'Adjusts speech cue level within your browser and device volume.'
          : null,
      };
    }

    const nativeSpeech = loadNativeExpoSpeech();
    if (nativeSpeech) {
      return {
        engine: 'expo_speech_native',
        supported: true,
        supportsVoiceSelection: typeof nativeSpeech.getAvailableVoicesAsync === 'function',
        supportsRate: true,
        supportsVolume: true,
        volumeNote: 'Adjusts announcement level within your device media volume.',
      };
    }

    return {
      engine: 'unavailable',
      supported: false,
      supportsVoiceSelection: false,
      supportsRate: false,
      supportsVolume: false,
      volumeNote: null,
    };
  }

  isSupported(): boolean {
    return this.getCapabilities().supported;
  }

  async getAvailableEnglishVoices(): Promise<VoiceOption[]> {
    if (Platform.OS === 'web') {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
      this.bindWebVoicesListener();
      let raw = window.speechSynthesis.getVoices();
      if ((!raw || raw.length === 0) && this.cachedWebVoices.length > 0) {
        raw = this.cachedWebVoices;
      }
      if (!raw || raw.length === 0) {
        // Brief async yield for Chrome's lazy voice list hydration
        await new Promise((resolve) => setTimeout(resolve, 180));
        raw = window.speechSynthesis.getVoices();
      }
      if (raw && raw.length > 0) {
        this.cachedWebVoices = raw;
      }
      const mapped: VoiceOption[] = (raw || []).map((v) => ({
        id: v.voiceURI || v.name,
        name: v.name,
        language: v.lang || 'en',
        isLocal: v.localService,
      }));
      return selectBestNavigationVoice(mapped).rankedEnglishVoices;
    }

    const nativeSpeech = loadNativeExpoSpeech();
    if (!nativeSpeech || typeof nativeSpeech.getAvailableVoicesAsync !== 'function') {
      return [];
    }
    try {
      const raw = await nativeSpeech.getAvailableVoicesAsync();
      const mapped: VoiceOption[] = (raw || []).map((v: any) => ({
        id: String(v.identifier || v.name),
        name: String(v.name || v.identifier),
        language: String(v.language || 'en'),
        quality: v.quality ? String(v.quality) : undefined,
      }));
      return selectBestNavigationVoice(mapped).rankedEnglishVoices;
    } catch {
      return [];
    }
  }

  speak(text: string, optionsOrPriority: boolean | SpeakOptions = false): void {
    const opts: SpeakOptions =
      typeof optionsOrPriority === 'boolean'
        ? { priority: optionsOrPriority }
        : optionsOrPriority || {};

    const settings = useSettingsStore.getState();
    if (!opts.bypassEnabledCheck && !settings.voiceGuidanceEnabled) return;

    const cleaned = normalizeTextForSpeech(text);
    if (!cleaned) return;

    const now = Date.now();
    if (!opts.force && cleaned === this.lastSpokenText && now - this.lastSpokenAt < 15000) {
      return;
    }

    // Never allow a routine non-priority cue to cancel an active high-priority alert
    if (!opts.priority && !opts.force) {
      const webSpeaking =
        Platform.OS === 'web' &&
        typeof window !== 'undefined' &&
        'speechSynthesis' in window &&
        window.speechSynthesis.speaking;
      if ((this.prioritySpeechActive && webSpeaking) || now - this.lastPrioritySpokenAt < 3500) {
        return;
      }
    }

    this.lastSpokenText = cleaned;
    this.lastSpokenAt = now;
    if (opts.priority) {
      this.prioritySpeechActive = true;
      this.lastPrioritySpokenAt = now;
    } else {
      this.prioritySpeechActive = false;
    }

    const rate = opts.rateOverride ?? settings.voiceRate ?? DEFAULT_VOICE_RATE;
    const volume = opts.volumeOverride ?? settings.voiceVolume ?? DEFAULT_VOICE_VOLUME;
    const preferredVoiceId =
      opts.voiceIdOverride !== undefined ? opts.voiceIdOverride : settings.voiceIdentifier;

    if (Platform.OS === 'web') {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
      try {
        // Always cancel superseded speech on priority cues or active overlap so announcements never pile up
        if (opts.priority || window.speechSynthesis.speaking || window.speechSynthesis.pending) {
          window.speechSynthesis.cancel();
        }
        const rawVoices =
          window.speechSynthesis.getVoices().length > 0
            ? window.speechSynthesis.getVoices()
            : this.cachedWebVoices;

        const mapped: VoiceOption[] = rawVoices.map((v) => ({
          id: v.voiceURI || v.name,
          name: v.name,
          language: v.lang || 'en',
          isLocal: v.localService,
        }));
        const { best } = selectBestNavigationVoice(mapped, preferredVoiceId);
        const chosenWebVoice = best
          ? rawVoices.find((v) => (v.voiceURI || v.name) === best.id || v.name === best.name)
          : undefined;

        const utterance = new SpeechSynthesisUtterance(cleaned);
        if (chosenWebVoice) {
          utterance.voice = chosenWebVoice;
          utterance.lang = chosenWebVoice.lang;
        } else {
          // Neutral English fallback avoids jarring default voices when en-NG isn't installed
          utterance.lang = 'en-GB';
        }
        utterance.rate = Math.max(0.75, Math.min(1.15, rate));
        utterance.pitch = 1.0; // Calm natural pitch
        utterance.volume = Math.max(0.3, Math.min(1.0, volume));
        utterance.onend = () => {
          this.prioritySpeechActive = false;
        };
        utterance.onerror = () => {
          this.prioritySpeechActive = false;
        };

        window.speechSynthesis.speak(utterance);
      } catch {
        // Ignore browser autoplay restrictions cleanly
      }
      return;
    }

    const nativeSpeech = loadNativeExpoSpeech();
    if (!nativeSpeech) return;

    try {
      if (opts.priority && typeof nativeSpeech.stop === 'function') {
        nativeSpeech.stop();
      }
      const speakConfig: Record<string, any> = {
        language: 'en-GB',
        rate: Math.max(0.75, Math.min(1.15, rate)),
        pitch: 1.0,
        volume: Math.max(0.3, Math.min(1.0, volume)),
      };
      if (preferredVoiceId) {
        speakConfig.voice = preferredVoiceId;
      }
      nativeSpeech.speak(cleaned, speakConfig);
    } catch {
      // Keep visual navigation unaffected if native TTS fails
    }
  }

  previewSample(sampleText?: string): void {
    const text =
      sampleText ||
      "You're approaching Obalende. Get ready to alight, then walk to the next boarding point.";
    this.speak(text, {
      priority: true,
      force: true,
      bypassEnabledCheck: true,
    });
  }

  stop(): void {
    this.lastSpokenText = '';
    this.lastSpokenAt = 0;
    this.prioritySpeechActive = false;
    this.lastPrioritySpokenAt = 0;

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
    const nativeSpeech = loadNativeExpoSpeech();
    try {
      nativeSpeech?.stop?.();
    } catch {
      // ignore
    }
  }
}
