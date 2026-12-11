import React, { useState } from 'react';
import { View, Text, TextInput, StyleSheet, TouchableOpacity, SafeAreaView, ActivityIndicator } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useAuthStore } from '../../store/useAuthStore';
import { useAppTheme } from '../../components/ThemeProvider';

export const PasswordResetScreen = () => {
  const [email, setEmail] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [isError, setIsError] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const { sendPasswordReset } = useAuthStore();
  const navigation = useNavigation<any>();
  const { theme } = useAppTheme();

  const handleReset = async () => {
    setIsLoading(true);
    setStatusMsg('');
    setIsError(false);
    try {
      const normalizedEmail = email.trim();
      if (!normalizedEmail || !normalizedEmail.includes('@')) {
        setIsError(true);
        setStatusMsg('Please enter a valid email address.');
        return;
      }
      await sendPasswordReset(normalizedEmail);
      setStatusMsg(
        `If a Rydr account exists for ${normalizedEmail}, password reset instructions have been sent to your inbox.`
      );
    } catch (e: any) {
      setIsError(true);
      setStatusMsg(e?.message || 'Unable to send password reset email right now.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => navigation.goBack()}
          style={styles.backBtn}
          accessibilityRole="button"
          accessibilityLabel="Back to Sign In"
        >
          <Text style={[styles.backText, { color: theme.colors.primary }]}>← Back</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.content}>
        <Text style={[styles.title, { color: theme.colors.text }]}>Reset Password</Text>
        <Text style={[styles.subtitle, { color: theme.colors.textSecondary }]}>
          Enter your email address to request a Rydr password reset link.
        </Text>

        {statusMsg ? (
          <View
            style={[
              styles.msgBox,
              { backgroundColor: isError ? theme.colors.errorSoft : theme.colors.primarySoft },
            ]}
          >
            <Text style={{ color: isError ? theme.colors.error : theme.colors.primary, fontSize: 13, fontWeight: '600' }}>
              {statusMsg}
            </Text>
          </View>
        ) : null}

        <View style={styles.formGroup}>
          <Text style={[styles.label, { color: theme.colors.text }]}>Email Address</Text>
          <TextInput
            style={[styles.input, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border, color: theme.colors.text }]}
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            keyboardType="email-address"
            placeholder="you@example.com"
            placeholderTextColor={theme.colors.textMuted}
            accessibilityLabel="Email address for password reset"
          />
        </View>
      </View>

      <View style={styles.footer}>
        <TouchableOpacity
          style={[styles.button, { backgroundColor: theme.colors.primary }]}
          onPress={handleReset}
          disabled={isLoading}
          accessibilityRole="button"
          accessibilityLabel="Send password reset link"
        >
          {isLoading ? (
            <ActivityIndicator color={theme.colors.textOnPrimary} />
          ) : (
            <Text style={[styles.primaryButtonText, { color: theme.colors.textOnPrimary }]}>Send Reset Link</Text>
          )}
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: { padding: 16 },
  backBtn: { minHeight: 44, justifyContent: 'center' },
  backText: { fontSize: 15, fontWeight: '600' },
  content: { flex: 1, paddingHorizontal: 24, paddingTop: 12 },
  title: { fontSize: 26, fontWeight: '800', marginBottom: 6 },
  subtitle: { fontSize: 15, lineHeight: 22, marginBottom: 24 },
  msgBox: { padding: 12, borderRadius: 10, marginBottom: 16 },
  formGroup: { marginBottom: 16 },
  label: { fontSize: 14, fontWeight: '600', marginBottom: 6 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, minHeight: 48, fontSize: 15 },
  footer: { padding: 24 },
  button: { minHeight: 52, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  primaryButtonText: { fontSize: 16, fontWeight: '700' },
});
