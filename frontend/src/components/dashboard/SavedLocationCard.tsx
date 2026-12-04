import React from 'react';
import { Pressable, Text, StyleSheet, View } from 'react-native';
import { Location } from '../../store/useDashboardStore';
import { Analytics } from '../../utils/analytics';
import { useAppTheme } from '../ThemeProvider';

interface Props {
  location: Location;
  onPress?: () => void;
}

export const SavedLocationCard = ({ location, onPress }: Props) => {
  const { theme } = useAppTheme();

  const label = location.name || location.address;
  const tag = label.toLowerCase().includes('home')
    ? 'HOME'
    : label.toLowerCase().includes('work')
      ? 'WORK'
      : 'STOP';

  const handlePress = () => {
    Analytics.logEvent('Saved_Location_Selected', { location_id: location.id, name: label });
    onPress?.();
  };

  return (
    <Pressable
      onPress={handlePress}
      accessibilityRole="button"
      accessibilityLabel={`Plan journey to saved stop ${label}`}
      style={({ pressed }) => [
        styles.card,
        {
          backgroundColor: theme.colors.surface,
          borderColor: theme.colors.border,
          opacity: pressed ? 0.85 : 1,
        },
      ]}
    >
      <View style={[styles.tagPill, { backgroundColor: theme.colors.primarySoft }]}>
        <Text style={[styles.tagText, { color: theme.colors.primary }]}>{tag}</Text>
      </View>
      <Text style={[styles.name, { color: theme.colors.text }]} numberOfLines={1}>
        {label}
      </Text>
      <Text style={[styles.sub, { color: theme.colors.textSecondary }]} numberOfLines={1}>
        {location.address}
      </Text>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  card: {
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    width: 148,
    minHeight: 90,
    justifyContent: 'space-between',
  },
  tagPill: { alignSelf: 'flex-start', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, marginBottom: 8 },
  tagText: { fontSize: 10, fontWeight: '800', letterSpacing: 0.5 },
  name: { fontSize: 14, fontWeight: '700' },
  sub: { fontSize: 12, marginTop: 2 },
});
