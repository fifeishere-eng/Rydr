import React from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { ActiveJourney } from '../../store/useDashboardStore';
import { Analytics } from '../../utils/analytics';
import { useAppTheme } from '../ThemeProvider';

interface Props {
  journey: ActiveJourney;
  onPress?: () => void;
}

export const ActiveJourneyCard = ({ journey, onPress }: Props) => {
  const { theme } = useAppTheme();

  const handlePress = () => {
    Analytics.logEvent('Active_Journey_Resumed', { journey_id: journey.id });
    onPress?.();
  };

  return (
    <Pressable
      onPress={handlePress}
      accessibilityRole="button"
      accessibilityLabel={`Resume active journey from ${journey.origin_address} to ${journey.destination_address}`}
      style={({ pressed }) => [
        styles.card,
        { backgroundColor: theme.colors.primary, opacity: pressed ? 0.92 : 1 },
        theme.shadows.md,
      ]}
    >
      <View style={styles.header}>
        <View style={styles.statusBadge}>
          <Text style={styles.statusText}>ACTIVE JOURNEY</Text>
        </View>
        <Text style={styles.resumeText}>Resume Trip →</Text>
      </View>
      <View style={styles.routeContainer}>
        <View style={styles.point}>
          <View style={styles.dot} />
          <Text style={styles.address} numberOfLines={1}>{journey.origin_address}</Text>
        </View>
        <View style={styles.point}>
          <View style={[styles.dot, { backgroundColor: theme.colors.secondary }]} />
          <Text style={styles.address} numberOfLines={1}>{journey.destination_address}</Text>
        </View>
      </View>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  card: { borderRadius: 18, padding: 18 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
  statusBadge: { backgroundColor: 'rgba(255,255,255,0.2)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  statusText: { color: '#FFFFFF', fontSize: 11, fontWeight: '800', letterSpacing: 0.6 },
  resumeText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  routeContainer: { gap: 10 },
  point: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#FFFFFF' },
  address: { color: '#FFFFFF', fontSize: 15, fontWeight: '600', flex: 1 },
});
