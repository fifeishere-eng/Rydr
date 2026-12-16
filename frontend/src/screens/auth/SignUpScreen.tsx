import React, { useState } from 'react';
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  TouchableOpacity,
  SafeAreaView,
  ActivityIndicator,
  ScrollView,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useAuthStore } from '../../store/useAuthStore';
import { useAppTheme } from '../../components/ThemeProvider';
import { RydrLogo } from '../../components/brand/RydrLogo';

export const SignUpScreen = () => {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const {
    signUpWithEmail,
    signInWithGoogle,
    cancelGuestUpgrade,
    pendingGuestUser,
    isLoading,
    authInitError,
  } = useAuthStore();
  const navigation = useNavigation<any>();
  const { theme } = useAppTheme();

  const handleBack = async () => {
    if (navigation.canGoBack()) {
      navigation.goBack();
      return;
    }
    if (pendingGuestUser) {
      await cancelGuestUpgrade();
    } else {
      navigation.navigate('Welcome');
    }
  };

  const handleSignUp = async () => {
    try {
      setError('');
      if (!fullName.trim() || !email.trim() || password.length < 6) {
        setError('Please enter your name, email address, and a password of at least 6 characters.');
        return;
      }
      await signUpWithEmail(email.trim(), password, fullName.trim());
    } catch (e: any) {
      setError(
        e?.response?.data?.message ||
          e?.response?.data?.detail ||
          e?.message ||
          'Unable to create account right now.'
      );
    }
  };

  const handleGoogleSignUp = async () => {
    try {
      setError('');
      await signInWithGoogle();
    } catch (e: any) {
      setError(
        e?.response?.data?.message ||
          e?.response?.data?.detail ||
          e?.message ||
          'Unable to complete Google Sign-In right now.'
      );
    }
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <View style={styles.header}>
        <TouchableOpacity
          onPress={handleBack}
          style={styles.backBtn}
          accessibilityRole="button"
          accessibilityLabel={pendingGuestUser ? 'Back to Guest Session' : 'Back to Welcome'}
        >
          <Text style={[styles.backText, { color: theme.colors.primary }]}>
            {pendingGuestUser ? '← Continue as Guest' : '← Back'}
          </Text>
        </TouchableOpacity>
        <RydrLogo size="sm" />
      </View>

      <ScrollView
        style={styles.content}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={[styles.title, { color: theme.colors.text }]}>
          {pendingGuestUser ? 'Save your Rydr progress' : 'Create your Rydr account'}
        </Text>
        <Text style={[styles.subtitle, { color: theme.colors.textSecondary }]}>
          {pendingGuestUser
            ? 'Create a Rydr account to keep your saved places and sync them across devices.'
            : 'Save frequent stops, track journeys, and personalize how you commute across Lagos.'}
        </Text>

        {pendingGuestUser ? (
          <View
            style={[
              styles.infoBox,
              { backgroundColor: theme.colors.primarySoft, borderColor: theme.colors.primary },
            ]}
          >
            <Text style={[styles.infoText, { color: theme.colors.primary }]}>
              Your local saved places and journey history stay intact after upgrading.
            </Text>
          </View>
        ) : null}

        {authInitError ? (
          <View
            accessibilityRole="alert"
            style={[
              styles.errorBox,
              {
                backgroundColor: theme.colors.warningSoft ?? theme.colors.errorSoft,
                borderWidth: 1,
                borderColor: theme.colors.warning ?? theme.colors.error,
              },
            ]}
          >
            <Text style={[styles.errorText, { color: theme.colors.warning ?? theme.colors.error }]}>
              Authentication setup issue: {authInitError}
            </Text>
          </View>
        ) : null}

        {error ? (
          <View accessibilityRole="alert" style={[styles.errorBox, { backgroundColor: theme.colors.errorSoft }]}>
            <Text style={[styles.errorText, { color: theme.colors.error }]}>{error}</Text>
          </View>
        ) : null}

        <View style={styles.formGroup}>
          <Text style={[styles.label, { color: theme.colors.text }]}>Full Name</Text>
          <TextInput
            style={[
              styles.input,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
                color: theme.colors.text,
              },
            ]}
            value={fullName}
            onChangeText={setFullName}
            autoComplete="name"
            placeholder="Adaeze Okafor"
            placeholderTextColor={theme.colors.textMuted}
            accessibilityLabel="Full name"
          />
        </View>

        <View style={styles.formGroup}>
          <Text style={[styles.label, { color: theme.colors.text }]}>Email Address</Text>
          <TextInput
            style={[
              styles.input,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
                color: theme.colors.text,
              },
            ]}
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
            placeholder="you@example.com"
            placeholderTextColor={theme.colors.textMuted}
            accessibilityLabel="Email address"
          />
        </View>

        <View style={styles.formGroup}>
          <Text style={[styles.label, { color: theme.colors.text }]}>Password</Text>
          <TextInput
            style={[
              styles.input,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
                color: theme.colors.text,
              },
            ]}
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoComplete="password-new"
            placeholder="Minimum 6 characters"
            placeholderTextColor={theme.colors.textMuted}
            accessibilityLabel="Password"
          />
        </View>

        <TouchableOpacity
          style={styles.switchAuthRow}
          onPress={() => navigation.navigate('SignIn')}
          accessibilityRole="button"
          accessibilityLabel="Already have an account? Sign in"
        >
          <Text style={[styles.switchAuthText, { color: theme.colors.primary }]}>
            Already have an account? Sign in
          </Text>
        </TouchableOpacity>
      </ScrollView>

      <View style={styles.footer}>
        <TouchableOpacity
          style={[styles.button, { backgroundColor: theme.colors.primary }]}
          onPress={handleSignUp}
          disabled={isLoading}
          accessibilityRole="button"
          accessibilityLabel="Sign up for Rydr"
        >
          {isLoading ? (
            <ActivityIndicator color={theme.colors.textOnPrimary} />
          ) : (
            <Text style={[styles.primaryButtonText, { color: theme.colors.textOnPrimary }]}>
              Create Account
            </Text>
          )}
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.googleButton,
            { backgroundColor: theme.colors.surface, borderColor: theme.colors.borderStrong },
          ]}
          onPress={handleGoogleSignUp}
          disabled={isLoading}
          accessibilityRole="button"
          accessibilityLabel="Continue with Google"
        >
          <Text style={[styles.googleButtonText, { color: theme.colors.text }]}>
            Continue with Google
          </Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 16 },
  backBtn: { minHeight: 44, justifyContent: 'center' },
  backText: { fontSize: 15, fontWeight: '600' },
  content: { flex: 1 },
  scrollContent: { paddingHorizontal: 24, paddingTop: 12, paddingBottom: 24 },
  title: { fontSize: 26, fontWeight: '800', marginBottom: 6 },
  subtitle: { fontSize: 15, lineHeight: 22, marginBottom: 20 },
  infoBox: { padding: 12, borderRadius: 10, borderWidth: 1, marginBottom: 16 },
  infoText: { fontSize: 13, fontWeight: '600', lineHeight: 18 },
  errorBox: { padding: 12, borderRadius: 10, marginBottom: 16 },
  errorText: { fontSize: 13, fontWeight: '600' },
  formGroup: { marginBottom: 16 },
  label: { fontSize: 14, fontWeight: '600', marginBottom: 6 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, minHeight: 48, fontSize: 15 },
  switchAuthRow: { minHeight: 40, justifyContent: 'center' },
  switchAuthText: { fontSize: 14, fontWeight: '600' },
  footer: { padding: 24, gap: 10 },
  button: { minHeight: 52, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  primaryButtonText: { fontSize: 16, fontWeight: '700' },
  googleButton: {
    minHeight: 48,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  googleButtonText: { fontSize: 15, fontWeight: '700' },
});
