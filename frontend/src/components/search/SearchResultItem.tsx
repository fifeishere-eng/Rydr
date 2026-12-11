import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { SearchResult } from '../../store/useSearchStore';
import { useAppTheme } from '../ThemeProvider';
import {
  formatResultSecondaryLine,
  getCategoryBadgeMeta,
  getPrecisionLabel,
  isExactLocation,
  needsPinConfirmation,
} from '../../utils/locationSearch';

interface Props {
  result: SearchResult;
  onPress: (result: SearchResult) => void;
  onPreviewOnMap?: (result: SearchResult) => void;
  isRecent?: boolean;
}

export const SearchResultItem = ({
  result,
  onPress,
  onPreviewOnMap,
  isRecent = false,
}: Props) => {
  const { theme } = useAppTheme();
  const badge = getCategoryBadgeMeta(result.category, isRecent);
  const secondaryLine = formatResultSecondaryLine(result);
  const exact = isExactLocation(result);
  const confirmNeeded = needsPinConfirmation(result);
  const precisionLabel = getPrecisionLabel(result.precision, exact);

  const precisionHint = (() => {
    const parts: string[] = [];
    if (result.spelling_corrected) {
      parts.push('Matched spelling');
    }
    if (result.precision === 'entrance') {
      parts.push(exact ? 'Mapped entrance / gate' : 'Approximate entrance · confirm pin');
    } else if (result.precision === 'manual_pin') {
      parts.push('Manual map pin');
    } else if (result.precision === 'building') {
      parts.push(exact ? 'Building match' : 'Approximate building · confirm pin on map');
    } else if (result.precision === 'street') {
      parts.push('Street-level · adjust pin on map');
    } else if (result.precision === 'neighbourhood') {
      parts.push('Estate / area match · refine pin on map');
    } else if (result.precision === 'area_centroid') {
      parts.push('Approximate area · refine pin on map');
    } else if (confirmNeeded) {
      parts.push(`${precisionLabel} · confirm on map`);
    }
    return parts.length > 0 ? parts.join(' · ') : null;
  })();

  const badgeBg =
    badge.tone === 'primary'
      ? theme.colors.primarySoft
      : badge.tone === 'secondary'
        ? theme.colors.secondarySoft
        : badge.tone === 'info'
          ? theme.colors.infoSoft
          : theme.colors.surfaceSubtle;

  const badgeFg =
    badge.tone === 'primary'
      ? theme.colors.primary
      : badge.tone === 'secondary'
        ? theme.colors.secondary
        : badge.tone === 'info'
          ? theme.colors.info
          : theme.colors.textSecondary;

  return (
    <View style={[styles.rowWrapper, { borderBottomColor: theme.colors.border }]}>
      <TouchableOpacity
        style={styles.mainTouchable}
        onPress={() => onPress(result)}
        accessibilityRole="button"
        accessibilityLabel={`Select ${result.name}, ${secondaryLine}`}
      >
        <View style={[styles.badge, { backgroundColor: badgeBg }]}>
          <Text style={[styles.badgeText, { color: badgeFg }]}>{badge.code}</Text>
        </View>
        <View style={styles.textCol}>
          <Text style={[styles.name, { color: theme.colors.text }]} numberOfLines={2}>
            {result.name}
          </Text>
          <Text style={[styles.subtitle, { color: theme.colors.textSecondary }]} numberOfLines={2}>
            {secondaryLine}
          </Text>
          {precisionHint && (
            <Text
              style={[
                styles.precisionHint,
                { color: confirmNeeded ? theme.colors.warning : theme.colors.primary },
              ]}
              numberOfLines={1}
            >
              {precisionHint}
            </Text>
          )}
        </View>
      </TouchableOpacity>

      {onPreviewOnMap && (
        <TouchableOpacity
          style={[
            styles.mapChip,
            { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
          ]}
          onPress={() => onPreviewOnMap(result)}
          accessibilityRole="button"
          accessibilityLabel={`View or adjust ${result.name} on map`}
        >
          <Text style={[styles.mapChipText, { color: theme.colors.primary }]}>Map</Text>
        </TouchableOpacity>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  rowWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: 1,
    paddingHorizontal: 16,
    minHeight: 64,
  },
  mainTouchable: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
  },
  badge: {
    width: 44,
    height: 32,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  badgeText: { fontSize: 10, fontWeight: '800', letterSpacing: 0.5 },
  textCol: { flex: 1, paddingRight: 8 },
  name: { fontSize: 15, fontWeight: '700', lineHeight: 20 },
  subtitle: { fontSize: 12, marginTop: 2, lineHeight: 17 },
  precisionHint: { fontSize: 11, marginTop: 3, fontWeight: '500' },
  mapChip: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 9,
    borderWidth: 1,
    marginLeft: 4,
  },
  mapChipText: { fontSize: 12, fontWeight: '700' },
});
