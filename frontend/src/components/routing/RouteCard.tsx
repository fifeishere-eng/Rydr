import React from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { RouteCardViewModel } from '../../viewmodels/RouteCardViewModel';
import { useAppTheme } from '../ThemeProvider';
import { MODE_COLORS } from '../../constants/theme';

interface RouteCardProps {
  viewModel: RouteCardViewModel;
  isSelected: boolean;
  onSelect: (id: string) => void;
}

export const RouteCard: React.FC<RouteCardProps> = ({ viewModel, isSelected, onSelect }) => {
  const { theme } = useAppTheme();

  const formatTime = (isoString: string) => {
    if (!isoString) return '';
    try {
      const date = new Date(isoString);
      return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return isoString;
    }
  };

  const confidencePercent = Math.round(viewModel.confidenceScore * 100);
  const confidenceColor =
    viewModel.confidenceScore >= 0.85
      ? theme.colors.success
      : viewModel.confidenceScore >= 0.7
        ? theme.colors.warning
        : theme.colors.error;

  const fareLabel =
    viewModel.fareType === 'verified'
      ? `₦${Math.round(viewModel.totalFare)}`
      : `~₦${Math.round(viewModel.totalFare)}`;

  const fareCaption =
    viewModel.fareType === 'verified'
      ? 'Verified fare'
      : viewModel.fareType === 'provider_estimate'
        ? 'Provider est.'
        : 'Est. fare';

  return (
    <Pressable
      onPress={() => onSelect(viewModel.id)}
      disabled={viewModel.isExpired}
      accessibilityRole="button"
      accessibilityState={{ selected: isSelected, disabled: viewModel.isExpired }}
      accessibilityLabel={`Route ${viewModel.summary}, ${viewModel.totalDurationMinutes} minutes, ${fareLabel} ${fareCaption}, ${viewModel.numberOfTransfers} transfers`}
      style={({ pressed }) => [
        styles.card,
        {
          backgroundColor: theme.colors.surface,
          borderColor: isSelected ? theme.colors.primary : theme.colors.border,
          borderWidth: isSelected ? 2 : 1,
          opacity: viewModel.isExpired ? 0.55 : pressed ? 0.94 : 1,
        },
        isSelected ? theme.shadows.md : theme.shadows.sm,
      ]}
    >
      {/* Top badges row */}
      <View style={styles.topRow}>
        <View style={styles.badgeWrap}>
          {viewModel.badges.map((badge, index) => (
            <View key={index} style={[styles.badge, { backgroundColor: badge.color }]}>
              <Text style={styles.badgeText}>{badge.label}</Text>
            </View>
          ))}
          <View style={[styles.confBadge, { backgroundColor: theme.colors.surfaceSubtle }]}>
            <View style={[styles.confDot, { backgroundColor: confidenceColor }]} />
            <Text style={[styles.confText, { color: theme.colors.textSecondary }]}>
              {confidencePercent}% confidence
            </Text>
          </View>
        </View>
      </View>

      {/* Shuttlers-inspired Hero Comparison Row: Modes on left, Duration + Fare on right */}
      <View style={styles.heroRow}>
        <View style={{ flex: 1, paddingRight: 12 }}>
          <View style={styles.modeChipsRow}>
            {viewModel.legs.map((leg, i) => {
              const m = MODE_COLORS[leg.mode.toLowerCase()] || MODE_COLORS.bus;
              return (
                <React.Fragment key={i}>
                  <View style={[styles.modeChip, { backgroundColor: m.bg }]}>
                    <Text style={[styles.modeChipText, { color: m.fg }]}>{m.short}</Text>
                  </View>
                  {i < viewModel.legs.length - 1 && (
                    <Text style={[styles.arrow, { color: theme.colors.textMuted }]}>›</Text>
                  )}
                </React.Fragment>
              );
            })}
          </View>
          <Text style={[styles.timeWindow, { color: theme.colors.textSecondary }]}>
            {formatTime(viewModel.departureTime)} – {formatTime(viewModel.arrivalTime)}
          </Text>
        </View>

        <View style={styles.priceTimeCol}>
          <Text style={[styles.durationHero, { color: theme.colors.text }]}>
            {viewModel.totalDurationMinutes} min
          </Text>
          <Text style={[styles.fareHero, { color: theme.colors.primary }]}>{fareLabel}</Text>
          <Text style={[styles.fareCaption, { color: theme.colors.textMuted }]}>{fareCaption}</Text>
        </View>
      </View>

      {/* Quick comparison strip */}
      <View style={[styles.metaStrip, { borderTopColor: theme.colors.border }]}>
        <Text style={[styles.metaItem, { color: theme.colors.textSecondary }]}>
          {viewModel.numberOfTransfers === 0
            ? 'Direct · 0 transfers'
            : `${viewModel.numberOfTransfers} transfer${viewModel.numberOfTransfers > 1 ? 's' : ''}`}
        </Text>
        <Text style={[styles.metaDot, { color: theme.colors.textMuted }]}>•</Text>
        <Text style={[styles.metaItem, { color: theme.colors.textSecondary }]}>
          Walk {viewModel.totalWalkingMeters}m
        </Text>
        <View style={{ flex: 1 }} />
        <Text style={[styles.expandHint, { color: theme.colors.primary }]}>
          {isSelected ? 'Hide steps ▲' : 'View steps ▼'}
        </Text>
      </View>

      {/* Proportional multi-mode timeline bar */}
      <View style={[styles.timelineBar, { backgroundColor: theme.colors.surfaceSubtle }]}>
        {viewModel.timeline.map((segment, index) => {
          const m = MODE_COLORS[segment.mode.toLowerCase()] || MODE_COLORS.bus;
          return (
            <View
              key={index}
              style={{
                flex: Math.max(1, segment.durationMinutes),
                height: '100%',
                backgroundColor: m.bg,
                marginRight: index < viewModel.timeline.length - 1 ? 2 : 0,
              }}
            />
          );
        })}
      </View>

      {/* Expanded Vertical Journey Process Timeline */}
      {isSelected && viewModel.legs.length > 0 && (
        <View style={[styles.expandedContainer, { borderTopColor: theme.colors.border }]}>
          <Text style={[styles.expandedTitle, { color: theme.colors.text }]}>
            Step-by-Step Journey Plan
          </Text>
          <Text style={[styles.explanation, { color: theme.colors.textSecondary }]}>
            {viewModel.explanation}
          </Text>

          {viewModel.legs.map((leg, idx) => {
            const m = MODE_COLORS[leg.mode.toLowerCase()] || MODE_COLORS.bus;
            const isWalk = leg.mode.toLowerCase() === 'walk';
            const isTransfer = idx > 0 && !isWalk;

            return (
              <View key={idx}>
                <View style={styles.stepRow}>
                  <View style={styles.nodeCol}>
                    <View
                      style={[
                        styles.nodeCircle,
                        {
                          borderColor: m.bg,
                          backgroundColor: theme.colors.surface,
                        },
                      ]}
                    />
                    <View
                      style={[
                        styles.nodeLine,
                        {
                          backgroundColor: isWalk ? theme.colors.borderStrong : m.bg,
                        },
                      ]}
                    />
                  </View>

                  <View style={styles.stepBody}>
                    <View style={styles.stepHeaderRow}>
                      <Text style={[styles.stopName, { color: theme.colors.text }]} numberOfLines={1}>
                        {leg.start_name}
                      </Text>
                      <Text style={[styles.stepTime, { color: theme.colors.textMuted }]}>
                        {formatTime(leg.departure_time)}
                      </Text>
                    </View>

                    <View
                      style={[
                        styles.actionBox,
                        { backgroundColor: theme.colors.surfaceSubtle, borderLeftColor: m.bg },
                      ]}
                    >
                      <Text style={[styles.actionTitle, { color: theme.colors.text }]}>
                        {isWalk
                          ? `Walk ${leg.duration_minutes} min (${leg.distance_meters}m)`
                          : `${isTransfer ? 'Transfer & board' : 'Board'} ${m.label}${leg.route_name ? ` · ${leg.route_name}` : ''}`}
                      </Text>
                      <Text style={[styles.actionDetail, { color: theme.colors.textSecondary }]}>
                        {isWalk
                          ? `Head toward ${leg.end_name}`
                          : `Ride ${leg.duration_minutes} min → Alight at ${leg.end_name}${
                              leg.fare_estimate > 0 ? ` · Est. ₦${Math.round(leg.fare_estimate)}` : ''
                            }`}
                      </Text>
                      {leg.operator ? (
                        <Text style={[styles.operatorText, { color: theme.colors.textMuted }]}>
                          Operator: {leg.operator}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                </View>

                {idx === viewModel.legs.length - 1 && (
                  <View style={styles.stepRow}>
                    <View style={styles.nodeCol}>
                      <View
                        style={[
                          styles.nodeCircle,
                          {
                            borderColor: theme.colors.primary,
                            backgroundColor: theme.colors.primary,
                          },
                        ]}
                      />
                    </View>
                    <View style={styles.destBody}>
                      <Text style={[styles.stopName, { color: theme.colors.text }]}>
                        {leg.end_name}
                      </Text>
                      <Text style={[styles.destCaption, { color: theme.colors.primary }]}>
                        Arrive · {formatTime(leg.arrival_time)}
                      </Text>
                    </View>
                  </View>
                )}
              </View>
            );
          })}
        </View>
      )}

      {viewModel.isExpired && (
        <Text style={[styles.expiredText, { color: theme.colors.error }]}>
          This route quote has expired. Tap Refresh for current options.
        </Text>
      )}
    </Pressable>
  );
};

const styles = StyleSheet.create({
  card: {
    borderRadius: 18,
    padding: 16,
    marginVertical: 6,
    marginHorizontal: 16,
  },
  topRow: { marginBottom: 10 },
  badgeWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  badgeText: { color: '#FFFFFF', fontSize: 10, fontWeight: '800', letterSpacing: 0.4 },
  confBadge: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, gap: 5 },
  confDot: { width: 6, height: 6, borderRadius: 3 },
  confText: { fontSize: 11, fontWeight: '600' },
  heroRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 },
  modeChipsRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 5, marginBottom: 6 },
  modeChip: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 7 },
  modeChipText: { fontSize: 11, fontWeight: '800' },
  arrow: { fontSize: 14, fontWeight: '700' },
  timeWindow: { fontSize: 13, fontWeight: '600' },
  priceTimeCol: { alignItems: 'flex-end' },
  durationHero: { fontSize: 20, fontWeight: '800', letterSpacing: -0.4 },
  fareHero: { fontSize: 15, fontWeight: '800', marginTop: 2 },
  fareCaption: { fontSize: 10, fontWeight: '600' },
  metaStrip: { flexDirection: 'row', alignItems: 'center', paddingTop: 10, marginBottom: 10, borderTopWidth: 1, gap: 6 },
  metaItem: { fontSize: 12, fontWeight: '600' },
  metaDot: { fontSize: 12 },
  expandHint: { fontSize: 12, fontWeight: '700' },
  timelineBar: { height: 7, flexDirection: 'row', borderRadius: 4, overflow: 'hidden' },
  expandedContainer: { marginTop: 14, paddingTop: 14, borderTopWidth: 1 },
  expandedTitle: { fontSize: 14, fontWeight: '800', marginBottom: 4 },
  explanation: { fontSize: 12, lineHeight: 18, marginBottom: 14 },
  stepRow: { flexDirection: 'row' },
  nodeCol: { width: 22, alignItems: 'center', marginRight: 10 },
  nodeCircle: { width: 12, height: 12, borderRadius: 6, borderWidth: 3, zIndex: 2 },
  nodeLine: { width: 3, flex: 1, marginVertical: -2, borderRadius: 2 },
  stepBody: { flex: 1, paddingBottom: 14 },
  destBody: { flex: 1, paddingBottom: 4 },
  stepHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: -3, marginBottom: 6 },
  stopName: { fontSize: 14, fontWeight: '700', flex: 1, paddingRight: 8 },
  stepTime: { fontSize: 12, fontWeight: '600' },
  actionBox: { padding: 10, borderRadius: 10, borderLeftWidth: 3, gap: 3 },
  actionTitle: { fontSize: 13, fontWeight: '700' },
  actionDetail: { fontSize: 12, lineHeight: 17 },
  operatorText: { fontSize: 11, fontWeight: '500', marginTop: 2 },
  destCaption: { fontSize: 12, fontWeight: '700', marginTop: 2 },
  expiredText: { fontSize: 12, fontWeight: '600', marginTop: 10, textAlign: 'center' },
});
