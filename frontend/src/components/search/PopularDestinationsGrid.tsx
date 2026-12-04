import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { SearchResult } from '../../store/useSearchStore';
import { useAppTheme } from '../ThemeProvider';

interface Props {
  destinations: SearchResult[];
  onPress: (result: SearchResult) => void;
}

export const PopularDestinationsGrid = ({ destinations, onPress }: Props) => {
  const { theme } = useAppTheme();
  if (destinations.length === 0) return null;

  return (
    <View style={styles.container}>
      <Text style={[styles.title, { color: theme.colors.textSecondary }]}>MAJOR LAGOS HUBS</Text>
      <View style={styles.grid}>
        {destinations.map((dest) => (
          <TouchableOpacity
            key={dest.id}
            style={[styles.card, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}
            onPress={() => onPress(dest)}
            accessibilityRole="button"
            accessibilityLabel={`Select popular hub ${dest.name}`}
          >
            <View style={[styles.dot, { backgroundColor: theme.colors.primary }]} />
            <Text style={[styles.name, { color: theme.colors.text }]} numberOfLines={2}>
              {dest.name}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { padding: 20 },
  title: { fontSize: 12, fontWeight: '700', letterSpacing: 0.7, marginBottom: 12 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  card: {
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    width: '48%',
    minHeight: 68,
    justifyContent: 'space-between',
    gap: 8,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  name: { fontSize: 14, fontWeight: '700', lineHeight: 18 },
});
