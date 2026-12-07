import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity, SafeAreaView, ActivityIndicator, Alert } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useOnboardingStore } from '../../store/useOnboardingStore';
import { useAppTheme } from '../../components/ThemeProvider';
import { RydrLogo } from '../../components/brand/RydrLogo';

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
      <View style={styles.content}>
        <RydrLogo size="lg" />
        <Text style={[styles.title, { color: theme.colors.text }]}>You're ready to move with Rydr</Text>
        <Text style={[styles.subtitle, { color: theme.colors.textSecondary }]}>
          Your Rydr profile is set up. Search any destination in Lagos to compare Danfo, BRT, Keke, and walking routes.
        </Text>
      </View>

      <View style={styles.footer}>
        <TouchableOpacity
          style={[styles.button, { backgroundColor: theme.colors.primary }]}
          onPress={handleCompleteOnboarding}
          disabled={isLoading}
          accessibilityRole="button"
          accessibilityLabel="Start exploring Rydr"
        >
          {isLoading ? (
            <ActivityIndicator color={theme.colors.textOnPrimary} />
          ) : (
            <Text style={[styles.primaryText, { color: theme.colors.textOnPrimary }]}>Start Exploring</Text>
          )}
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.button,
            { backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.border },
          ]}
          onPress={() => navigation.navigate('DemoJourney')}
          disabled={isLoading}
          accessibilityRole="button"
          accessibilityLabel="Preview a sample journey walkthrough"
        >
          <Text style={[styles.secondaryText, { color: theme.colors.text }]}>Try a Walkthrough Preview</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 28, gap: 16 },
  title: { fontSize: 26, fontWeight: '800', textAlign: 'center' },
  subtitle: { fontSize: 15, lineHeight: 22, textAlign: 'center' },
  footer: { padding: 24, gap: 12 },
  button: { minHeight: 52, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  primaryText: { fontSize: 16, fontWeight: '700' },
  secondaryText: { fontSize: 15, fontWeight: '600' },
});
