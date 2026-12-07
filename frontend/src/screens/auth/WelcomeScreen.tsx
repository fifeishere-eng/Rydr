import React, { useEffect, useRef } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, SafeAreaView, Animated, Alert } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useAuthStore } from '../../store/useAuthStore';
import { useAppTheme } from '../../components/ThemeProvider';
import { RydrLogo } from '../../components/brand/RydrLogo';

export const WelcomeScreen = () => {
  const { createGuestSession, isLoading } = useAuthStore();
  const navigation = useNavigation<any>();
  const { theme } = useAppTheme();

  const fadeAnim = useRef(new Animated.Value(0)).current;
  const slideAnim = useRef(new Animated.Value(20)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(fadeAnim, { toValue: 1, duration: 450, useNativeDriver: true }),
      Animated.timing(slideAnim, { toValue: 0, duration: 450, useNativeDriver: true }),
    ]).start();
  }, []);

  const handleGuestEntry = async () => {
    try {
      await createGuestSession();
    } catch (e: any) {
      console.error('Failed to create guest session', e);
      Alert.alert(
        'Connection Error',
        e?.response?.data?.message ||
          e?.message ||
          'Unable to reach the Rydr server to start a guest session. Please check your connection and try again.'
      );
    }
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <Animated.View style={[styles.content, { opacity: fadeAnim, transform: [{ translateY: slideAnim }] }]}>
        <View style={styles.logoWrap}>
          <RydrLogo size="lg" showTagline />
        </View>

        <View style={[styles.pill, { backgroundColor: theme.colors.primarySoft }]}>
          <Text style={[styles.pillText, { color: theme.colors.primary }]}>
            Lagos Public Transport · Danfo · BRT · Keke · Walk
          </Text>
        </View>

        <Text style={[styles.title, { color: theme.colors.text }]}>
          Know exactly how to get there across Lagos.
        </Text>
        <Text style={[styles.subtitle, { color: theme.colors.textSecondary }]}>
          Rydr does not just show you a pin on a map. Compare real journey options, estimated fares, boarding points, transfers, and alighting alerts step by step.
        </Text>

        <View style={[styles.featureCard, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
          <View style={styles.featureRow}>
            <View style={[styles.dot, { backgroundColor: theme.colors.primary }]} />
            <Text style={[styles.featureText, { color: theme.colors.text }]}>
              Compare fastest, cheapest, and fewest-transfer journeys
            </Text>
          </View>
          <View style={styles.featureRow}>
            <View style={[styles.dot, { backgroundColor: theme.colors.secondary }]} />
            <Text style={[styles.featureText, { color: theme.colors.text }]}>
              Clear boarding, transfer, and alighting instructions
            </Text>
          </View>
          <View style={styles.featureRow}>
            <View style={[styles.dot, { backgroundColor: theme.colors.info }]} />
            <Text style={[styles.featureText, { color: theme.colors.text }]}>
              Transparent estimated fares and travel durations
            </Text>
          </View>
        </View>
      </Animated.View>

      <Animated.View style={[styles.footer, { opacity: fadeAnim }]}>
        <TouchableOpacity
          style={[styles.button, { backgroundColor: theme.colors.primary }]}
          onPress={() => navigation.navigate('SignUp')}
          disabled={isLoading}
          accessibilityRole="button"
          accessibilityLabel="Get started with Rydr"
        >
          <Text style={[styles.primaryButtonText, { color: theme.colors.textOnPrimary }]}>Get Started</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.button,
            { backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.border },
          ]}
          onPress={() => navigation.navigate('SignIn')}
          disabled={isLoading}
          accessibilityRole="button"
          accessibilityLabel="Sign in to an existing Rydr account"
        >
          <Text style={[styles.secondaryButtonText, { color: theme.colors.text }]}>
            I already have an account
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.guestButton}
          onPress={handleGuestEntry}
          disabled={isLoading}
          accessibilityRole="button"
          accessibilityLabel="Continue as Guest"
        >
          <Text style={[styles.guestButtonText, { color: theme.colors.textSecondary }]}>
            Continue as Guest
          </Text>
        </TouchableOpacity>
      </Animated.View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { flex: 1, justifyContent: 'center', paddingHorizontal: 24, paddingTop: 16 },
  logoWrap: { marginBottom: 24 },
  pill: {
    alignSelf: 'flex-start',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    marginBottom: 16,
  },
  pillText: { fontSize: 12, fontWeight: '700' },
  title: { fontSize: 32, fontWeight: '800', lineHeight: 38, letterSpacing: -0.8, marginBottom: 12 },
  subtitle: { fontSize: 15, lineHeight: 23, marginBottom: 24 },
  featureCard: { borderRadius: 16, borderWidth: 1, padding: 16, gap: 12 },
  featureRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  featureText: { fontSize: 14, fontWeight: '500', flex: 1 },
  footer: { paddingHorizontal: 24, paddingBottom: 28, gap: 12 },
  button: { minHeight: 52, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  primaryButtonText: { fontSize: 16, fontWeight: '700' },
  secondaryButtonText: { fontSize: 15, fontWeight: '600' },
  guestButton: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  guestButtonText: { fontSize: 14, fontWeight: '600' },
});
