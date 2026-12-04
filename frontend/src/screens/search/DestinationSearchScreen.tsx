import React, { useEffect, useRef } from 'react';
import {
  View,
  TextInput,
  StyleSheet,
  TouchableOpacity,
  Text,
  SafeAreaView,
  FlatList,
  ActivityIndicator,
  ScrollView,
} from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useSearchStore, SearchResult } from '../../store/useSearchStore';
import { useLocationStore } from '../../store/useLocationStore';
import { useDashboardStore } from '../../store/useDashboardStore';
import { useAppTheme } from '../../components/ThemeProvider';
import { Analytics } from '../../utils/analytics';
import { SearchResultItem } from '../../components/search/SearchResultItem';
import { PopularDestinationsGrid } from '../../components/search/PopularDestinationsGrid';

export const DestinationSearchScreen = () => {
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const { theme } = useAppTheme();
  const inputRef = useRef<TextInput>(null);

  const searchMode: 'destination' | 'origin' = route?.params?.mode === 'origin' ? 'origin' : 'destination';
  const pendingDestination = route?.params?.pendingDestination || null;

  const {
    query,
    setQuery,
    clearSearch,
    isSearching,
    suggestions,
    recentSearches,
    popularDestinations,
    isDemoFallback,
    errorMessage,
    fetchHistory,
    fetchPopularDestinations,
    saveToHistory,
  } = useSearchStore();
  const { setManualOrigin } = useLocationStore();
  const { addRecentDestinationLocal } = useDashboardStore();

  useEffect(() => {
    Analytics.logEvent('Search_Screen_Viewed', { mode: searchMode });
    fetchHistory();
    fetchPopularDestinations();
    const t = setTimeout(() => inputRef.current?.focus(), 120);
    return () => clearTimeout(t);
  }, []);

  const handleSelectResult = async (result: SearchResult, source: string) => {
    Analytics.logEvent(`${source}_Selected`, { destination_id: result.id, name: result.name });

    if (searchMode === 'origin') {
      const manualOrigin = {
        id: result.id,
        name: result.name,
        latitude: result.latitude,
        longitude: result.longitude,
        type: 'Bus Stop',
        accuracy_meters: 10,
        snapped: true,
        distance_to_bus_stop: 0,
        bus_stop_id: result.id,
        confidence_score: 1.0,
        resolved_address: result.name,
      };
      await setManualOrigin(manualOrigin);
      clearSearch();
      navigation.navigate('RouteSelection', {
        origin: manualOrigin,
        destinationId: pendingDestination?.id || null,
        destinationName: pendingDestination?.name || 'CMS Bus Terminal',
        destinationLat: pendingDestination?.latitude ?? 6.4531,
        destinationLng: pendingDestination?.longitude ?? 3.3889,
      });
      return;
    }

    await saveToHistory(result, source);
    await addRecentDestinationLocal({
      id: result.id,
      name: result.name,
      address: `${result.name} · Lagos`,
      latitude: result.latitude,
      longitude: result.longitude,
    });
    clearSearch();

    navigation.navigate('LocationAcquisition', {
      destinationId: result.id,
      destinationName: result.name,
      destinationLat: result.latitude,
      destinationLng: result.longitude,
    });
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <View style={[styles.header, { borderBottomColor: theme.colors.border, backgroundColor: theme.colors.surface }]}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={() => navigation.goBack()}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <Text style={[styles.backIcon, { color: theme.colors.text }]}>←</Text>
        </TouchableOpacity>

        <View
          style={[
            styles.searchBar,
            { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
          ]}
        >
          <TextInput
            ref={inputRef}
            style={[styles.input, { color: theme.colors.text }]}
            placeholder={
              searchMode === 'origin'
                ? 'Choose starting stop or area...'
                : 'Where in Lagos are you going?'
            }
            placeholderTextColor={theme.colors.textMuted}
            value={query}
            onChangeText={setQuery}
            returnKeyType="search"
            accessibilityLabel={searchMode === 'origin' ? 'Starting location search' : 'Destination search'}
          />
          {query.length > 0 && (
            <TouchableOpacity
              style={styles.clearButton}
              onPress={clearSearch}
              accessibilityRole="button"
              accessibilityLabel="Clear search query"
            >
              <Text style={[styles.clearIcon, { color: theme.colors.textSecondary }]}>✕</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>

      {isDemoFallback && (
        <View style={[styles.noticeBar, { backgroundColor: theme.colors.warningSoft }]}>
          <Text style={[styles.noticeText, { color: theme.colors.warning }]}>
            Preview Directory · Connect Rydr backend for live Lagos search.
          </Text>
        </View>
      )}

      {errorMessage && (
        <View style={[styles.noticeBar, { backgroundColor: theme.colors.errorSoft }]}>
          <Text style={[styles.noticeText, { color: theme.colors.error }]}>{errorMessage}</Text>
        </View>
      )}

      <View style={styles.content}>
        {query.trim() === '' ? (
          <ScrollView keyboardShouldPersistTaps="handled">
            {recentSearches.length > 0 && (
              <View style={styles.section}>
                <Text style={[styles.sectionTitle, { color: theme.colors.textSecondary }]}>RECENT SEARCHES</Text>
                {recentSearches.map((item) => (
                  <SearchResultItem
                    key={`recent-${item.id}`}
                    result={item}
                    isRecent
                    onPress={(res) => handleSelectResult(res, 'Recent_Search')}
                  />
                ))}
              </View>
            )}
            <PopularDestinationsGrid
              destinations={popularDestinations}
              onPress={(res) => handleSelectResult(res, 'Popular')}
            />
          </ScrollView>
        ) : isSearching && suggestions.length === 0 ? (
          <View style={styles.centerContainer}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
            <Text style={[styles.emptyMsg, { color: theme.colors.textSecondary, marginTop: 12 }]}>
              Searching Lagos stops...
            </Text>
          </View>
        ) : suggestions.length > 0 ? (
          <FlatList
            data={suggestions}
            keyExtractor={(item) => item.id}
            renderItem={({ item }) => (
              <SearchResultItem
                result={item}
                onPress={(res) => handleSelectResult(res, 'Search_Result')}
              />
            )}
            keyboardShouldPersistTaps="handled"
          />
        ) : (
          <View style={styles.centerContainer}>
            <Text style={[styles.emptyTitle, { color: theme.colors.text }]}>No matching stops found</Text>
            <Text style={[styles.emptyMsg, { color: theme.colors.textSecondary }]}>
              Try major Lagos hubs like Oshodi, Ikeja, Yaba, CMS, Victoria Island, Lekki, or Ikorodu.
            </Text>
          </View>
        )}
      </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1 },
  backButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  backIcon: { fontSize: 22, fontWeight: '700' },
  searchBar: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    height: 46,
  },
  input: { flex: 1, fontSize: 15 },
  clearButton: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  clearIcon: { fontSize: 16, fontWeight: '700' },
  noticeBar: { paddingHorizontal: 16, paddingVertical: 8 },
  noticeText: { fontSize: 12, fontWeight: '600' },
  content: { flex: 1 },
  section: { marginTop: 16 },
  sectionTitle: { fontSize: 12, fontWeight: '700', letterSpacing: 0.7, paddingHorizontal: 20, marginBottom: 6 },
  centerContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 32 },
  emptyTitle: { fontSize: 16, fontWeight: '700', marginBottom: 6 },
  emptyMsg: { fontSize: 14, textAlign: 'center', lineHeight: 20 },
});
