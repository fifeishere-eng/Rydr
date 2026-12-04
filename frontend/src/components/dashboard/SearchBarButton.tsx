import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { Analytics } from '../../utils/analytics';
import { useAppTheme } from '../ThemeProvider';

export const SearchBarButton = () => {
  const navigation = useNavigation<any>();
  const { theme } = useAppTheme();

  const handlePress = () => {
    Analytics.logEvent('Search_Started');
    navigation.navigate('DestinationSearch', { mode: 'destination' });
  };

  return (
    <View style={styles.container}>
      <TouchableOpacity
        style={[
          styles.card,
          {
            backgroundColor: theme.colors.surface,
            borderColor: theme.colors.border,
          },
          theme.shadows.md,
        ]}
        onPress={handlePress}
        activeOpacity={0.85}
        accessibilityRole="button"
        accessibilityLabel="Search destination in Lagos"
      >
        <View style={styles.originRow}>
          <View style={[styles.originDot, { backgroundColor: theme.colors.primary }]} />
          <Text style={[styles.originText, { color: theme.colors.textSecondary }]}>
            Current Location (GPS or Manual)
          </Text>
        </View>
        <View style={[styles.divider, { backgroundColor: theme.colors.border }]} />
        <View style={styles.destRow}>
          <View style={[styles.destDot, { backgroundColor: theme.colors.secondary }]} />
          <Text style={[styles.placeholder, { color: theme.colors.text }]}>
            Enter destination stop or area...
          </Text>
          <View style={[styles.goChip, { backgroundColor: theme.colors.primary }]}>
            <Text style={[styles.goChipText, { color: theme.colors.textOnPrimary }]}>Plan</Text>
          </View>
        </View>
      </TouchableOpacity>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { paddingHorizontal: 20, paddingVertical: 8 },
  card: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 16,
  },
  originRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingBottom: 10 },
  originDot: { width: 10, height: 10, borderRadius: 5 },
  originText: { fontSize: 13, fontWeight: '500' },
  divider: { height: 1, marginLeft: 20, marginBottom: 10 },
  destRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  destDot: { width: 10, height: 10, borderRadius: 2 },
  placeholder: { flex: 1, fontSize: 16, fontWeight: '700' },
  goChip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999 },
  goChipText: { fontSize: 13, fontWeight: '700' },
});
