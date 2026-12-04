import React from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  SafeAreaView,
  ScrollView,
  Switch,
  Alert,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useAppTheme } from '../../components/ThemeProvider';
import { ThemeModePreference } from '../../constants/theme';
import { useSettingsStore } from '../../store/useSettingsStore';
import { useAuthStore } from '../../store/useAuthStore';
import { APP_CONFIG } from '../../config/appConfig';
import { VoiceGuidanceService } from '../../services/voice/VoiceGuidanceService';
import { RydrLogo } from '../../components/brand/RydrLogo';

const APPEARANCE_OPTIONS: Array<{ value: ThemeModePreference; label: string; desc: string }> = [
  { value: 'light', label: 'Light', desc: 'Clean bright surfaces for daytime visibility' },
  { value: 'dark', label: 'Dark', desc: 'Low-glare charcoal palette for night commuting' },
  { value: 'system', label: 'Match System', desc: 'Automatically follows your device appearance' },
];

export const SettingsScreen = () => {
  const navigation = useNavigation<any>();
  const { theme, themePreference, setThemePreference } = useAppTheme();
  const {
    voiceGuidanceEnabled,
    setVoiceGuidanceEnabled,
    demoFallbackEnabled,
    setDemoFallbackEnabled,
  } = useSettingsStore();
  const { user, logout } = useAuthStore();

  const handleTestVoice = () => {
    const svc = VoiceGuidanceService.getInstance();
    if (!voiceGuidanceEnabled) {
      Alert.alert('Voice Guidance Off', 'Enable Voice Guidance above to test spoken alerts.');
      return;
    }
    svc.speak('Rydr voice guidance is active. Prepare to board BRT at Oshodi Terminal.', true);
  };

  const handleSignOut = async () => {
    await logout();
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
        <TouchableOpacity
          onPress={() => navigation.goBack()}
          style={styles.backBtn}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <Text style={[styles.backText, { color: theme.colors.primary }]}>← Back</Text>
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: theme.colors.text }]}>Settings</Text>
        <View style={{ width: 64 }} />
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent}>
        {/* Appearance / 3-Mode Theme */}
        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: theme.colors.textSecondary }]}>APPEARANCE</Text>
          <View style={[styles.card, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
            {APPEARANCE_OPTIONS.map((opt, idx) => {
              const selected = themePreference === opt.value;
              return (
                <TouchableOpacity
                  key={opt.value}
                  onPress={() => setThemePreference(opt.value)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  accessibilityLabel={`Theme ${opt.label}`}
                  style={[
                    styles.radioRow,
                    idx < APPEARANCE_OPTIONS.length - 1 && {
                      borderBottomWidth: 1,
                      borderBottomColor: theme.colors.border,
                    },
                  ]}
                >
                  <View style={{ flex: 1, paddingRight: 12 }}>
                    <Text style={[styles.rowTitle, { color: theme.colors.text }]}>{opt.label}</Text>
                    <Text style={[styles.rowSub, { color: theme.colors.textSecondary }]}>{opt.desc}</Text>
                  </View>
                  <View
                    style={[
                      styles.radioOuter,
                      {
                        borderColor: selected ? theme.colors.primary : theme.colors.borderStrong,
                      },
                    ]}
                  >
                    {selected && (
                      <View style={[styles.radioInner, { backgroundColor: theme.colors.primary }]} />
                    )}
                  </View>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>

        {/* Accessibility & Voice Guidance */}
        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: theme.colors.textSecondary }]}>
            ACCESSIBILITY & VOICE GUIDANCE
          </Text>
          <View style={[styles.card, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
            <View style={[styles.switchRow, { borderBottomWidth: 1, borderBottomColor: theme.colors.border }]}>
              <View style={{ flex: 1, paddingRight: 12 }}>
                <Text style={[styles.rowTitle, { color: theme.colors.text }]}>Spoken Journey Cues</Text>
                <Text style={[styles.rowSub, { color: theme.colors.textSecondary }]}>
                  Announce boarding, transfer warnings, and alighting stops aloud during trips.
                </Text>
              </View>
              <Switch
                value={voiceGuidanceEnabled}
                onValueChange={setVoiceGuidanceEnabled}
                trackColor={{ false: theme.colors.borderStrong, true: theme.colors.primary }}
                accessibilityLabel="Toggle spoken journey cues"
              />
            </View>
            <TouchableOpacity
              style={styles.actionRow}
              onPress={handleTestVoice}
              accessibilityRole="button"
              accessibilityLabel="Test voice prompt"
            >
              <Text style={[styles.actionLink, { color: theme.colors.primary }]}>
                Play Sample Voice Instruction
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Environment & Data Source Transparency */}
        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: theme.colors.textSecondary }]}>
            DATA & ENVIRONMENT
          </Text>
          <View style={[styles.card, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
            <View style={[styles.infoRow, { borderBottomWidth: 1, borderBottomColor: theme.colors.border }]}>
              <Text style={[styles.rowTitle, { color: theme.colors.text }]}>Environment</Text>
              <Text style={[styles.monoValue, { color: theme.colors.textSecondary }]}>
                {APP_CONFIG.ENVIRONMENT.toUpperCase()}
              </Text>
            </View>
            <View style={[styles.infoRow, { borderBottomWidth: 1, borderBottomColor: theme.colors.border }]}>
              <Text style={[styles.rowTitle, { color: theme.colors.text }]}>API Endpoint</Text>
              <Text style={[styles.monoValue, { color: theme.colors.textSecondary }]} numberOfLines={1}>
                {APP_CONFIG.API_BASE_URL}
              </Text>
            </View>
            {APP_CONFIG.ENVIRONMENT !== 'production' && (
              <View style={styles.switchRow}>
                <View style={{ flex: 1, paddingRight: 12 }}>
                  <Text style={[styles.rowTitle, { color: theme.colors.text }]}>
                    Offline Preview Fallback (Dev Only)
                  </Text>
                  <Text style={[styles.rowSub, { color: theme.colors.textSecondary }]}>
                    When backend is offline, display clearly labelled preview routes instead of unavailable errors.
                  </Text>
                </View>
                <Switch
                  value={demoFallbackEnabled}
                  onValueChange={setDemoFallbackEnabled}
                  trackColor={{ false: theme.colors.borderStrong, true: theme.colors.secondary }}
                  accessibilityLabel="Toggle offline preview fallback"
                />
              </View>
            )}
          </View>
        </View>

        {/* Account */}
        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: theme.colors.textSecondary }]}>ACCOUNT</Text>
          <View style={[styles.card, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
            <View style={[styles.infoRow, { borderBottomWidth: 1, borderBottomColor: theme.colors.border }]}>
              <Text style={[styles.rowTitle, { color: theme.colors.text }]}>Signed In As</Text>
              <Text style={[styles.rowSub, { color: theme.colors.textSecondary }]}>
                {user?.is_guest ? 'Guest Commuter' : user?.email || user?.full_name || 'Rydr User'}
              </Text>
            </View>
            <TouchableOpacity
              style={styles.actionRow}
              onPress={handleSignOut}
              accessibilityRole="button"
              accessibilityLabel="Sign out of Rydr"
            >
              <Text style={[styles.actionLink, { color: theme.colors.error }]}>Sign Out</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* About Rydr */}
        <View style={[styles.aboutBox, { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border }]}>
          <RydrLogo size="sm" showTagline />
          <Text style={[styles.aboutText, { color: theme.colors.textSecondary }]}>
            Rydr explains how to move across Lagos State by Danfo, BRT, Keke Napep, and walking connections.
            Version {APP_CONFIG.APP_VERSION} ({APP_CONFIG.BUILD_NUMBER}).
          </Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  backBtn: { minHeight: 44, justifyContent: 'center', minWidth: 64 },
  backText: { fontSize: 15, fontWeight: '600' },
  headerTitle: { fontSize: 18, fontWeight: '700' },
  scrollContent: { padding: 16, paddingBottom: 48, gap: 20 },
  section: { gap: 8 },
  sectionTitle: { fontSize: 12, fontWeight: '700', letterSpacing: 0.8, paddingHorizontal: 4 },
  card: { borderRadius: 16, borderWidth: 1, overflow: 'hidden' },
  radioRow: { flexDirection: 'row', alignItems: 'center', padding: 16, minHeight: 56 },
  switchRow: { flexDirection: 'row', alignItems: 'center', padding: 16, minHeight: 60 },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 16,
    minHeight: 52,
    gap: 12,
  },
  actionRow: { padding: 16, minHeight: 48, justifyContent: 'center' },
  rowTitle: { fontSize: 15, fontWeight: '600' },
  rowSub: { fontSize: 13, marginTop: 2, lineHeight: 18 },
  monoValue: { fontSize: 12, fontWeight: '600', maxWidth: '58%' },
  actionLink: { fontSize: 15, fontWeight: '700' },
  radioOuter: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioInner: { width: 12, height: 12, borderRadius: 6 },
  aboutBox: { padding: 16, borderRadius: 16, borderWidth: 1, gap: 10 },
  aboutText: { fontSize: 13, lineHeight: 20 },
});
