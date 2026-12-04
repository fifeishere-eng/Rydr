import React, { useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, SafeAreaView } from 'react-native';
import { useOnboardingStore } from '../../store/useOnboardingStore';
import { useAppTheme } from '../../components/ThemeProvider';

const DEMO_STEPS = [
  { stage: 'Locate', text: 'Pinpointing your starting stop near Oshodi Transport Interchange.' },
  { stage: 'Walk', text: 'Walk 4 min (300m) to Oshodi BRT Bay 1.' },
  { stage: 'Board', text: 'Board BRT Bus toward CMS / TBS (Est. ₦600 · 30 min).' },
  { stage: 'Alight', text: 'Approaching CMS Bus Terminal — prepare to alight.' },
  { stage: 'Arrive', text: 'You have arrived at CMS Bus Terminal!' },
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
        <Text style={[styles.headerTitle, { color: theme.colors.text }]}>Rydr Walkthrough Preview</Text>
      </View>

      <View style={styles.content}>
        <View style={[styles.card, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
          <View style={[styles.stagePill, { backgroundColor: theme.colors.primarySoft }]}>
            <Text style={[styles.stageText, { color: theme.colors.primary }]}>
              STEP {step + 1} OF {DEMO_STEPS.length} · {current.stage.toUpperCase()}
            </Text>
          </View>
          <Text style={[styles.statusText, { color: theme.colors.text }]}>{current.text}</Text>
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
      </View>

      <View style={styles.footer}>
        <TouchableOpacity
          style={[styles.button, { backgroundColor: theme.colors.primary }]}
          onPress={handleNext}
          accessibilityRole="button"
          accessibilityLabel={step < DEMO_STEPS.length - 1 ? 'Next walkthrough step' : 'Finish walkthrough'}
        >
          <Text style={[styles.primaryText, { color: theme.colors.textOnPrimary }]}>
            {step < DEMO_STEPS.length - 1 ? 'Next Step' : 'Start Using Rydr'}
          </Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: { padding: 16, alignItems: 'center', borderBottomWidth: 1 },
  headerTitle: { fontSize: 17, fontWeight: '700' },
  content: { flex: 1, justifyContent: 'center', padding: 24 },
  card: { padding: 24, borderRadius: 20, borderWidth: 1, alignItems: 'center', gap: 18 },
  stagePill: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999 },
  stageText: { fontSize: 12, fontWeight: '700', letterSpacing: 0.6 },
  statusText: { fontSize: 18, fontWeight: '600', textAlign: 'center', lineHeight: 26 },
  progressTrack: { height: 8, borderRadius: 4, width: '100%', overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 4 },
  footer: { padding: 24 },
  button: { minHeight: 52, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  primaryText: { fontSize: 16, fontWeight: '700' },
});
