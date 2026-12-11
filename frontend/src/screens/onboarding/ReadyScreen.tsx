import React from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  SafeAreaView,
  ScrollView,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useOnboardingStore } from '../../store/useOnboardingStore';
import { useAppTheme } from '../../components/ThemeProvider';
import { RydrLogo } from '../../components/brand/RydrLogo';

const READY_HIGHLIGHTS = [
  {
    badge: 'SEARCH',
    title: 'Any Lagos address or stop',
    desc: 'Streets, estates, landmarks, and bus terminals across Mainland and Island.',
  },
  {
    badge: 'GUIDE',
    title: 'In-app walking & transit cues',
    desc: 'Footpaths right on the map plus optional spoken step-by-step guidance.',
  },
  {
    badge: 'PROFILE',
    title: 'Theme & Lagos milestones',
    desc: 'Switch Light or Dark mode and track real completed journeys from your avatar menu.',
  },
];

export const ReadyScreen = () => {
  const navigation = useNavigation<any>();
  const { completeOnboarding, isLoading } = useOnboardingStore();
  const { theme } = useAppTheme();

  const handleCompleteOnboarding = async () => {
    try {
      await completeOnboarding();
    } catch (e: any) {
      Alert.alert(
        'Sync Failed',
        e?.response?.data?.message ||
          e?.message ||
          'Unable to save onboarding status to the Rydr server. Please check your connection and try again.'
      );
    }
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <View style={styles.topBar}>
        <RydrLogo size="sm" />
        <View style={[styles.readyChip, { backgroundColor: theme.colors.primarySoft }]}>
          <Text style={[styles.readyChipText, { color: theme.colors.primary }]}>✓ Setup ready</Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={[styles.crest, { backgroundColor: theme.colors.primarySoft }]}>
          <Text style={[styles.crestMark, { color: theme.colors.primary }]}>✓</Text>
        </View>

        <Text style={[styles.title, { color: theme.colors.text }]}>All set for Lagos</Text>
        <Text style={[styles.subtitle, { color: theme.colors.textSecondary }]}>
          Enter where you are and where you are headed — Rydr maps out the walk, bus legs, and
          transfers clearly.
        </Text>

        <View
          style={[
            styles.summaryCard,
            { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
            theme.shadows.sm,
          ]}
        >
          {READY_HIGHLIGHTS.map((item, idx) => (
            <View
              key={item.title}
              style={[
                styles.highlightRow,
                idx > 0 && { borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: 12 },
              ]}
            >
              <View style={[styles.highlightTag, { backgroundColor: theme.colors.surfaceSubtle }]}>
                <Text style={[styles.highlightTagText, { color: theme.colors.primary }]}>
                  {item.badge}
                </Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.highlightTitle, { color: theme.colors.text }]}>
                  {item.title}
                </Text>
                <Text style={[styles.highlightDesc, { color: theme.colors.textSecondary }]}>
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
          onPress={handleCompleteOnboarding}
          disabled={isLoading}
          accessibilityRole="button"
          accessibilityLabel="Start planning a trip"
        >
          {isLoading ? (
            <ActivityIndicator color={theme.colors.textOnPrimary} />
          ) : (
            <Text style={[styles.primaryText, { color: theme.colors.textOnPrimary }]}>
              Start planning a trip
            </Text>
          )}
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.secondaryButton,
            { backgroundColor: theme.colors.surface, borderColor: theme.colors.borderStrong },
          ]}
          onPress={() => navigation.navigate('DemoJourney')}
          disabled={isLoading}
          accessibilityRole="button"
          accessibilityLabel="Preview a sample journey walkthrough"
        >
          <Text style={[styles.secondaryText, { color: theme.colors.text }]}>
            Quick 30-second preview
          </Text>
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
  readyChip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999 },
  readyChipText: { fontSize: 11.5, fontWeight: '800' },
  content: { paddingHorizontal: 22, paddingTop: 14, paddingBottom: 20 },
  crest: {
    width: 56,
    height: 56,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  crestMark: { fontSize: 26, fontWeight: '900' },
  title: { fontSize: 27, fontWeight: '800', lineHeight: 33, letterSpacing: -0.5, marginBottom: 8 },
  subtitle: { fontSize: 14.5, lineHeight: 21, marginBottom: 20 },
  summaryCard: { padding: 16, borderRadius: 18, borderWidth: 1, gap: 12 },
  highlightRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  highlightTag: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    minWidth: 64,
    alignItems: 'center',
    marginTop: 2,
  },
  highlightTagText: { fontSize: 10, fontWeight: '800', letterSpacing: 0.5 },
  highlightTitle: { fontSize: 14.5, fontWeight: '800', marginBottom: 2 },
  highlightDesc: { fontSize: 13, lineHeight: 19 },
  footer: {
    paddingHorizontal: 22,
    paddingTop: 12,
    paddingBottom: 18,
    borderTopWidth: 1,
    gap: 10,
  },
  button: { minHeight: 50, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  primaryText: { fontSize: 15.5, fontWeight: '800' },
  secondaryButton: {
    minHeight: 46,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryText: { fontSize: 14.5, fontWeight: '700' },
});
