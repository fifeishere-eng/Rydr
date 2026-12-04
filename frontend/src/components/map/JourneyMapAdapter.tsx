import React, { forwardRef, useImperativeHandle, useMemo, useState } from 'react';
import { View, StyleSheet, Text, LayoutChangeEvent } from 'react-native';
import { JourneyObject, JourneyLeg } from '../../types/routing';
import { useAppTheme } from '../ThemeProvider';
import { MODE_COLORS } from '../../constants/theme';
import { LocationData } from '../../services/navigation/LocationTrackingProvider';

export interface JourneyMapAdapterRef {
  renderJourneys: (journeys: JourneyObject[]) => void;
  highlightJourney: (journeyId: string) => void;
  fitJourneyBounds: (journeyId: string) => void;
  clear: () => void;
}

interface JourneyMapAdapterProps {
  journeys?: JourneyObject[];
  selectedJourneyId?: string | null;
  currentLocation?: LocationData | null;
  activeLegIndex?: number;
  compact?: boolean;
}

interface ProjectedPoint {
  x: number;
  y: number;
  lat: number;
  lng: number;
}

/**
 * Cross-platform spatial route renderer (Android, iOS & Web).
 * Projects real lat/lng coordinates of journey legs and live GPS onto a theme-aware
 * transit map canvas with distinguishable walking vs. transit segments and stop markers.
 */
export const JourneyMapAdapter = forwardRef<JourneyMapAdapterRef, JourneyMapAdapterProps>(
  ({ journeys: propJourneys, selectedJourneyId: propSelectedId, currentLocation, activeLegIndex, compact = false }, ref) => {
    const { theme } = useAppTheme();
    const [impJourneys, setImpJourneys] = useState<JourneyObject[]>([]);
    const [impSelectedId, setImpSelectedId] = useState<string | null>(null);
    const [canvasSize, setCanvasSize] = useState({ width: 340, height: 180 });

    const journeys = propJourneys && propJourneys.length > 0 ? propJourneys : impJourneys;
    const activeJourneyId = propSelectedId ?? impSelectedId ?? journeys[0]?.id ?? null;

    useImperativeHandle(ref, () => ({
      renderJourneys: (newJourneys: JourneyObject[]) => {
        setImpJourneys(newJourneys);
      },
      highlightJourney: (journeyId: string) => {
        setImpSelectedId(journeyId);
      },
      fitJourneyBounds: (journeyId: string) => {
        setImpSelectedId(journeyId);
      },
      clear: () => {
        setImpJourneys([]);
        setImpSelectedId(null);
      },
    }));

    const selectedJourney = useMemo(
      () => journeys.find((j) => j.id === activeJourneyId) || journeys[0] || null,
      [journeys, activeJourneyId]
    );

    const handleLayout = (e: LayoutChangeEvent) => {
      const { width, height } = e.nativeEvent.layout;
      if (width > 0 && height > 0) {
        setCanvasSize({ width, height });
      }
    };

    const projection = useMemo(() => {
      const allCoords: Array<{ lat: number; lng: number }> = [];
      const legsToCollect = selectedJourney ? selectedJourney.legs : [];

      for (const leg of legsToCollect) {
        if (leg.coordinates && leg.coordinates.length >= 2) {
          for (const [lat, lng] of leg.coordinates) {
            if (lat !== 0 || lng !== 0) allCoords.push({ lat, lng });
          }
        } else {
          if (leg.start_lat || leg.start_lng) allCoords.push({ lat: leg.start_lat, lng: leg.start_lng });
          if (leg.end_lat || leg.end_lng) allCoords.push({ lat: leg.end_lat, lng: leg.end_lng });
        }
      }

      if (currentLocation) {
        allCoords.push({ lat: currentLocation.latitude, lng: currentLocation.longitude });
      }

      if (allCoords.length === 0) {
        return null;
      }

      let minLat = Math.min(...allCoords.map((c) => c.lat));
      let maxLat = Math.max(...allCoords.map((c) => c.lat));
      let minLng = Math.min(...allCoords.map((c) => c.lng));
      let maxLng = Math.max(...allCoords.map((c) => c.lng));

      // Guard against identical coordinates
      const latSpan = Math.max(0.012, maxLat - minLat);
      const lngSpan = Math.max(0.012, maxLng - minLng);

      const padX = 36;
      const padY = compact ? 28 : 40;
      const drawW = Math.max(40, canvasSize.width - padX * 2);
      const drawH = Math.max(40, canvasSize.height - padY * 2);

      const project = (lat: number, lng: number): ProjectedPoint => {
        const nx = (lng - minLng) / lngSpan;
        const ny = 1 - (lat - minLat) / latSpan; // North up
        return {
          x: padX + nx * drawW,
          y: padY + ny * drawH,
          lat,
          lng,
        };
      };

      const segments: Array<{
        key: string;
        from: ProjectedPoint;
        to: ProjectedPoint;
        color: string;
        isWalk: boolean;
        isActiveLeg: boolean;
      }> = [];

      const markers: Array<{
        key: string;
        point: ProjectedPoint;
        label: string;
        kind: 'origin' | 'transfer' | 'destination';
      }> = [];

      legsToCollect.forEach((leg: JourneyLeg, idx: number) => {
        const modeInfo = MODE_COLORS[leg.mode.toLowerCase()] || MODE_COLORS.bus;
        const pts: Array<[number, number]> =
          leg.coordinates && leg.coordinates.length >= 2
            ? (leg.coordinates as Array<[number, number]>)
            : [
                [leg.start_lat, leg.start_lng],
                [leg.end_lat, leg.end_lng],
              ];

        const projectedPts = pts.map(([lat, lng]) => project(lat, lng));
        for (let i = 0; i < projectedPts.length - 1; i++) {
          segments.push({
            key: `seg-${idx}-${i}`,
            from: projectedPts[i],
            to: projectedPts[i + 1],
            color: modeInfo.bg,
            isWalk: leg.mode.toLowerCase() === 'walk',
            isActiveLeg: activeLegIndex === undefined || activeLegIndex === idx,
          });
        }

        if (idx === 0) {
          markers.push({
            key: `m-origin`,
            point: projectedPts[0],
            label: leg.start_name,
            kind: 'origin',
          });
        } else {
          markers.push({
            key: `m-xfer-${idx}`,
            point: projectedPts[0],
            label: leg.start_name,
            kind: 'transfer',
          });
        }
        if (idx === legsToCollect.length - 1) {
          markers.push({
            key: `m-dest`,
            point: projectedPts[projectedPts.length - 1],
            label: leg.end_name,
            kind: 'destination',
          });
        }
      });

      const userPoint = currentLocation
        ? project(currentLocation.latitude, currentLocation.longitude)
        : null;

      return { segments, markers, userPoint };
    }, [selectedJourney, currentLocation, canvasSize, compact, activeLegIndex]);

    const modesUsed = useMemo(() => {
      if (!selectedJourney) return [];
      const set = new Set(selectedJourney.legs.map((l) => l.mode.toLowerCase()));
      return Array.from(set);
    }, [selectedJourney]);

    return (
      <View
        onLayout={handleLayout}
        style={[styles.container, { backgroundColor: theme.colors.mapBg, borderColor: theme.colors.border }]}
        accessible
        accessibilityRole="image"
        accessibilityLabel={
          selectedJourney
            ? `Route map from ${selectedJourney.origin_name || 'origin'} to ${selectedJourney.destination_name || 'destination'}`
            : 'Lagos transit map preview'
        }
      >
        {/* Subtle map grid lines */}
        <View style={[styles.gridLineH, { top: '28%', backgroundColor: theme.colors.mapRoad }]} />
        <View style={[styles.gridLineH, { top: '62%', backgroundColor: theme.colors.mapRoad }]} />
        <View style={[styles.gridLineV, { left: '30%', backgroundColor: theme.colors.mapRoad }]} />
        <View style={[styles.gridLineV, { left: '68%', backgroundColor: theme.colors.mapRoad }]} />
        {/* Stylized Lagos Lagoon water contour */}
        <View style={[styles.lagoonStrip, { backgroundColor: theme.colors.mapWater }]} />

        {projection ? (
          <>
            {/* Route geometry polylines */}
            {projection.segments.map((seg) => {
              const dx = seg.to.x - seg.from.x;
              const dy = seg.to.y - seg.from.y;
              const length = Math.max(2, Math.sqrt(dx * dx + dy * dy));
              const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
              const midX = (seg.from.x + seg.to.x) / 2;
              const midY = (seg.from.y + seg.to.y) / 2;

              return (
                <View
                  key={seg.key}
                  style={{
                    position: 'absolute',
                    left: midX - length / 2,
                    top: midY - (seg.isWalk ? 1.5 : 3),
                    width: length,
                    height: seg.isWalk ? 3 : 6,
                    borderRadius: 3,
                    backgroundColor: seg.isWalk ? 'transparent' : seg.color,
                    borderStyle: seg.isWalk ? 'dashed' : 'solid',
                    borderWidth: seg.isWalk ? 1.5 : 0,
                    borderColor: seg.color,
                    opacity: seg.isActiveLeg ? 0.95 : 0.35,
                    transform: [{ rotate: `${angleDeg}deg` }],
                  }}
                />
              );
            })}

            {/* Origin, Transfer & Destination markers */}
            {projection.markers.map((m) => {
              const bg =
                m.kind === 'origin'
                  ? theme.colors.primary
                  : m.kind === 'destination'
                    ? theme.colors.error
                    : theme.colors.surface;
              const border =
                m.kind === 'transfer' ? theme.colors.secondary : '#FFFFFF';
              return (
                <View
                  key={m.key}
                  style={{
                    position: 'absolute',
                    left: m.point.x - 8,
                    top: m.point.y - 8,
                    alignItems: 'center',
                  }}
                >
                  <View
                    style={[
                      styles.markerDot,
                      {
                        backgroundColor: bg,
                        borderColor: border,
                      },
                    ]}
                  />
                  {!compact && (m.kind === 'origin' || m.kind === 'destination') && (
                    <View
                      style={[
                        styles.markerLabelBox,
                        { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                      ]}
                    >
                      <Text
                        numberOfLines={1}
                        style={[styles.markerLabelText, { color: theme.colors.text }]}
                      >
                        {m.label}
                      </Text>
                    </View>
                  )}
                </View>
              );
            })}

            {/* Live user GPS location dot (ONLY rendered when real location exists) */}
            {projection.userPoint && (
              <View
                style={[
                  styles.userHalo,
                  {
                    left: projection.userPoint.x - 12,
                    top: projection.userPoint.y - 12,
                    backgroundColor: theme.colors.infoSoft,
                  },
                ]}
              >
                <View style={[styles.userDot, { backgroundColor: theme.colors.info }]} />
              </View>
            )}
          </>
        ) : (
          <View style={styles.emptyOverlay}>
            <Text style={[styles.emptyTitle, { color: theme.colors.text }]}>Lagos Route Map</Text>
            <Text style={[styles.emptySubtitle, { color: theme.colors.textSecondary }]}>
              Select a route to preview stop geometry
            </Text>
          </View>
        )}

        {/* Compact mode legend overlay */}
        {modesUsed.length > 0 && (
          <View
            style={[
              styles.legendRow,
              { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
            ]}
          >
            {modesUsed.map((m) => {
              const info = MODE_COLORS[m] || MODE_COLORS.bus;
              return (
                <View key={m} style={styles.legendChip}>
                  <View style={[styles.legendSwatch, { backgroundColor: info.bg }]} />
                  <Text style={[styles.legendText, { color: theme.colors.textSecondary }]}>
                    {info.short}
                  </Text>
                </View>
              );
            })}
          </View>
        )}
      </View>
    );
  }
);

const styles = StyleSheet.create({
  container: {
    flex: 1,
    overflow: 'hidden',
    position: 'relative',
    borderBottomWidth: 1,
  },
  gridLineH: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 1,
    opacity: 0.45,
  },
  gridLineV: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 1,
    opacity: 0.45,
  },
  lagoonStrip: {
    position: 'absolute',
    right: -30,
    bottom: -24,
    width: '55%',
    height: 60,
    borderTopLeftRadius: 80,
    opacity: 0.55,
  },
  markerDot: {
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 3,
  },
  markerLabelBox: {
    marginTop: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
    maxWidth: 120,
  },
  markerLabelText: {
    fontSize: 10,
    fontWeight: '700',
  },
  userHalo: {
    position: 'absolute',
    width: 24,
    height: 24,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  userDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  emptyOverlay: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  emptyTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  emptySubtitle: {
    fontSize: 12,
    marginTop: 2,
  },
  legendRow: {
    position: 'absolute',
    left: 12,
    bottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    gap: 10,
  },
  legendChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  legendSwatch: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  legendText: {
    fontSize: 11,
    fontWeight: '600',
  },
});
