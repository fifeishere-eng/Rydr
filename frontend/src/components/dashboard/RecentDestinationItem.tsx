import React from 'react';
import { Pressable, View, Text, StyleSheet } from 'react-native';
import { Location } from '../../store/useDashboardStore';
import { Analytics } from '../../utils/analytics';
import { useAppTheme } from '../ThemeProvider';

interface Props {
  location: Location;
  isLast?: boolean;
  onPress?: () => void;
}

export const RecentDestinationItem = ({ location, isLast = false, onPress }: Props) => {
  const { theme } = useAppTheme();

  const handlePress = () => {
    Analytics.logEvent('Recent_Destination_Selected');
    onPress?.();
  };

  return (
    <Pressable
      onPress={handlePress}
      accessibilityRole="button"
      accessibilityLabel={`Plan journey to recent destination ${location.name || location.address}`}
      style={({ pressed }) => [
        styles.container,
        !isLast && { borderBottomWidth: 1, borderBottomColor: theme.colors.border },
        { opacity: pressed ? 0.72 : 1 },
      ]}
    >
      <View style={[styles.iconBadge, { backgroundColor: theme.colors.surfaceSubtle }]}>
        <Text style={[styles.iconText, { color: theme.colors.primary }]}>→</Text>
      </View>
      <View style={{ flex: 1 }}>
        <Text style={[styles.title, { color: theme.colors.text }]} numberOfLines={1}>
          {location.name || location.address}
        </Text>
        <Text style={[styles.subtitle, { color: theme.colors.textSecondary }]} numberOfLines={1}>
          {location.address}
        </Text>
      </View>
      <Text style={[styles.goLabel, { color: theme.colors.primary }]}>Plan</Text>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  container: { flexDirection: 'row', alignItems: 'center', paddingVertical: 13, minHeight: 56, gap: 10 },
  iconBadge: { width: 34, height: 34, borderRadius: 10, justifyContent: 'center', alignItems: 'center' },
  iconText: { fontSize: 15, fontWeight: '800' },
  title: { fontSize: 15, fontWeight: '700' },
  subtitle: { fontSize: 12, marginTop: 2 },
  goLabel: { fontSize: 12, fontWeight: '800' },
});
