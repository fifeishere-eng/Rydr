import React, { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  SafeAreaView,
  ScrollView,
  ActivityIndicator,
} from 'react-native';
import * as Location from 'expo-location';
import { useNavigation } from '@react-navigation/native';
import { useAppTheme } from '../../components/ThemeProvider';
import { RydrLogo } from '../../components/brand/RydrLogo';

const BENEFITS = [
  {
    title: 'Walk to the right boarding point',
    desc: 'See your live dot and turn-by-turn footpath inside Rydr from your door to the nearest stop.',
  },
  {
    title: 'Follow your trip on board',
    desc: 'Track your own device progress so you know when your transfer or destination stop is coming up.',
  },
  {
    title: 'Always optional',
    desc: 'You can search any Lagos street, estate, or drop a map pin manually even without GPS.',
  },
];

export const LocationPermissionScreen = () => {
  const navigation = useNavigation<any>();
  const { theme } = useAppTheme();
  const [isLoading, setIsLoading] = useState(false);

  const requestPermission = async () => {
    setIsLoading(true);
    try {
      await Location.requestForegroundPermissionsAsync();
      navigation.navigate('NotificationPermission');
    } catch {
      navigation.navigate('NotificationPermission');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <View style={styles.topBar}>
        <RydrLogo size="sm" />
        <View style={styles.progressPills}>
          <View style={[styles.pillDone, { backgroundColor: theme.colors.primary }]} />
          <View style={[styles.pillActive, { backgroundColor: theme.colors.primary }]} />
          <View style={[styles.pillIdle, { backgroundColor: theme.colors.borderStrong }]} />
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View
          style={[
            styles.visualBanner,
            { backgroundColor: theme.colors.primarySoft, borderColor: theme.colors.border },
          ]}
        >
          <View style={[styles.radarOuter, { borderColor: theme.colors.primary + '35' }]}>
            <View style={[styles.radarMid, { backgroundColor: theme.colors.primary + '22' }]}>
              <View style={[styles.radarCore, { backgroundColor: theme.colors.primary }]}>
                <View style={styles.radarDot} />
              </View>
            </View>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[styles.bannerLabel, { color: theme.colors.primary }]}>
              PASSENGER LOCATION
            </Text>
            <Text style={[styles.bannerText, { color: theme.colors.text }]}>
              Centres your map on your street and tracks your steps — never shared publicly.
            </Text>
          </View>
        </View>

        <Text style={[styles.stepTag, { color: theme.colors.primary }]}>STEP 2 OF 3</Text>
        <Text style={[styles.title, { color: theme.colors.text }]}>Start from where you are</Text>
        <Text style={[styles.subtitle, { color: theme.colors.textSecondary }]}>
          Allow location access so Rydr can guide your walk to the bus stop and alert you as you
          near your drop-off.
        </Text>

        <View
          style={[
            styles.infoCard,
            { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
            theme.shadows.sm,
          ]}
        >
          {BENEFITS.map((item, idx) => (
            <View
              key={item.title}
              style={[
                styles.benefitRow,
                idx > 0 && { borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: 12 },
              ]}
            >
              <View style={[styles.bulletDot, { backgroundColor: theme.colors.primary }]} />
              <View style={{ flex: 1 }}>
                <Text style={[styles.benefitTitle, { color: theme.colors.text }]}>
                  {item.title}
                </Text>
                <Text style={[styles.benefitDesc, { color: theme.colors.textSecondary }]}>
                  {item.desc}
                </Text>
              </View>
            </View>
          ))}
        </View>
      </ScrollView>

      <View
        style={[
          styles.footer,
          { backgroundColor: theme.colors.background, borderTopColor: theme.colors.border },
        ]}
      >
        <TouchableOpacity
          style={[styles.button, { backgroundColor: theme.colors.primary }]}
          onPress={requestPermission}
          disabled={isLoading}
          accessibilityRole="button"
          accessibilityLabel="Allow location access"
        >
          {isLoading ? (
            <ActivityIndicator color={theme.colors.textOnPrimary} />
          ) : (
            <Text style={[styles.primaryText, { color: theme.colors.textOnPrimary }]}>
              Allow location access
            </Text>
          )}
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.skipBtn}
          onPress={() => navigation.navigate('NotificationPermission')}
          accessibilityRole="button"
          accessibilityLabel="Skip location permission for now"
        >
          <Text style={[styles.skipText, { color: theme.colors.textSecondary }]}>Maybe later</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 22,
    paddingTop: 18,
    paddingBottom: 10,
  },
  progressPills: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  pillDone: { width: 12, height: 6, borderRadius: 3 },
  pillActive: { width: 22, height: 6, borderRadius: 3 },
  pillIdle: { width: 8, height: 6, borderRadius: 3 },
  content: { paddingHorizontal: 22, paddingTop: 10, paddingBottom: 20 },
  visualBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    padding: 14,
    borderRadius: 18,
    borderWidth: 1,
    marginBottom: 18,
  },
  radarOuter: {
    width: 56,
    height: 56,
    borderRadius: 28,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radarMid: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radarCore: {
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radarDot: { width: 7, height: 7, borderRadius: 3.5, backgroundColor: '#FFFFFF' },
  bannerLabel: { fontSize: 10.5, fontWeight: '800', letterSpacing: 0.7, marginBottom: 3 },
  bannerText: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
  stepTag: { fontSize: 11, fontWeight: '800', letterSpacing: 0.8, marginBottom: 6 },
  title: { fontSize: 25, fontWeight: '800', lineHeight: 31, letterSpacing: -0.5, marginBottom: 8 },
  subtitle: { fontSize: 14.5, lineHeight: 21, marginBottom: 18 },
  infoCard: { padding: 16, borderRadius: 18, borderWidth: 1, gap: 12 },
  benefitRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  bulletDot: { width: 8, height: 8, borderRadius: 4, marginTop: 6 },
  benefitTitle: { fontSize: 14.5, fontWeight: '800', marginBottom: 2 },
  benefitDesc: { fontSize: 13, lineHeight: 19 },
  footer: {
    paddingHorizontal: 22,
    paddingTop: 12,
    paddingBottom: 18,
    borderTopWidth: 1,
    gap: 6,
  },
  button: { minHeight: 50, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  primaryText: { fontSize: 15.5, fontWeight: '800' },
  skipBtn: { minHeight: 40, alignItems: 'center', justifyContent: 'center' },
  skipText: { fontSize: 14, fontWeight: '600' },
});
