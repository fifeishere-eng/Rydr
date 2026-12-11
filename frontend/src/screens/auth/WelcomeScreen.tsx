import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  SafeAreaView,
  ScrollView,
  Animated,
  Alert,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useAuthStore } from '../../store/useAuthStore';
import { useAppTheme } from '../../components/ThemeProvider';
import { RydrLogo } from '../../components/brand/RydrLogo';

export const WelcomeScreen = () => {
  const { createGuestSession, isLoading } = useAuthStore();
  const navigation = useNavigation<any>();
  const { theme } = useAppTheme();
  const [guestError, setGuestError] = useState('');

  const fadeAnim = useRef(new Animated.Value(0)).current;
  const slideAnim = useRef(new Animated.Value(14)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(fadeAnim, { toValue: 1, duration: 360, useNativeDriver: true }),
      Animated.timing(slideAnim, { toValue: 0, duration: 360, useNativeDriver: true }),
    ]).start();
  }, []);

  const handleGuestEntry = async () => {
    setGuestError('');
    try {
      await createGuestSession();
    } catch (e: any) {
      const msg =
        e?.response?.data?.message ||
        e?.message ||
        'Unable to reach the Rydr server to start a guest session. Please check your connection and try again.';
      setGuestError(msg);
      Alert.alert('Connection Error', msg);
    }
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* Top Brand Anchor */}
        <View style={styles.topRow}>
          <RydrLogo size="md" showTagline />
        </View>

        <Animated.View
          style={[
            styles.mainBody,
            { opacity: fadeAnim, transform: [{ translateY: slideAnim }] },
          ]}
        >
          {/* Natural, Confident Headline */}
          <Text style={[styles.title, { color: theme.colors.text }]}>
            Move across Lagos, step by step.
          </Text>
          <Text style={[styles.subtitle, { color: theme.colors.textSecondary }]}>
            Enter any street, landmark or bus stop to compare Danfo, BRT, Keke and walking
            connections — then follow clear guidance to your destination.
          </Text>

          {/* Clean Illustrative Route Flow Cue */}
          <View
            style={[
              styles.previewCard,
              { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
              theme.shadows.md,
            ]}
          >
            <View style={styles.previewHeader}>
              <Text style={[styles.previewEyebrow, { color: theme.colors.primary }]}>
                HOW A TRIP LOOKS IN RYDR
              </Text>
              <Text style={[styles.previewTag, { color: theme.colors.textMuted }]}>
                Example flow
              </Text>
            </View>

            <View style={styles.legRow}>
              <View style={styles.railCol}>
                <View style={[styles.nodeDot, { backgroundColor: theme.colors.primary }]} />
                <View style={[styles.railBar, { backgroundColor: theme.colors.borderStrong }]} />
              </View>
              <View style={styles.legTextCol}>
                <Text style={[styles.legTitle, { color: theme.colors.text }]}>
                  Start from any address or GPS
                </Text>
                <Text style={[styles.legSub, { color: theme.colors.textSecondary }]}>
                  Walk to the best connected nearby stop
                </Text>
              </View>
            </View>

            <View style={styles.legRow}>
              <View style={styles.railCol}>
                <View style={[styles.nodeDot, { backgroundColor: theme.colors.secondary }]} />
                <View style={[styles.railBar, { backgroundColor: theme.colors.borderStrong }]} />
              </View>
              <View style={styles.legTextCol}>
                <Text style={[styles.legTitle, { color: theme.colors.text }]}>
                  Ride BRT, Danfo, Bus or Keke
                </Text>
                <Text style={[styles.legSub, { color: theme.colors.textSecondary }]}>
                  Know where to board, transfer, and alight with estimated fares
                </Text>
              </View>
            </View>

            <View style={styles.legRowLast}>
              <View style={styles.railCol}>
                <View style={[styles.nodeSquare, { backgroundColor: theme.colors.primary }]} />
              </View>
              <View style={styles.legTextCol}>
                <Text style={[styles.legTitle, { color: theme.colors.text }]}>
                  Finish the final walk on the map
                </Text>
                <Text style={[styles.legSub, { color: theme.colors.textSecondary }]}>
                  Live progress and optional voice reminders along the way
                </Text>
              </View>
            </View>
          </View>
        </Animated.View>
      </ScrollView>

      {/* Clean Bottom Action Hierarchy */}
      <View
        style={[
          styles.footer,
          { backgroundColor: theme.colors.background, borderTopColor: theme.colors.border },
        ]}
      >
        {guestError ? (
          <View
            accessibilityRole="alert"
            style={[
              styles.errorBox,
              { backgroundColor: theme.colors.errorSoft, borderColor: theme.colors.error },
            ]}
          >
            <Text style={[styles.errorText, { color: theme.colors.error }]}>{guestError}</Text>
          </View>
        ) : null}

        <TouchableOpacity
          style={[styles.primaryBtn, { backgroundColor: theme.colors.primary }]}
          onPress={() => navigation.navigate('SignUp')}
          disabled={isLoading}
          accessibilityRole="button"
          accessibilityLabel="Create a Rydr account"
        >
          <Text style={[styles.primaryBtnText, { color: theme.colors.textOnPrimary }]}>
            Create an account
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.secondaryBtn,
            { backgroundColor: theme.colors.surface, borderColor: theme.colors.borderStrong },
          ]}
          onPress={() => navigation.navigate('SignIn')}
          disabled={isLoading}
          accessibilityRole="button"
          accessibilityLabel="Sign in to an existing Rydr account"
        >
          <Text style={[styles.secondaryBtnText, { color: theme.colors.text }]}>Sign in</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.guestBtn}
          onPress={handleGuestEntry}
          disabled={isLoading}
          accessibilityRole="button"
          accessibilityLabel="Continue as Guest"
        >
          <Text style={[styles.guestBtnText, { color: theme.colors.textSecondary }]}>
            Continue as Guest
          </Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  scrollContent: {
    flexGrow: 1,
    paddingHorizontal: 22,
    paddingTop: 22,
    paddingBottom: 20,
    justifyContent: 'space-between',
  },
  topRow: { marginBottom: 20 },
  mainBody: { flex: 1, justifyContent: 'center', gap: 12 },
  title: { fontSize: 30, fontWeight: '800', lineHeight: 36, letterSpacing: -0.7 },
  subtitle: { fontSize: 14.5, lineHeight: 21.5, marginBottom: 8 },
  previewCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 16,
    marginTop: 4,
  },
  previewHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
  },
  previewEyebrow: { fontSize: 10.5, fontWeight: '800', letterSpacing: 0.7 },
  previewTag: { fontSize: 11, fontWeight: '600' },
  legRow: { flexDirection: 'row', gap: 12, minHeight: 54 },
  legRowLast: { flexDirection: 'row', gap: 12 },
  railCol: { width: 14, alignItems: 'center' },
  nodeDot: { width: 10, height: 10, borderRadius: 5, marginTop: 4 },
  nodeSquare: { width: 10, height: 10, borderRadius: 3, marginTop: 4 },
  railBar: { width: 2, flex: 1, marginVertical: 4, borderRadius: 1 },
  legTextCol: { flex: 1, paddingBottom: 10 },
  legTitle: { fontSize: 14, fontWeight: '700' },
  legSub: { fontSize: 12.5, lineHeight: 17.5, marginTop: 2 },
  footer: {
    paddingHorizontal: 22,
    paddingTop: 14,
    paddingBottom: 20,
    borderTopWidth: 1,
    gap: 10,
  },
  primaryBtn: {
    minHeight: 50,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: { fontSize: 15.5, fontWeight: '800' },
  secondaryBtn: {
    minHeight: 48,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: { fontSize: 15, fontWeight: '700' },
  guestBtn: { minHeight: 40, alignItems: 'center', justifyContent: 'center' },
  guestBtnText: { fontSize: 14, fontWeight: '700' },
  errorBox: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  errorText: { fontSize: 12.5, fontWeight: '600', lineHeight: 18 },
});
