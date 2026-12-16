import { ResolvedThemeMode } from '../../constants/theme';

export const OPENFREEMAP_LIBERTY_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';

// Always use OpenFreeMap Liberty basemap across both Light and Dark app themes so
// Lagos geography, roads, waterways, and landmarks stay visually consistent.
export const OPENFREEMAP_STYLES: Record<ResolvedThemeMode, string> = {
  light: OPENFREEMAP_LIBERTY_STYLE_URL,
  dark: OPENFREEMAP_LIBERTY_STYLE_URL,
};

export const LAGOS_DEFAULT_CENTER: [number, number] = [3.3792, 6.5244]; // [lng, lat]
export const LAGOS_DEFAULT_ZOOM = 11.4;

export const MAP_ATTRIBUTION_TEXT = 'OpenFreeMap · © OpenMapTiles · © OpenStreetMap contributors';

export const MAPLIBRE_CDN_CSS =
  'https://unpkg.com/maplibre-gl@5.1.1/dist/maplibre-gl.css';
export const MAPLIBRE_CDN_JS =
  'https://unpkg.com/maplibre-gl@5.1.1/dist/maplibre-gl.js';
export const MAPLIBRE_CDN_CSS_FALLBACK =
  'https://cdn.jsdelivr.net/npm/maplibre-gl@5.1.1/dist/maplibre-gl.css';
export const MAPLIBRE_CDN_JS_FALLBACK =
  'https://cdn.jsdelivr.net/npm/maplibre-gl@5.1.1/dist/maplibre-gl.js';
export const MAPLIBRE_WEB_WORKER_PATH = '/maplibre-gl-worker.mjs';

export interface ModeMapStyle {
  color: string;
  casingColorLight: string;
  casingColorDark: string;
  width: number;
  label: string;
  short: string;
  isWalk: boolean;
}

export const MODE_MAP_STYLES: Record<string, ModeMapStyle> = {
  brt: {
    color: '#1D4ED8',
    casingColorLight: '#FFFFFF',
    casingColorDark: '#FFFFFF',
    width: 6,
    label: 'BRT Bus',
    short: 'BRT',
    isWalk: false,
  },
  danfo: {
    color: '#D97706',
    casingColorLight: '#FFFFFF',
    casingColorDark: '#FFFFFF',
    width: 5.5,
    label: 'Danfo',
    short: 'Danfo',
    isWalk: false,
  },
  keke: {
    color: '#059669',
    casingColorLight: '#FFFFFF',
    casingColorDark: '#FFFFFF',
    width: 5,
    label: 'Keke Napep',
    short: 'Keke',
    isWalk: false,
  },
  bus: {
    color: '#0F766E',
    casingColorLight: '#FFFFFF',
    casingColorDark: '#FFFFFF',
    width: 5.5,
    label: 'Bus',
    short: 'Bus',
    isWalk: false,
  },
  ferry: {
    color: '#0284C7',
    casingColorLight: '#FFFFFF',
    casingColorDark: '#FFFFFF',
    width: 5,
    label: 'Ferry',
    short: 'Ferry',
    isWalk: false,
  },
  shuttle: {
    color: '#7C3AED',
    casingColorLight: '#FFFFFF',
    casingColorDark: '#FFFFFF',
    width: 5,
    label: 'Shuttle',
    short: 'Shuttle',
    isWalk: false,
  },
  walk: {
    color: '#4338CA',
    casingColorLight: '#FFFFFF',
    casingColorDark: '#FFFFFF',
    width: 4.5,
    label: 'Walk',
    short: 'Walk',
    isWalk: true,
  },
};

export function getModeMapStyle(mode: string): ModeMapStyle {
  return MODE_MAP_STYLES[(mode || 'bus').toLowerCase()] || MODE_MAP_STYLES.bus;
}

export function getOpenFreeMapStyleUrl(_mode?: ResolvedThemeMode): string {
  return OPENFREEMAP_LIBERTY_STYLE_URL;
}
