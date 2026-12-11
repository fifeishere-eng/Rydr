import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { NearbyStop } from '../../store/useDashboardStore';
import { useAppTheme } from '../ThemeProvider';
import { MODE_COLORS } from '../../constants/theme';
import { formatDistanceMeters } from '../../utils/locationSearch';

interface NearbyStopItemProps {
  stop: NearbyStop;
  isLast?: boolean;
  onSelectAsDestination: (stop: NearbyStop) => void;
  onSelectAsOrigin?: (stop: NearbyStop) => void;
}

export const NearbyStopItem: React.FC<NearbyStopItemProps> = ({
  stop,
  isLast = false,
  onSelectAsDestination,
  onSelectAsOrigin,
}) => {
  const { theme } = useAppTheme();
  const distText = formatDistanceMeters(stop.distance_meters);
  const routeNote =
    stop.route_count > 0
      ? `${stop.route_count} connected route${stop.route_count === 1 ? '' : 's'}`
      : stop.connected_to_network
        ? 'Connected to Lagos network'
        : 'Limited route data';

  return (
    <View
      style={[
        styles.row,
        !isLast && { borderBottomWidth: 1, borderBottomColor: theme.colors.border },
      ]}
    >
      <View style={styles.mainInfo}>
        <View style={styles.titleLine}>
          <Text style={[styles.name, { color: theme.colors.text }]} numberOfLines={1}>
            {stop.name}
          </Text>
          <Text style={[styles.distance, { color: theme.colors.primary }]}>{distText}</Text>
        </View>

        <Text style={[styles.metaLine, { color: theme.colors.textSecondary }]} numberOfLines={1}>
          {stop.category_label}
          {stop.administrative_area ? ` · ${stop.administrative_area}` : ''} · ~{stop.walk_minutes} min walk
        </Text>

        <View style={styles.bottomLine}>
          <View style={styles.modesRow}>
            {stop.modes.map((m) => {
              const modeMeta = MODE_COLORS[m.toLowerCase()] || MODE_COLORS.bus;
              return (
                <View key={m} style={[styles.modePill, { backgroundColor: modeMeta.bg }]}>
                  <Text style={[styles.modeText, { color: modeMeta.fg }]}>{modeMeta.short}</Text>
                </View>
              );
            })}
            <Text style={[styles.connectivity, { color: theme.colors.textMuted }]}>
              {routeNote}
            </Text>
          </View>
        </View>
      </View>

      <View style={styles.actionsCol}>
        {onSelectAsOrigin && (
          <TouchableOpacity
            onPress={() => onSelectAsOrigin(stop)}
            style={[
              styles.smallBtn,
              { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
            ]}
            accessibilityRole="button"
            accessibilityLabel={`Start from ${stop.name}`}
          >
            <Text style={[styles.smallBtnText, { color: theme.colors.text }]}>From</Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity
          onPress={() => onSelectAsDestination(stop)}
          style={[
            styles.smallBtn,
            { backgroundColor: theme.colors.primarySoft, borderColor: theme.colors.primary },
          ]}
          accessibilityRole="button"
          accessibilityLabel={`Plan journey to ${stop.name}`}
        >
          <Text style={[styles.smallBtnText, { color: theme.colors.primary }]}>Go</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 13,
    gap: 10,
  },
  mainInfo: { flex: 1, gap: 4 },
  titleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  name: { flex: 1, fontSize: 15, fontWeight: '700' },
  distance: { fontSize: 12, fontWeight: '800' },
  metaLine: { fontSize: 12 },
  bottomLine: { flexDirection: 'row', alignItems: 'center', marginTop: 2 },
  modesRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 5 },
  modePill: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5 },
  modeText: { fontSize: 10, fontWeight: '800' },
  connectivity: { fontSize: 11, fontWeight: '600' },
  actionsCol: { flexDirection: 'row', gap: 6 },
  smallBtn: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 9,
    borderWidth: 1,
  },
  smallBtnText: { fontSize: 12, fontWeight: '800' },
});
