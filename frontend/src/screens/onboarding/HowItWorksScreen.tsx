import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity, SafeAreaView, ScrollView } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useAppTheme } from '../../components/ThemeProvider';
import { RydrLogo } from '../../components/brand/RydrLogo';

const STEPS = [
  {
    num: '01',
    title: 'Search any address or stop',
    desc: 'Type a street, estate, landmark, or bus terminal — you do not need to know bus stop names first.',
  },
  {
    num: '02',
    title: 'Compare honest journey options',
    desc: 'Review Danfo, BRT, Keke, regulated bus and walking links with transfers and modelled fare estimates.',
  },
  {
    num: '03',
    title: 'Follow step-by-step guidance',
    desc: 'Track your own progress from the first walk through boarding, transfers, and your final walk.',
  },
];

export const HowItWorksScreen = () => {
  const navigation = useNavigation<any>();
  const { theme } = useAppTheme();

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      {/* Consistent Top Progress Header */}
      <View style={styles.topBar}>
        <RydrLogo size="sm" />
        <View style={styles.progressPills}>
          <View style={[styles.pillActive, { backgroundColor: theme.colors.primary }]} />
          <View style={[styles.pillIdle, { backgroundColor: theme.colors.borderStrong }]} />
          <View style={[styles.pillIdle, { backgroundColor: theme.colors.borderStrong }]} />
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <Text style={[styles.stepTag, { color: theme.colors.primary }]}>STEP 1 OF 3</Text>
        <Text style={[styles.title, { color: theme.colors.text }]}>How Rydr helps you get there</Text>
        <Text style={[styles.subtitle, { color: theme.colors.textSecondary }]}>
          Built for everyday public transport across Lagos — clear steps from door to stop to
          destination.
        </Text>

        <View style={styles.stepsContainer}>
          {STEPS.map((step) => (
            <View
              key={step.num}
              style={[
                styles.stepCard,
                { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                theme.shadows.sm,
              ]}
            >
              <View style={[styles.stepBadge, { backgroundColor: theme.colors.primarySoft }]}>
                <Text style={[styles.stepNum, { color: theme.colors.primary }]}>{step.num}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.stepTitle, { color: theme.colors.text }]}>{step.title}</Text>
                <Text style={[styles.stepDesc, { color: theme.colors.textSecondary }]}>
                  {step.desc}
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
          onPress={() => navigation.navigate('LocationPermission')}
          accessibilityRole="button"
          accessibilityLabel="Continue to Location Permission"
        >
          <Text style={[styles.buttonText, { color: theme.colors.textOnPrimary }]}>Continue</Text>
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
  pillActive: { width: 22, height: 6, borderRadius: 3 },
  pillIdle: { width: 8, height: 6, borderRadius: 3 },
  content: { paddingHorizontal: 22, paddingTop: 12, paddingBottom: 24 },
  stepTag: { fontSize: 11, fontWeight: '800', letterSpacing: 0.8, marginBottom: 6 },
  title: { fontSize: 26, fontWeight: '800', lineHeight: 32, letterSpacing: -0.5, marginBottom: 8 },
  subtitle: { fontSize: 14.5, lineHeight: 21, marginBottom: 20 },
  stepsContainer: { gap: 12 },
  stepCard: {
    flexDirection: 'row',
    padding: 16,
    borderRadius: 16,
    borderWidth: 1,
    gap: 14,
    alignItems: 'flex-start',
  },
  stepBadge: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepNum: { fontSize: 13, fontWeight: '800' },
  stepTitle: { fontSize: 15.5, fontWeight: '800', marginBottom: 3 },
  stepDesc: { fontSize: 13.5, lineHeight: 19.5 },
  footer: {
    paddingHorizontal: 22,
    paddingTop: 14,
    paddingBottom: 22,
    borderTopWidth: 1,
  },
  button: { minHeight: 50, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  buttonText: { fontSize: 15.5, fontWeight: '800' },
});
