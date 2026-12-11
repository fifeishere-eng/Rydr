import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { SearchResult } from '../../store/useSearchStore';
import { useAppTheme } from '../ThemeProvider';
import { formatResultSecondaryLine } from '../../utils/locationSearch';

interface Props {
  destinations: SearchResult[];
  onPress: (result: SearchResult) => void;
}

export const PopularDestinationsGrid = ({ destinations, onPress }: Props) => {
  const { theme } = useAppTheme();
  if (destinations.length === 0) return null;

  return (
    <View style={styles.container}>
      <Text style={[styles.title, { color: theme.colors.textSecondary }]}>MAJOR LAGOS TRANSIT HUBS</Text>
      <View style={styles.grid}>
        {destinations.map((dest) => (
          <TouchableOpacity
            key={dest.id}
            style={[
              styles.card,
              { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
            ]}
            onPress={() => onPress(dest)}
            accessibilityRole="button"
            accessibilityLabel={`Select transit hub ${dest.name}`}
          >
            <View style={styles.cardTop}>
              <View style={[styles.dot, { backgroundColor: theme.colors.primary }]} />
              <Text style={[styles.kind, { color: theme.colors.primary }]} numberOfLines={1}>
                {dest.category_label || 'Bus stop'}
              </Text>
            </View>
            <Text style={[styles.name, { color: theme.colors.text }]} numberOfLines={2}>
              {dest.name}
            </Text>
            <Text style={[styles.sub, { color: theme.colors.textMuted }]} numberOfLines={1}>
              {dest.subtitle || formatResultSecondaryLine(dest)}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { padding: 18 },
  title: { fontSize: 11, fontWeight: '800', letterSpacing: 0.7, marginBottom: 10 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  card: {
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
    width: '48%',
    minHeight: 82,
    justifyContent: 'space-between',
    gap: 4,
  },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  kind: { fontSize: 10, fontWeight: '800', textTransform: 'uppercase' },
  name: { fontSize: 14, fontWeight: '700', lineHeight: 18 },
  sub: { fontSize: 11 },
});
