import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity, SafeAreaView, ScrollView } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useAppTheme } from '../../components/ThemeProvider';
import { RydrLogo } from '../../components/brand/RydrLogo';

const STEPS = [
  { num: '1', title: 'Enter Destination', desc: 'Search any stop, terminal, or area in Lagos — no need to guess Danfo or BRT upfront.' },
  { num: '2', title: 'Compare Clear Options', desc: 'See fastest, cheapest, and fewest-transfer journeys side by side with estimated fares and times.' },
  { num: '3', title: 'Walk & Board Clearly', desc: 'Follow clear instructions to your boarding point and know which vehicle to take.' },
  { num: '4', title: 'Transfer with Confidence', desc: 'Get timely alerts and optional voice cues before every transfer or alighting stop.' },
];

export const HowItWorksScreen = () => {
  const navigation = useNavigation<any>();
  const { theme } = useAppTheme();

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={{ marginBottom: 20 }}>
          <RydrLogo size="sm" />
        </View>
        <Text style={[styles.title, { color: theme.colors.text }]}>How Rydr Works</Text>
        <Text style={[styles.subtitle, { color: theme.colors.textSecondary }]}>
          Step-by-step guidance for moving around Lagos public transport.
        </Text>

        <View style={styles.stepsContainer}>
          {STEPS.map((step) => (
            <View
              key={step.num}
              style={[styles.stepCard, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}
            >
              <View style={[styles.stepBadge, { backgroundColor: theme.colors.primarySoft }]}>
                <Text style={[styles.stepNum, { color: theme.colors.primary }]}>{step.num}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.stepTitle, { color: theme.colors.text }]}>{step.title}</Text>
                <Text style={[styles.stepDesc, { color: theme.colors.textSecondary }]}>{step.desc}</Text>
              </View>
            </View>
          ))}
        </View>
      </ScrollView>

      <View style={styles.footer}>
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
  content: { padding: 24 },
  title: { fontSize: 28, fontWeight: '800', marginBottom: 6 },
  subtitle: { fontSize: 15, lineHeight: 22, marginBottom: 24 },
  stepsContainer: { gap: 12 },
  stepCard: { flexDirection: 'row', padding: 16, borderRadius: 16, borderWidth: 1, gap: 14, alignItems: 'flex-start' },
  stepBadge: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  stepNum: { fontSize: 16, fontWeight: '800' },
  stepTitle: { fontSize: 16, fontWeight: '700', marginBottom: 4 },
  stepDesc: { fontSize: 14, lineHeight: 20 },
  footer: { padding: 24 },
  button: { minHeight: 52, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  buttonText: { fontSize: 16, fontWeight: '700' },
});
