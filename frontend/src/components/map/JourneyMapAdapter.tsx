import React, { forwardRef } from 'react';
import { JourneyMap } from './JourneyMap';
import { JourneyMapAdapterRef, JourneyMapProps } from './mapTypes';

export type {
  JourneyMapAdapterRef,
  JourneyMapProps,
  GeometrySource,
  MapGeometrySummary,
  MapMarkerItem,
  MapPadding,
  MapScenePayload,
  WalkingPathOverlay,
} from './mapTypes';

/**
 * Cross-platform interactive Lagos transit map adapter:
 * - Web: Direct MapLibre GL JS + OpenFreeMap vector basemap (`JourneyMap.web.tsx`)
 * - Android & iOS (Expo Go + EAS builds): MapLibre GL JS inside `react-native-webview`
 *   (`JourneyMap.native.tsx`)
 */
export const JourneyMapAdapter = forwardRef<JourneyMapAdapterRef, JourneyMapProps>(
  (props, ref) => <JourneyMap ref={ref} {...props} />
);
