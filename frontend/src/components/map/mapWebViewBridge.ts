import { ResolvedThemeMode } from '../../constants/theme';
import { MapPadding, MapScenePayload } from './mapTypes';

export type HostToMapMessage =
  | { type: 'SET_SCENE'; scene: MapScenePayload; fitBounds?: boolean; padding?: MapPadding }
  | { type: 'SET_THEME'; themeMode: ResolvedThemeMode; styleUrl: string }
  | { type: 'FIT_BOUNDS'; bounds: [[number, number], [number, number]] | null; padding?: MapPadding }
  | { type: 'RECENTER_USER'; lngLat: [number, number] | null }
  | { type: 'ZOOM_IN' }
  | { type: 'ZOOM_OUT' }
  | { type: 'RESIZE' };

export type MapToHostMessage =
  | { type: 'BRIDGE_READY' }
  | { type: 'MAP_LOADED' }
  | { type: 'SELECT_JOURNEY'; journeyId: string }
  | { type: 'SELECT_MARKER'; markerId: string; label: string }
  | { type: 'USER_MAP_INTERACT' }
  | { type: 'MAP_ERROR'; message: string };

export function serializeHostMessage(message: HostToMapMessage): string {
  return JSON.stringify(message);
}

export function parseMapMessage(raw: string): MapToHostMessage | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
      return null;
    }
    switch (parsed.type) {
      case 'BRIDGE_READY':
      case 'MAP_LOADED':
      case 'USER_MAP_INTERACT':
        return { type: parsed.type };
      case 'SELECT_JOURNEY':
        return typeof parsed.journeyId === 'string'
          ? { type: 'SELECT_JOURNEY', journeyId: parsed.journeyId }
          : null;
      case 'SELECT_MARKER':
        return typeof parsed.markerId === 'string' && typeof parsed.label === 'string'
          ? { type: 'SELECT_MARKER', markerId: parsed.markerId, label: parsed.label }
          : null;
      case 'MAP_ERROR':
        return typeof parsed.message === 'string'
          ? { type: 'MAP_ERROR', message: parsed.message }
          : { type: 'MAP_ERROR', message: 'Unknown map rendering error' };
      default:
        return null;
    }
  } catch {
    return null;
  }
}
