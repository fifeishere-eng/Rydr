import React from 'react';
import { Pressable, Text, StyleSheet, View, TouchableOpacity } from 'react-native';
import { Location } from '../../store/useDashboardStore';
import { Analytics } from '../../utils/analytics';
import { useAppTheme } from '../ThemeProvider';

interface Props {
  location: Location;
  onPress?: () => void;
  onEdit?: () => void;
}

export const SavedLocationCard = ({ location, onPress, onEdit }: Props) => {
  const { theme } = useAppTheme();

  const label = location.name || location.address;
  const lower = label.toLowerCase();
  const tag = lower.includes('home')
    ? 'HOME'
    : lower.includes('work') || lower.includes('office')
      ? 'WORK'
      : lower.includes('school') || lower.includes('uni')
        ? 'SCHOOL'
        : 'SAVED';

  const handlePress = () => {
    Analytics.logEvent('Saved_Location_Selected', { tag });
    onPress?.();
  };

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: theme.colors.surface,
          borderColor: theme.colors.border,
        },
      ]}
    >
      <View style={styles.topRow}>
        <View style={[styles.tagPill, { backgroundColor: theme.colors.primarySoft }]}>
          <Text style={[styles.tagText, { color: theme.colors.primary }]}>{tag}</Text>
        </View>
        {onEdit && (
          <TouchableOpacity
            onPress={onEdit}
            hitSlop={{ top: 8, right: 8, bottom: 8, left: 8 }}
            accessibilityRole="button"
            accessibilityLabel={`Edit saved place ${label}`}
          >
            <Text style={[styles.editText, { color: theme.colors.textMuted }]}>Edit</Text>
          </TouchableOpacity>
        )}
      </View>

      <Pressable
        onPress={handlePress}
        accessibilityRole="button"
        accessibilityLabel={`Plan journey to saved place ${label}`}
        style={({ pressed }) => [{ opacity: pressed ? 0.72 : 1 }]}
      >
        <Text style={[styles.name, { color: theme.colors.text }]} numberOfLines={1}>
          {label}
        </Text>
        <Text style={[styles.sub, { color: theme.colors.textSecondary }]} numberOfLines={2}>
          {location.address}
        </Text>
      </Pressable>
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    padding: 13,
    borderRadius: 15,
    borderWidth: 1,
    width: 162,
    minHeight: 102,
    justifyContent: 'space-between',
    gap: 8,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  tagPill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  tagText: { fontSize: 10, fontWeight: '800', letterSpacing: 0.5 },
  editText: { fontSize: 12, fontWeight: '700' },
  name: { fontSize: 14, fontWeight: '800' },
  sub: { fontSize: 12, marginTop: 2, lineHeight: 16 },
});
