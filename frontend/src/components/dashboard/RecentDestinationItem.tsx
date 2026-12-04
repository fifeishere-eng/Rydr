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
    Analytics.logEvent('Recent_Destination_Selected', { address: location.address });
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
        { opacity: pressed ? 0.75 : 1 },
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
    </Pressable>
  );
};

const styles = StyleSheet.create({
  container: { flexDirection: 'row', alignItems: 'center', paddingVertical: 14, minHeight: 56 },
  iconBadge: { width: 36, height: 36, borderRadius: 18, justifyContent: 'center', alignItems: 'center', marginRight: 12 },
  iconText: { fontSize: 16, fontWeight: '800' },
  title: { fontSize: 15, fontWeight: '600' },
  subtitle: { fontSize: 12, marginTop: 2 },
});
