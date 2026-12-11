import React, { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  SafeAreaView,
  ScrollView,
} from 'react-native';
import { useOnboardingStore } from '../../store/useOnboardingStore';
import { useAppTheme } from '../../components/ThemeProvider';
import { RydrLogo } from '../../components/brand/RydrLogo';

const DEMO_STEPS = [
  {
    stage: 'Locate',
    headline: 'Find your starting point',
    text: 'Start from your current GPS position or any street near Oshodi Transport Interchange.',
  },
  {
    stage: 'Walk',
    headline: 'Follow the footpath inside Rydr',
    text: 'Walk 4 min (300 m) along the highlighted road footpath directly to Oshodi BRT Bay 1.',
  },
  {
    stage: 'Board',
    headline: 'Board your Lagos transit leg',
    text: 'Board BRT Bus toward CMS / TBS (Est. ₦600 · ~30 min) and tap "I have boarded".',
  },
  {
    stage: 'Alight',
    headline: 'Get a calm stop-approach reminder',
    text: 'As your phone nears CMS Bus Terminal, Rydr prompts you calmly to prepare to alight.',
  },
  {
    stage: 'Arrive',
    headline: 'Complete your trip & unlock milestones',
    text: 'Finish your final walk to CMS Bus Terminal — real completed trips unlock Lagos milestones.',
  },
];

export const DemoJourneyScreen = () => {
  const { completeOnboarding } = useOnboardingStore();
  const { theme } = useAppTheme();
  const [step, setStep] = useState(0);

  const handleNext = async () => {
    if (step < DEMO_STEPS.length - 1) {
      setStep(step + 1);
    } else {
      await completeOnboarding();
    }
  };

  const current = DEMO_STEPS[step];

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
        <RydrLogo size="sm" />
        <TouchableOpacity
          onPress={() => completeOnboarding()}
          accessibilityRole="button"
          accessibilityLabel="Skip preview and open home"
        >
          <Text style={[styles.skipText, { color: theme.colors.primary }]}>Skip preview</Text>
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={[styles.sampleBanner, { backgroundColor: theme.colors.surfaceSubtle }]}>
          <Text style={[styles.sampleBannerText, { color: theme.colors.textSecondary }]}>
            Sample preview · Oshodi → CMS Terminal (illustrative only)
          </Text>
        </View>

        <View
          style={[
            styles.card,
            { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
            theme.shadows.md,
          ]}
        >
          <View style={[styles.stagePill, { backgroundColor: theme.colors.primarySoft }]}>
            <Text style={[styles.stageText, { color: theme.colors.primary }]}>
              STEP {step + 1} OF {DEMO_STEPS.length} · {current.stage.toUpperCase()}
            </Text>
          </View>

          <Text style={[styles.headline, { color: theme.colors.text }]}>{current.headline}</Text>
          <Text style={[styles.statusText, { color: theme.colors.textSecondary }]}>
            {current.text}
          </Text>

          <View style={[styles.progressTrack, { backgroundColor: theme.colors.surfaceSubtle }]}>
            <View
              style={[
                styles.progressFill,
                {
                  backgroundColor: theme.colors.primary,
                  width: `${((step + 1) / DEMO_STEPS.length) * 100}%`,
                },
              ]}
            />
          </View>
        </View>
      </ScrollView>

      <View
        style={[
          styles.footer,
          { backgroundColor: theme.colors.background, borderTopColor: theme.colors.border },
        ]}
      >
        <View style={styles.footerRow}>
          {step > 0 && (
            <TouchableOpacity
              style={[
                styles.backBtn,
                { backgroundColor: theme.colors.surface, borderColor: theme.colors.borderStrong },
              ]}
              onPress={() => setStep(step - 1)}
              accessibilityRole="button"
              accessibilityLabel="Previous walkthrough step"
            >
              <Text style={[styles.backBtnText, { color: theme.colors.text }]}>Back</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity
            style={[styles.button, { backgroundColor: theme.colors.primary, flex: 1 }]}
            onPress={handleNext}
            accessibilityRole="button"
            accessibilityLabel={
              step < DEMO_STEPS.length - 1 ? 'Next walkthrough step' : 'Finish walkthrough'
            }
          >
            <Text style={[styles.primaryText, { color: theme.colors.textOnPrimary }]}>
              {step < DEMO_STEPS.length - 1 ? 'Next step' : 'Start planning'}
            </Text>
          </TouchableOpacity>
        </View>
      </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 22,
    paddingTop: 18,
    paddingBottom: 14,
    borderBottomWidth: 1,
  },
  skipText: { fontSize: 13.5, fontWeight: '700' },
  content: { paddingHorizontal: 22, paddingTop: 18, paddingBottom: 24, gap: 16 },
  sampleBanner: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10 },
  sampleBannerText: { fontSize: 12, fontWeight: '600', textAlign: 'center' },
  card: { padding: 22, borderRadius: 20, borderWidth: 1, gap: 14 },
  stagePill: { alignSelf: 'flex-start', paddingHorizontal: 11, paddingVertical: 5, borderRadius: 999 },
  stageText: { fontSize: 11, fontWeight: '800', letterSpacing: 0.6 },
  headline: { fontSize: 21, fontWeight: '800', lineHeight: 27, letterSpacing: -0.3 },
  statusText: { fontSize: 14.5, lineHeight: 21.5 },
  progressTrack: { height: 7, borderRadius: 4, width: '100%', overflow: 'hidden', marginTop: 6 },
  progressFill: { height: '100%', borderRadius: 4 },
  footer: {
    paddingHorizontal: 22,
    paddingTop: 12,
    paddingBottom: 20,
    borderTopWidth: 1,
  },
  footerRow: { flexDirection: 'row', gap: 10 },
  backBtn: {
    minHeight: 50,
    paddingHorizontal: 20,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backBtnText: { fontSize: 14.5, fontWeight: '700' },
  button: { minHeight: 50, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  primaryText: { fontSize: 15.5, fontWeight: '800' },
});
