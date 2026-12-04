import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  SafeAreaView,
  RefreshControl,
  TouchableOpacity,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useDashboardStore, Location as SavedLoc } from '../../store/useDashboardStore';
import { useAppTheme } from '../../components/ThemeProvider';
import { JourneyLifecycleManager } from '../../services/lifecycle/JourneyLifecycleManager';
import { JourneySessionState } from '../../types/lifecycle';
import { RydrLogo } from '../../components/brand/RydrLogo';
import { GreetingSection } from '../../components/dashboard/GreetingSection';
import { SearchBarButton } from '../../components/dashboard/SearchBarButton';
import { SavedLocationCard } from '../../components/dashboard/SavedLocationCard';
import { RecentDestinationItem } from '../../components/dashboard/RecentDestinationItem';
import { ActiveJourneyCard } from '../../components/dashboard/ActiveJourneyCard';

export const HomeDashboardScreen = () => {
  const navigation = useNavigation<any>();
  const { theme } = useAppTheme();
  const {
    activeJourneys,
    recentDestinations,
    savedLocations,
    isLoading,
    error,
    isOffline,
    isDemoData,
    fetchDashboardData,
  } = useDashboardStore();
  const [recoveredSession, setRecoveredSession] = useState<JourneySessionState | null>(null);

  useEffect(() => {
    fetchDashboardData();
    JourneyLifecycleManager.getInstance()
      .initializeAndRecover()
      .then((sess) => {
        if (sess && sess.activeJourney) {
          setRecoveredSession(sess);
        }
      })
      .catch(() => {});
  }, []);

  const handleSelectSavedOrRecent = (loc: SavedLoc) => {
    navigation.navigate('LocationAcquisition', {
      destinationId: loc.id || null,
      destinationName: loc.name || loc.address,
      destinationLat: loc.latitude,
      destinationLng: loc.longitude,
    });
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl
            refreshing={isLoading}
            onRefresh={fetchDashboardData}
            tintColor={theme.colors.primary}
          />
        }
      >
        {/* Top Brand + Settings Bar */}
        <View style={styles.topBar}>
          <RydrLogo size="sm" />
          <TouchableOpacity
            onPress={() => navigation.navigate('Settings')}
            style={[
              styles.settingsBtn,
              { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Open Rydr Settings and Theme Appearance"
          >
            <Text style={[styles.settingsBtnText, { color: theme.colors.text }]}>Settings</Text>
          </TouchableOpacity>
        </View>

        <GreetingSection />

        {isOffline && (
          <View style={[styles.banner, { backgroundColor: theme.colors.warningSoft, borderColor: theme.colors.warning }]}>
            <Text style={[styles.bannerText, { color: theme.colors.warning }]}>
              {isDemoData
                ? 'Backend offline · Showing labelled development preview shortcuts.'
                : 'You are offline · Showing cached data where available.'}
            </Text>
          </View>
        )}

        {error && (
          <View style={[styles.banner, { backgroundColor: theme.colors.errorSoft, borderColor: theme.colors.error }]}>
            <Text style={[styles.bannerText, { color: theme.colors.error }]}>{error}</Text>
          </View>
        )}

        {/* Shuttlers-inspired Trip Planner Card */}
        <SearchBarButton />

        <View style={styles.content}>
          {/* Resumable persisted active journey */}
          {recoveredSession?.activeJourney && (
            <View style={styles.section}>
              <ActiveJourneyCard
                journey={{
                  id: recoveredSession.sessionId,
                  origin_address: recoveredSession.activeJourney.origin_name || 'Current Origin',
                  destination_address: recoveredSession.activeJourney.destination_name || 'Destination',
                  status: recoveredSession.lifecycleState,
                  started_at: recoveredSession.startedAt || new Date().toISOString(),
                }}
                onPress={() =>
                  navigation.navigate('ActiveNavigation', {
                    journeySession: recoveredSession.activeJourney,
                  })
                }
              />
            </View>
          )}

          {!recoveredSession && activeJourneys.length > 0 && (
            <View style={styles.section}>
              <ActiveJourneyCard
                journey={activeJourneys[0]}
                onPress={() => navigation.navigate('DestinationSearch')}
              />
            </View>
          )}

          {/* Saved Places */}
          <View style={styles.section}>
            <View style={styles.sectionHeader}>
              <Text style={[styles.sectionTitle, { color: theme.colors.text }]}>Saved Stops</Text>
              <Text style={[styles.sectionHint, { color: theme.colors.textMuted }]}>Tap to plan</Text>
            </View>
            {savedLocations.length > 0 ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.horizontalScroll}>
                {savedLocations.map((loc, idx) => (
                  <SavedLocationCard
                    key={loc.id || idx}
                    location={loc}
                    onPress={() => handleSelectSavedOrRecent(loc)}
                  />
                ))}
              </ScrollView>
            ) : (
              <View style={[styles.emptyCard, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
                <Text style={[styles.emptyText, { color: theme.colors.textSecondary }]}>
                  No saved stops yet. Search a destination to get started.
                </Text>
              </View>
            )}
          </View>

          {/* Recent Destinations */}
          <View style={styles.section}>
            <Text style={[styles.sectionTitle, { color: theme.colors.text, marginBottom: 10 }]}>
              Recent Destinations
            </Text>
            {recentDestinations.length > 0 ? (
              <View
                style={[
                  styles.recentList,
                  { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                ]}
              >
                {recentDestinations.map((loc, idx) => (
                  <RecentDestinationItem
                    key={loc.id || idx}
                    location={loc}
                    isLast={idx === recentDestinations.length - 1}
                    onPress={() => handleSelectSavedOrRecent(loc)}
                  />
                ))}
              </View>
            ) : (
              <View style={[styles.emptyCard, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
                <Text style={[styles.emptyText, { color: theme.colors.textSecondary }]}>
                  Your recent Lagos destinations will appear here.
                </Text>
              </View>
            )}
          </View>

          {/* Supported Modes Info Strip */}
          <View style={[styles.modesInfo, { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border }]}>
            <Text style={[styles.modesTitle, { color: theme.colors.text }]}>
              Multi-Modal Lagos Coverage
            </Text>
            <Text style={[styles.modesSub, { color: theme.colors.textSecondary }]}>
              Rydr automatically compares Danfo, BRT, Keke Napep, regulated buses, and walking connections in one search.
            </Text>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  scrollContent: { flexGrow: 1, paddingBottom: 40 },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 4,
  },
  settingsBtn: {
    paddingHorizontal: 14,
    minHeight: 40,
    borderRadius: 999,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  settingsBtnText: { fontSize: 13, fontWeight: '700' },
  banner: {
    marginHorizontal: 20,
    marginBottom: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
  },
  bannerText: { fontSize: 12, fontWeight: '600', lineHeight: 17 },
  content: { paddingHorizontal: 20, paddingTop: 8 },
  section: { marginBottom: 24 },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  sectionTitle: { fontSize: 17, fontWeight: '700' },
  sectionHint: { fontSize: 12, fontWeight: '600' },
  horizontalScroll: { gap: 10, paddingRight: 16 },
  recentList: { borderRadius: 16, paddingHorizontal: 14, borderWidth: 1 },
  emptyCard: { padding: 16, borderRadius: 14, borderWidth: 1 },
  emptyText: { fontSize: 14, lineHeight: 20 },
  modesInfo: { padding: 16, borderRadius: 16, borderWidth: 1, gap: 4 },
  modesTitle: { fontSize: 14, fontWeight: '700' },
  modesSub: { fontSize: 13, lineHeight: 19 },
});
