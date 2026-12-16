import React, { useEffect, useRef, useState } from 'react';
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
  KeyboardAvoidingView,
  Platform,
  Keyboard,
} from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useSearchStore, SearchResult } from '../../store/useSearchStore';
import { useLocationStore } from '../../store/useLocationStore';
import { useDashboardStore } from '../../store/useDashboardStore';
import { usePlannerStore } from '../../store/usePlannerStore';
import { useAppTheme } from '../../components/ThemeProvider';
import { Analytics } from '../../utils/analytics';
import { SearchResultItem } from '../../components/search/SearchResultItem';
import { PopularDestinationsGrid } from '../../components/search/PopularDestinationsGrid';
import { MapPinPickerModal } from '../../components/map/MapPinPickerModal';
import {
  formatResultSecondaryLine,
  normalizeSearchResult,
  searchResultToPlannerLocation,
} from '../../utils/locationSearch';

export const DestinationSearchScreen = () => {
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const { theme } = useAppTheme();
  const inputRef = useRef<TextInput>(null);

  const searchMode: 'destination' | 'origin' =
    route?.params?.mode === 'origin' ? 'origin' : 'destination';
  const returnTo: string | null = route?.params?.returnTo ?? null;
  const pendingDestination = route?.params?.pendingDestination || null;

  const {
    query,
    setQuery,
    retrySearch,
    resolveAddressNow,
    clearSearch,
    isSearching,
    hasCompletedQuery,
    suggestions,
    recentSearches,
    popularDestinations,
    isDemoFallback,
    isOffline,
    providerStatus,
    providerMessage,
    resolutionNote,
    attribution,
    serviceAreaStatus,
    serviceAreaMessage,
    errorMessage,
    fetchHistory,
    fetchPopularDestinations,
    saveToHistory,
  } = useSearchStore();
  const { lastAcquiredCoords, setManualOrigin } = useLocationStore();
  const { addRecentDestinationLocal } = useDashboardStore();
  const { setOriginLocation, setDestinationLocation } = usePlannerStore();

  const [pinModalVisible, setPinModalVisible] = useState(false);
  const [pinSeedLocation, setPinSeedLocation] = useState<SearchResult | null>(null);
  const [pendingSource, setPendingSource] = useState<string>('Search_Result');
  const [isResolvingSubmit, setIsResolvingSubmit] = useState(false);
  const [submitErrorMessage, setSubmitErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    Analytics.logEvent('Search_Screen_Viewed', { mode: searchMode });
    fetchHistory();
    fetchPopularDestinations();
    const t = setTimeout(() => inputRef.current?.focus(), 140);
    return () => clearTimeout(t);
  }, []);

  const biasCoords = lastAcquiredCoords
    ? { latitude: lastAcquiredCoords.latitude, longitude: lastAcquiredCoords.longitude }
    : null;

  const finalizeSelectedLocation = async (rawResult: SearchResult, source: string) => {
    const result = normalizeSearchResult(rawResult);
    if (result.service_area_status === 'outside_service_area') {
      setSubmitErrorMessage(
        result.precision_note ||
          'This location is outside Lagos State. Rydr currently supports journeys within Lagos State only.'
      );
      return;
    }
    const plannerLoc = searchResultToPlannerLocation(
      result,
      source === 'Map_Pin' ? 'map_pin' : 'search'
    );

    Analytics.logEvent(`${source}_Selected`, {
      category: plannerLoc.category,
      precision: plannerLoc.precision,
    });

    if (returnTo === 'Home') {
      if (searchMode === 'origin') {
        setOriginLocation(plannerLoc);
      } else {
        setDestinationLocation(plannerLoc);
        await saveToHistory(result, source);
      }
      clearSearch();
      navigation.goBack();
      return;
    }

    if (searchMode === 'origin') {
      const manualOrigin = {
        id: plannerLoc.isTransitStop ? plannerLoc.busStopId : null,
        name: plannerLoc.name,
        latitude: plannerLoc.latitude,
        longitude: plannerLoc.longitude,
        type: plannerLoc.isTransitStop ? 'Bus Stop' : 'Custom',
        accuracy_meters: 10,
        snapped: plannerLoc.isTransitStop,
        distance_to_bus_stop: plannerLoc.isTransitStop ? 0 : null,
        bus_stop_id: plannerLoc.isTransitStop ? plannerLoc.busStopId : null,
        confidence_score: 1.0,
        resolved_address: plannerLoc.subtitle || plannerLoc.name,
      };
      await setManualOrigin(manualOrigin);
      setOriginLocation(plannerLoc);
      clearSearch();

      navigation.replace('RouteSelection', {
        origin: manualOrigin,
        originSource: 'manual',
        destinationId: pendingDestination?.id ?? null,
        destinationName: pendingDestination?.name || 'Destination',
        destinationLat: pendingDestination?.latitude ?? null,
        destinationLng: pendingDestination?.longitude ?? null,
      });
      return;
    }

    await saveToHistory(result, source);
    await addRecentDestinationLocal({
      id: plannerLoc.id,
      name: plannerLoc.name,
      address: formatResultSecondaryLine(result),
      latitude: plannerLoc.latitude,
      longitude: plannerLoc.longitude,
      category: plannerLoc.category,
      isTransitStop: plannerLoc.isTransitStop,
      busStopId: plannerLoc.busStopId,
    });
    setDestinationLocation(plannerLoc);
    clearSearch();

    navigation.navigate('LocationAcquisition', {
      destinationId: plannerLoc.isTransitStop ? plannerLoc.busStopId : null,
      destinationName: plannerLoc.name,
      destinationLat: plannerLoc.latitude,
      destinationLng: plannerLoc.longitude,
    });
  };

  const handleOpenPinPreview = (result: SearchResult | null, source: string) => {
    Keyboard.dismiss();
    setPendingSource(source);
    if (result) {
      setPinSeedLocation(normalizeSearchResult(result));
    } else if (biasCoords) {
      setPinSeedLocation(
        normalizeSearchResult({
          id: `pin:${biasCoords.latitude.toFixed(5)},${biasCoords.longitude.toFixed(5)}`,
          name: 'Choose location on map',
          type: 'Address',
          subtitle: 'Tap or drag the pin to your exact location',
          latitude: biasCoords.latitude,
          longitude: biasCoords.longitude,
          category: 'address',
          precision: 'area_centroid',
          provider: 'map_pin',
          is_transit_stop: false,
          bus_stop_id: null,
        })
      );
    } else {
      setPinSeedLocation(null);
    }
    setPinModalVisible(true);
  };

  const handleSubmitQuery = async () => {
    const trimmed = query.trim();
    if (trimmed.length < 3) return;
    Keyboard.dismiss();
    setSubmitErrorMessage(null);
    if (suggestions.length > 0) {
      const top = suggestions[0];
      const seed =
        resolutionNote && !top.precision_note ? { ...top, precision_note: resolutionNote } : top;
      handleOpenPinPreview(seed, 'Search_Result');
      return;
    }
    setIsResolvingSubmit(true);
    try {
      const outcome = await resolveAddressNow(trimmed, biasCoords);
      if (outcome.resolved && outcome.serviceAreaStatus !== 'outside_service_area') {
        const seed =
          outcome.resolutionNote && !outcome.resolved.precision_note
            ? { ...outcome.resolved, precision_note: outcome.resolutionNote }
            : outcome.resolved;
        handleOpenPinPreview(seed, 'Search_Result');
      } else {
        setSubmitErrorMessage(
          outcome.serviceAreaMessage ||
            outcome.resolutionNote ||
            (outcome.serviceAreaStatus === 'outside_service_area'
              ? 'This location is outside Lagos State. Rydr currently supports journeys within Lagos State only.'
              : 'No matching address was found in Lagos. Try adding the street and area, or select on the map.')
        );
      }
    } finally {
      setIsResolvingSubmit(false);
    }
  };

  const handleConfirmFromMap = async (confirmed: SearchResult) => {
    setPinModalVisible(false);
    await finalizeSelectedLocation(confirmed, pendingSource);
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        {/* Top Search Input Bar */}
        <View
          style={[
            styles.header,
            { borderBottomColor: theme.colors.border, backgroundColor: theme.colors.surface },
          ]}
        >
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
                  ? 'Search starting address, street or stop...'
                  : 'Search address, street, landmark or bus stop...'
              }
              placeholderTextColor={theme.colors.textMuted}
              value={query}
              onChangeText={(text) => {
                setSubmitErrorMessage(null);
                setQuery(text, biasCoords);
              }}
              onSubmitEditing={handleSubmitQuery}
              returnKeyType="search"
              autoCorrect={false}
              accessibilityLabel={
                searchMode === 'origin' ? 'Starting location search' : 'Destination search'
              }
            />
            {(isSearching || isResolvingSubmit) && (
              <ActivityIndicator
                size="small"
                color={theme.colors.primary}
                style={{ marginRight: 6 }}
              />
            )}
            {query.length > 0 && (
              <TouchableOpacity
                style={styles.clearButton}
                onPress={() => {
                  setSubmitErrorMessage(null);
                  clearSearch();
                }}
                accessibilityRole="button"
                accessibilityLabel="Clear search query"
              >
                <Text style={[styles.clearIcon, { color: theme.colors.textSecondary }]}>✕</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>

        {/* Choose on Map Shortcut Strip */}
        <TouchableOpacity
          style={[
            styles.mapPickStrip,
            { backgroundColor: theme.colors.surface, borderBottomColor: theme.colors.border },
          ]}
          onPress={() => handleOpenPinPreview(null, 'Map_Pin')}
          accessibilityRole="button"
          accessibilityLabel="Choose location directly on map"
        >
          <View style={[styles.mapPickIcon, { backgroundColor: theme.colors.primarySoft }]}>
            <Text style={[styles.mapPickIconText, { color: theme.colors.primary }]}>◎</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[styles.mapPickTitle, { color: theme.colors.text }]}>
              Choose location on map
            </Text>
            <Text style={[styles.mapPickSub, { color: theme.colors.textSecondary }]}>
              Drop or adjust a pin if an exact house address isn't listed
            </Text>
          </View>
          <Text style={[styles.chevron, { color: theme.colors.textMuted }]}>›</Text>
        </TouchableOpacity>

        {/* Provider / Offline / Error Notices */}
        {isDemoFallback && (
          <View style={[styles.noticeBar, { backgroundColor: theme.colors.warningSoft }]}>
            <Text style={[styles.noticeText, { color: theme.colors.warning }]}>
              Offline preview · Showing Lagos bus stops only. Connect for full address search.
            </Text>
          </View>
        )}

        {(providerMessage || resolutionNote) && !errorMessage && !isDemoFallback && (
          <View style={[styles.noticeBar, { backgroundColor: theme.colors.warningSoft }]}>
            <Text style={[styles.noticeText, { color: theme.colors.warning }]}>
              {[resolutionNote, providerMessage].filter(Boolean).join(' · ')}
            </Text>
          </View>
        )}

        {(errorMessage || submitErrorMessage) && (
          <View
            style={[
              styles.errorBanner,
              { backgroundColor: theme.colors.errorSoft, borderBottomColor: theme.colors.border },
            ]}
          >
            <Text style={[styles.noticeText, { color: theme.colors.error, flex: 1 }]}>
              {submitErrorMessage || errorMessage}
            </Text>
            <TouchableOpacity
              onPress={() => {
                setSubmitErrorMessage(null);
                retrySearch(biasCoords);
              }}
              style={[styles.retryChip, { borderColor: theme.colors.error }]}
              accessibilityRole="button"
              accessibilityLabel="Retry search"
            >
              <Text style={[styles.retryChipText, { color: theme.colors.error }]}>Retry</Text>
            </TouchableOpacity>
          </View>
        )}

        <View style={styles.content}>
          {query.trim() === '' ? (
            <ScrollView keyboardShouldPersistTaps="handled">
              {recentSearches.length > 0 && (
                <View style={styles.section}>
                  <Text style={[styles.sectionTitle, { color: theme.colors.textSecondary }]}>
                    RECENT SEARCHES
                  </Text>
                  {recentSearches.map((item) => (
                    <SearchResultItem
                      key={`recent-${item.id}`}
                      result={item}
                      isRecent
                      onPress={(res) => handleOpenPinPreview(res, 'Recent_Search')}
                      onPreviewOnMap={(res) => handleOpenPinPreview(res, 'Recent_Search')}
                    />
                  ))}
                </View>
              )}
              <PopularDestinationsGrid
                destinations={popularDestinations}
                onPress={(res) => handleOpenPinPreview(res, 'Popular')}
              />
            </ScrollView>
          ) : isSearching && suggestions.length === 0 ? (
            <View style={styles.centerContainer}>
              <ActivityIndicator size="large" color={theme.colors.primary} />
              <Text style={[styles.emptyMsg, { color: theme.colors.textSecondary, marginTop: 12 }]}>
                Searching addresses, streets, places and stops...
              </Text>
            </View>
          ) : suggestions.length > 0 ? (
            <FlatList
              data={suggestions}
              keyExtractor={(item) => item.id}
              renderItem={({ item }) => (
                <SearchResultItem
                  result={item}
                  onPress={(res) => handleOpenPinPreview(res, 'Search_Result')}
                  onPreviewOnMap={(res) => handleOpenPinPreview(res, 'Search_Result')}
                />
              )}
              keyboardShouldPersistTaps="handled"
              ListFooterComponent={
                <View style={styles.listFooter}>
                  <TouchableOpacity
                    style={[
                      styles.footerPinBtn,
                      {
                        backgroundColor: theme.colors.surface,
                        borderColor: theme.colors.border,
                      },
                    ]}
                    onPress={() => handleOpenPinPreview(null, 'Map_Pin')}
                    accessibilityRole="button"
                  >
                    <Text style={[styles.footerPinText, { color: theme.colors.primary }]}>
                      Can't see the exact building? Drop a pin on the map
                    </Text>
                  </TouchableOpacity>
                  {attribution && (
                    <Text style={[styles.attributionText, { color: theme.colors.textMuted }]}>
                      {attribution}
                    </Text>
                  )}
                </View>
              }
            />
          ) : hasCompletedQuery && !isSearching ? (
            <View style={styles.centerContainer}>
              <Text style={[styles.emptyTitle, { color: theme.colors.text }]}>
                {isOffline
                  ? 'No internet connection'
                  : serviceAreaStatus === 'outside_service_area'
                    ? 'Outside Lagos service area'
                    : providerStatus === 'rate_limited'
                      ? 'Search temporarily rate limited'
                      : providerStatus === 'unavailable' || providerStatus === 'disabled'
                        ? 'Address search unavailable'
                        : 'No exact match found'}
              </Text>
              <Text style={[styles.emptyMsg, { color: theme.colors.textSecondary }]}>
                {isOffline
                  ? 'Check your connection to search addresses, or drop a pin on the map.'
                  : serviceAreaStatus === 'outside_service_area'
                    ? serviceAreaMessage ||
                      resolutionNote ||
                      'Rydr currently supports journeys within Lagos State only. Enter a location in Lagos or pick a point inside Lagos on the map.'
                    : providerStatus === 'rate_limited'
                      ? 'Too many lookups happened in a short window. Wait a moment and try again, or pin the destination on the map.'
                      : resolutionNote ||
                        'Not every house number in Lagos is individually mapped. Try searching the street name, estate, neighbourhood, or nearby landmark — or pin it directly on the map.'}
              </Text>
              <View style={styles.recoveryActions}>
                <TouchableOpacity
                  style={[styles.recoveryPrimaryBtn, { backgroundColor: theme.colors.primary }]}
                  onPress={() => handleOpenPinPreview(null, 'Map_Pin')}
                  accessibilityRole="button"
                  accessibilityLabel="Select location on map"
                >
                  <Text style={[styles.recoveryPrimaryText, { color: theme.colors.textOnPrimary }]}>
                    Select location on map
                  </Text>
                </TouchableOpacity>
                {errorMessage && (
                  <TouchableOpacity
                    style={[
                      styles.recoverySecondaryBtn,
                      { borderColor: theme.colors.border, backgroundColor: theme.colors.surface },
                    ]}
                    onPress={() => retrySearch(biasCoords)}
                    accessibilityRole="button"
                  >
                    <Text style={[styles.recoverySecondaryText, { color: theme.colors.primary }]}>
                      Try again
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            </View>
          ) : null}
        </View>
      </KeyboardAvoidingView>

      <MapPinPickerModal
        visible={pinModalVisible}
        initialLocation={pinSeedLocation}
        title={searchMode === 'origin' ? 'Confirm starting location' : 'Confirm destination'}
        confirmLabel={searchMode === 'origin' ? 'Use as starting point' : 'Confirm destination'}
        pinRole={searchMode}
        onClose={() => setPinModalVisible(false)}
        onConfirm={handleConfirmFromMap}
      />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  backButton: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center' },
  backIcon: { fontSize: 22, fontWeight: '700' },
  searchBar: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    height: 46,
  },
  input: { flex: 1, fontSize: 15 },
  clearButton: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  clearIcon: { fontSize: 16, fontWeight: '700' },
  mapPickStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    gap: 12,
  },
  mapPickIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
  },
  mapPickIconText: { fontSize: 18, fontWeight: '800' },
  mapPickTitle: { fontSize: 14, fontWeight: '700' },
  mapPickSub: { fontSize: 12, marginTop: 1 },
  chevron: { fontSize: 22, fontWeight: '600' },
  noticeBar: { paddingHorizontal: 16, paddingVertical: 8 },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 10,
    borderBottomWidth: 1,
  },
  retryChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
  },
  retryChipText: { fontSize: 12, fontWeight: '700' },
  noticeText: { fontSize: 12, fontWeight: '600', lineHeight: 17 },
  content: { flex: 1 },
  section: { marginTop: 14 },
  sectionTitle: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.7,
    paddingHorizontal: 18,
    marginBottom: 6,
  },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 28,
  },
  emptyTitle: { fontSize: 17, fontWeight: '800', marginBottom: 8, textAlign: 'center' },
  emptyMsg: { fontSize: 14, textAlign: 'center', lineHeight: 20 },
  recoveryActions: {
    marginTop: 18,
    width: '100%',
    gap: 10,
    alignItems: 'center',
  },
  recoveryPrimaryBtn: {
    minHeight: 46,
    paddingHorizontal: 22,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  recoveryPrimaryText: { fontSize: 14, fontWeight: '800' },
  recoverySecondaryBtn: {
    minHeight: 42,
    paddingHorizontal: 20,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  recoverySecondaryText: { fontSize: 14, fontWeight: '700' },
  listFooter: {
    padding: 16,
    gap: 10,
    alignItems: 'center',
  },
  footerPinBtn: {
    width: '100%',
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
  },
  footerPinText: { fontSize: 13, fontWeight: '700' },
  attributionText: { fontSize: 11, textAlign: 'center' },
});
