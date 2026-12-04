import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  ActivityIndicator,
  TouchableOpacity,
  Alert,
  SafeAreaView,
} from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { RoutingRepository } from '../../repositories/RoutingRepository';
import { JourneyObject, RoutingPreferences } from '../../types/routing';
import { RouteCardViewModelMapper, RouteCardViewModel } from '../../viewmodels/RouteCardViewModel';
import { RouteCard } from '../../components/routing/RouteCard';
import { JourneyMapAdapter, JourneyMapAdapterRef } from '../../components/map/JourneyMapAdapter';
import { AnalyticsTracker } from '../../utils/analytics';
import { JourneyLifecycleManager } from '../../services/lifecycle/JourneyLifecycleManager';
import { useAppTheme } from '../../components/ThemeProvider';

type UIState = 'LOADING' | 'LOADED' | 'EMPTY' | 'ERROR';
type SortFilter = 'recommended' | 'fastest' | 'cheapest' | 'least_walk';

export const RouteSelectionScreen: React.FC = () => {
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const { theme } = useAppTheme();

  const origin = route?.params?.origin || {
    id: 'lag-yaba',
    name: 'Yaba Bus Terminal',
    latitude: 6.5095,
    longitude: 3.3711,
    bus_stop_id: 'lag-yaba',
  };
  const destinationId: string | null = route?.params?.destinationId ?? 'lag-cms';
  const destinationName: string = route?.params?.destinationName ?? 'CMS Bus Terminal';
  const destinationLat: number | null = route?.params?.destinationLat ?? 6.4531;
  const destinationLng: number | null = route?.params?.destinationLng ?? 3.3889;

  const [uiState, setUiState] = useState<UIState>('LOADING');
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [dataSource, setDataSource] = useState<'live_graph' | 'demo_preview' | 'unavailable'>('live_graph');
  const [candidateJourneys, setCandidateJourneys] = useState<JourneyObject[]>([]);
  const [selectedJourneyId, setSelectedJourneyId] = useState<string | null>(null);
  const [departureTime, setDepartureTime] = useState<Date>(new Date());
  const [activeFilter, setActiveFilter] = useState<SortFilter>('recommended');

  const mapRef = useRef<JourneyMapAdapterRef>(null);
  const repository = useMemo(() => new RoutingRepository(), []);

  const buildPreferences = (filter: SortFilter): RoutingPreferences => ({
    prefer_fastest: filter === 'fastest' || filter === 'recommended',
    prefer_cheapest: filter === 'cheapest',
    minimize_walking: filter === 'least_walk',
    max_transfers: null,
  });

  useEffect(() => {
    fetchRoutes();
  }, [departureTime, activeFilter, origin?.id, destinationId]);

  const fetchRoutes = async () => {
    setUiState('LOADING');
    setErrorMsg('');
    try {
      const result = await repository.generateRoutes(
        origin.latitude,
        origin.longitude,
        destinationId,
        buildPreferences(activeFilter),
        departureTime.toISOString(),
        {
          originStopId: origin.bus_stop_id || origin.id,
          originName: origin.name,
          destName: destinationName,
          destLat: destinationLat,
          destLng: destinationLng,
        }
      );

      setDataSource(result.dataSource);

      if (result.journeys.length === 0) {
        setCandidateJourneys([]);
        setSelectedJourneyId(null);
        setErrorMsg(result.errorMessage || 'No public transit routes were found for this trip.');
        setUiState(result.dataSource === 'unavailable' ? 'ERROR' : 'EMPTY');
        return;
      }

      setCandidateJourneys(result.journeys);
      const firstId = result.journeys[0].id;
      setSelectedJourneyId(firstId);
      setUiState('LOADED');

      AnalyticsTracker.trackEvent('Route_Comparison_Viewed', {
        routeCount: result.journeys.length,
        dataSource: result.dataSource,
      });

      mapRef.current?.renderJourneys(result.journeys);
      mapRef.current?.highlightJourney(firstId);
    } catch {
      setErrorMsg('An unexpected error occurred while searching for routes.');
      setUiState('ERROR');
    }
  };

  const handleSelectRoute = (id: string) => {
    setSelectedJourneyId((prev) => (prev === id ? id : id));
    AnalyticsTracker.trackEvent('Route_Details_Opened', { journeyId: id });
    mapRef.current?.highlightJourney(id);
    mapRef.current?.fitJourneyBounds(id);
  };

  const handleConfirmJourney = async () => {
    if (!selectedJourneyId) return;
    const journey = candidateJourneys.find((j) => j.id === selectedJourneyId);
    if (!journey) return;

    if (new Date(journey.expires_at) < new Date()) {
      Alert.alert('Route Expired', 'This route quote has expired. Tap Refresh for updated journeys.');
      return;
    }

    AnalyticsTracker.trackEvent('Journey_Confirmation_Time', { journeyId: selectedJourneyId });
    const lifecycleManager = JourneyLifecycleManager.getInstance();
    await lifecycleManager.confirmJourney(journey);

    navigation.navigate('ActiveNavigation', {
      journeySession: journey,
      destinationId,
      destinationLat,
      destinationLng,
    });
  };

  const viewModels: RouteCardViewModel[] = useMemo(
    () => candidateJourneys.map((j) => RouteCardViewModelMapper.fromDomain(j)),
    [candidateJourneys]
  );

  const selectedJourney = candidateJourneys.find((j) => j.id === selectedJourneyId) || null;

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      {/* Compact Trip Context Header */}
      <View style={[styles.tripBar, { backgroundColor: theme.colors.surface, borderBottomColor: theme.colors.border }]}>
        <TouchableOpacity
          onPress={() => navigation.goBack()}
          style={styles.backBtn}
          accessibilityRole="button"
          accessibilityLabel="Back to previous screen"
        >
          <Text style={[styles.backText, { color: theme.colors.text }]}>←</Text>
        </TouchableOpacity>

        <View style={{ flex: 1 }}>
          <Text style={[styles.routeTitle, { color: theme.colors.text }]} numberOfLines={1}>
            {origin.name} → {destinationName}
          </Text>
          <Text style={[styles.routeMeta, { color: theme.colors.textSecondary }]}>
            Depart {departureTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · All Lagos modes
          </Text>
        </View>

        <TouchableOpacity
          onPress={() => setDepartureTime((prev) => new Date(prev.getTime() + 30 * 60000))}
          style={[styles.timeChip, { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border }]}
          accessibilityRole="button"
          accessibilityLabel="Shift departure time 30 minutes later"
        >
          <Text style={[styles.timeChipText, { color: theme.colors.primary }]}>+30m</Text>
        </TouchableOpacity>
      </View>

      {/* Supporting Contextual Map (demoted so journey comparison stays primary) */}
      <View style={styles.mapContainer}>
        <JourneyMapAdapter
          ref={mapRef}
          journeys={candidateJourneys}
          selectedJourneyId={selectedJourneyId}
          compact
        />
      </View>

      {/* Primary Journey Comparison Sheet */}
      <View style={[styles.sheet, { backgroundColor: theme.colors.background }]}>
        {dataSource === 'demo_preview' && (
          <View style={[styles.demoBanner, { backgroundColor: theme.colors.warningSoft }]}>
            <Text style={[styles.demoBannerText, { color: theme.colors.warning }]}>
              Development Preview Routes · Backend offline (connect Rydr API for live graph routing)
            </Text>
          </View>
        )}

        {/* Filter Chips */}
        <View style={[styles.filterBar, { borderBottomColor: theme.colors.border }]}>
          {(
            [
              { key: 'recommended', label: 'Best' },
              { key: 'fastest', label: 'Fastest' },
              { key: 'cheapest', label: 'Cheapest' },
              { key: 'least_walk', label: 'Less Walk' },
            ] as Array<{ key: SortFilter; label: string }>
          ).map((f) => {
            const active = activeFilter === f.key;
            return (
              <TouchableOpacity
                key={f.key}
                onPress={() => setActiveFilter(f.key)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={[
                  styles.filterChip,
                  {
                    backgroundColor: active ? theme.colors.primary : theme.colors.surface,
                    borderColor: active ? theme.colors.primary : theme.colors.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.filterText,
                    { color: active ? theme.colors.textOnPrimary : theme.colors.textSecondary },
                  ]}
                >
                  {f.label}
                </Text>
              </TouchableOpacity>
            );
          })}
          <View style={{ flex: 1 }} />
          <TouchableOpacity onPress={fetchRoutes} accessibilityRole="button" accessibilityLabel="Refresh routes">
            <Text style={[styles.refreshText, { color: theme.colors.primary }]}>Refresh</Text>
          </TouchableOpacity>
        </View>

        {uiState === 'LOADING' && (
          <View style={styles.centerState}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
            <Text style={[styles.stateText, { color: theme.colors.textSecondary }]}>
              Comparing Danfo, BRT, Keke & walking routes...
            </Text>
          </View>
        )}

        {(uiState === 'ERROR' || uiState === 'EMPTY') && (
          <View style={styles.centerState}>
            <Text style={[styles.errorTitle, { color: theme.colors.text }]}>
              {uiState === 'ERROR' ? 'Routing Unavailable' : 'No Routes Found'}
            </Text>
            <Text style={[styles.stateText, { color: theme.colors.textSecondary }]}>{errorMsg}</Text>
            <TouchableOpacity
              style={[styles.retryBtn, { backgroundColor: theme.colors.primary }]}
              onPress={fetchRoutes}
              accessibilityRole="button"
              accessibilityLabel="Retry finding routes"
            >
              <Text style={[styles.retryText, { color: theme.colors.textOnPrimary }]}>Try Again</Text>
            </TouchableOpacity>
          </View>
        )}

        {uiState === 'LOADED' && (
          <>
            <FlatList
              data={viewModels}
              keyExtractor={(item) => item.id}
              contentContainerStyle={{ paddingVertical: 8, paddingBottom: 16 }}
              renderItem={({ item }) => (
                <RouteCard
                  viewModel={item}
                  isSelected={item.id === selectedJourneyId}
                  onSelect={handleSelectRoute}
                />
              )}
            />

            {selectedJourney && (
              <View style={[styles.confirmFooter, { backgroundColor: theme.colors.surface, borderTopColor: theme.colors.border }]}>
                <TouchableOpacity
                  style={[styles.confirmBtn, { backgroundColor: theme.colors.primary }]}
                  onPress={handleConfirmJourney}
                  accessibilityRole="button"
                  accessibilityLabel={`Start guided journey, ${selectedJourney.total_duration_minutes} minutes`}
                >
                  <Text style={[styles.confirmBtnText, { color: theme.colors.textOnPrimary }]}>
                    Start Journey · {selectedJourney.total_duration_minutes} min (~₦
                    {Math.round(selectedJourney.total_fare)})
                  </Text>
                </TouchableOpacity>
              </View>
            )}
          </>
        )}
      </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  tripBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 8,
  },
  backBtn: { width: 40, height: 40, justifyContent: 'center', alignItems: 'center' },
  backText: { fontSize: 22, fontWeight: '700' },
  routeTitle: { fontSize: 15, fontWeight: '800' },
  routeMeta: { fontSize: 12, marginTop: 2 },
  timeChip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10, borderWidth: 1 },
  timeChipText: { fontSize: 12, fontWeight: '700' },
  mapContainer: { flex: 0.9, minHeight: 136, maxHeight: 200 },
  sheet: { flex: 2.2 },
  demoBanner: { paddingHorizontal: 16, paddingVertical: 7 },
  demoBannerText: { fontSize: 11, fontWeight: '700' },
  filterBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 6,
  },
  filterChip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1 },
  filterText: { fontSize: 12, fontWeight: '700' },
  refreshText: { fontSize: 13, fontWeight: '700' },
  centerState: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 28, gap: 10 },
  errorTitle: { fontSize: 17, fontWeight: '800' },
  stateText: { fontSize: 14, textAlign: 'center', lineHeight: 20 },
  retryBtn: { marginTop: 8, paddingHorizontal: 24, minHeight: 46, borderRadius: 12, justifyContent: 'center' },
  retryText: { fontSize: 15, fontWeight: '700' },
  confirmFooter: { padding: 14, borderTopWidth: 1 },
  confirmBtn: { minHeight: 52, borderRadius: 14, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 16 },
  confirmBtnText: { fontSize: 15, fontWeight: '800' },
});
