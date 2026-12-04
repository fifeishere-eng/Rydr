import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { SearchResult } from '../../store/useSearchStore';
import { useAppTheme } from '../ThemeProvider';

interface Props {
  result: SearchResult;
  onPress: (result: SearchResult) => void;
  isRecent?: boolean;
}

export const SearchResultItem = ({ result, onPress, isRecent = false }: Props) => {
  const { theme } = useAppTheme();
  const badge = isRecent ? 'REC' : result.type === 'Saved' ? 'SAV' : 'HUB';

  return (
    <TouchableOpacity
      style={[styles.container, { borderBottomColor: theme.colors.border }]}
      onPress={() => onPress(result)}
      accessibilityRole="button"
      accessibilityLabel={`Select ${result.name}, ${result.type}`}
    >
      <View style={[styles.badge, { backgroundColor: theme.colors.surfaceSubtle }]}>
        <Text style={[styles.badgeText, { color: theme.colors.primary }]}>{badge}</Text>
      </View>
      <View style={{ flex: 1 }}>
        <Text style={[styles.name, { color: theme.colors.text }]} numberOfLines={1}>
          {result.name}
        </Text>
        <Text style={[styles.type, { color: theme.colors.textSecondary }]} numberOfLines={1}>
          {result.type} · Lagos
        </Text>
      </View>
    </TouchableOpacity>
  );
};

const styles = StyleSheet.create({
  container: { flexDirection: 'row', alignItems: 'center', paddingVertical: 14, paddingHorizontal: 20, borderBottomWidth: 1, minHeight: 58 },
  badge: { width: 42, height: 32, borderRadius: 8, justifyContent: 'center', alignItems: 'center', marginRight: 12 },
  badgeText: { fontSize: 10, fontWeight: '800', letterSpacing: 0.4 },
  name: { fontSize: 15, fontWeight: '600' },
  type: { fontSize: 12, marginTop: 2 },
});
