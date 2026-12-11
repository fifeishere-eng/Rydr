import React, { useEffect, useState } from 'react';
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
import {
  NavigationPresentationMode,
  useSettingsStore,
} from '../../store/useSettingsStore';
import { useAuthStore } from '../../store/useAuthStore';
import { APP_CONFIG } from '../../config/appConfig';
import {
  VoiceGuidanceService,
  VoiceOption,
} from '../../services/voice/VoiceGuidanceService';
import { RydrLogo } from '../../components/brand/RydrLogo';

const APPEARANCE_OPTIONS: Array<{ value: ThemeModePreference; label: string; desc: string }> = [
  { value: 'light', label: 'Light', desc: 'Clean bright surfaces for daytime visibility' },
  { value: 'dark', label: 'Dark', desc: 'Low-glare charcoal interface for night commuting' },
  { value: 'system', label: 'Match System', desc: 'Automatically follows your device appearance' },
];

const PACE_OPTIONS: Array<{ label: string; value: number }> = [
  { label: 'Slower (0.85×)', value: 0.85 },
  { label: 'Calm (0.94×)', value: 0.94 },
  { label: 'Brisk (1.06×)', value: 1.06 },
];

const LEVEL_OPTIONS: Array<{ label: string; value: number }> = [
  { label: 'Soft', value: 0.65 },
  { label: 'Balanced', value: 0.85 },
  { label: 'Clear', value: 1.0 },
];

const NAV_MODE_OPTIONS: Array<{
  value: NavigationPresentationMode;
  label: string;
  desc: string;
}> = [
  {
    value: 'standard',
    label: 'Standard Map',
    desc: 'Balanced route map alongside step-by-step cards and stop checklists.',
  },
  {
    value: 'audio_first',
    label: 'Audio-First (Phone-Down)',
    desc: 'Keeps the map tucked away by default with oversized controls and spoken alerts.',
  },
  {
    value: 'immersive',
    label: 'Immersive Map Focus',
    desc: 'Larger live map viewport with camera follow for visual corridor checking.',
  },
];

export const SettingsScreen = () => {
  const navigation = useNavigation<any>();
  const { theme, themePreference, setThemePreference } = useAppTheme();
  const {
    voiceGuidanceEnabled,
    voiceIdentifier,
    voiceRate,
    voiceVolume,
    vibrationAlertsEnabled,
    navigationPresentationMode,
    setVoiceGuidanceEnabled,
    setVoiceIdentifier,
    setVoiceRate,
    setVoiceVolume,
    setVibrationAlertsEnabled,
    setNavigationPresentationMode,
  } = useSettingsStore();
  const { user, logout, beginGuestUpgrade } = useAuthStore();

  const voiceService = VoiceGuidanceService.getInstance();
  const speechCaps = voiceService.getCapabilities();
  const [availableVoices, setAvailableVoices] = useState<VoiceOption[]>([]);
  const [showAllVoices, setShowAllVoices] = useState(false);

  useEffect(() => {
    let active = true;
    voiceService.getAvailableEnglishVoices().then((voices) => {
      if (active) {
        setAvailableVoices(voices);
      }
    });
    return () => {
      active = false;
      voiceService.stop();
    };
  }, []);

  const handleToggleVoice = async (next: boolean) => {
    await setVoiceGuidanceEnabled(next);
    if (!next) {
      voiceService.stop();
    }
  };

  const handlePreviewVoice = () => {
    if (!speechCaps.supported) {
      Alert.alert(
        'Voice Unavailable',
        'Text-to-speech is not available on this device or browser.'
      );
      return;
    }
    voiceService.previewSample();
  };

  const handleSignOut = async () => {
    voiceService.stop();
    await logout();
  };

  const handleUpgradeGuest = async () => {
    voiceService.stop();
    if (typeof beginGuestUpgrade === 'function') {
      await beginGuestUpgrade('SignUp');
    }
  };

  const displayedVoices = showAllVoices ? availableVoices : availableVoices.slice(0, 5);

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
          <Text style={[styles.sectionTitle, { color: theme.colors.textSecondary }]}>
            APPEARANCE
          </Text>
          <View
            style={[
              styles.card,
              { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
            ]}
          >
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
                    <Text style={[styles.rowTitle, { color: theme.colors.text }]}>
                      {opt.label}
                    </Text>
                    <Text style={[styles.rowSub, { color: theme.colors.textSecondary }]}>
                      {opt.desc}
                    </Text>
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
                      <View
                        style={[styles.radioInner, { backgroundColor: theme.colors.primary }]}
                      />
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
          <View
            style={[
              styles.card,
              { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
            ]}
          >
            <View
              style={[
                styles.switchRow,
                { borderBottomWidth: 1, borderBottomColor: theme.colors.border },
              ]}
            >
              <View style={{ flex: 1, paddingRight: 12 }}>
                <Text style={[styles.rowTitle, { color: theme.colors.text }]}>
                  Spoken Journey Cues
                </Text>
                <Text style={[styles.rowSub, { color: theme.colors.textSecondary }]}>
                  Speak calm boarding, transfer, and alighting reminders during active journeys.
                </Text>
              </View>
              <Switch
                value={voiceGuidanceEnabled}
                onValueChange={handleToggleVoice}
                trackColor={{ false: theme.colors.borderStrong, true: theme.colors.primary }}
                accessibilityLabel="Toggle spoken journey cues"
              />
            </View>

            <View
              style={[
                styles.switchRow,
                { borderBottomWidth: 1, borderBottomColor: theme.colors.border },
              ]}
            >
              <View style={{ flex: 1, paddingRight: 12 }}>
                <Text style={[styles.rowTitle, { color: theme.colors.text }]}>
                  Vibration & Haptic Cues
                </Text>
                <Text style={[styles.rowSub, { color: theme.colors.textSecondary }]}>
                  Gentle vibration near approaching stops, walking turns, and off-route alerts on
                  supported phones.
                </Text>
              </View>
              <Switch
                value={vibrationAlertsEnabled}
                onValueChange={setVibrationAlertsEnabled}
                trackColor={{ false: theme.colors.borderStrong, true: theme.colors.primary }}
                accessibilityLabel="Toggle vibration and haptic navigation cues"
              />
            </View>

            <View
              style={[
                styles.controlBlock,
                { borderBottomWidth: 1, borderBottomColor: theme.colors.border },
              ]}
            >
              <Text style={[styles.rowTitle, { color: theme.colors.text }]}>
                Default Navigation View
              </Text>
              <Text style={[styles.rowSub, { color: theme.colors.textSecondary }]}>
                You can also switch between Standard, Audio-First, and Immersive during any trip.
              </Text>
              <View style={styles.voiceList}>
                {NAV_MODE_OPTIONS.map((opt) => {
                  const selected = navigationPresentationMode === opt.value;
                  return (
                    <TouchableOpacity
                      key={opt.value}
                      onPress={() => setNavigationPresentationMode(opt.value)}
                      accessibilityRole="radio"
                      accessibilityState={{ selected }}
                      style={[
                        styles.voiceOptionRow,
                        {
                          backgroundColor: selected
                            ? theme.colors.primarySoft
                            : theme.colors.surfaceSubtle,
                          borderColor: selected ? theme.colors.primary : theme.colors.border,
                        },
                      ]}
                    >
                      <View style={{ flex: 1 }}>
                        <Text
                          style={[
                            styles.voiceOptionName,
                            { color: selected ? theme.colors.primary : theme.colors.text },
                          ]}
                        >
                          {opt.label}
                        </Text>
                        <Text style={[styles.rowSub, { color: theme.colors.textSecondary }]}>
                          {opt.desc}
                        </Text>
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            {/* Speech Pace */}
            {speechCaps.supportsRate && (
              <View
                style={[
                  styles.controlBlock,
                  { borderBottomWidth: 1, borderBottomColor: theme.colors.border },
                ]}
              >
                <Text style={[styles.rowTitle, { color: theme.colors.text }]}>Speaking Pace</Text>
                <View style={styles.pillRow}>
                  {PACE_OPTIONS.map((opt) => {
                    const active = Math.abs(voiceRate - opt.value) < 0.04;
                    return (
                      <TouchableOpacity
                        key={opt.label}
                        onPress={() => setVoiceRate(opt.value)}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        style={[
                          styles.choiceChip,
                          {
                            backgroundColor: active
                              ? theme.colors.primary
                              : theme.colors.surfaceSubtle,
                            borderColor: active ? theme.colors.primary : theme.colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.choiceChipText,
                            { color: active ? theme.colors.textOnPrimary : theme.colors.text },
                          ]}
                        >
                          {opt.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            )}

            {/* Speech Level (rendered ONLY where platform genuinely supports utterance volume) */}
            {speechCaps.supportsVolume && (
              <View
                style={[
                  styles.controlBlock,
                  { borderBottomWidth: 1, borderBottomColor: theme.colors.border },
                ]}
              >
                <Text style={[styles.rowTitle, { color: theme.colors.text }]}>
                  Announcement Level
                </Text>
                {speechCaps.volumeNote && (
                  <Text style={[styles.rowSub, { color: theme.colors.textSecondary }]}>
                    {speechCaps.volumeNote}
                  </Text>
                )}
                <View style={styles.pillRow}>
                  {LEVEL_OPTIONS.map((opt) => {
                    const active = Math.abs(voiceVolume - opt.value) < 0.05;
                    return (
                      <TouchableOpacity
                        key={opt.label}
                        onPress={() => setVoiceVolume(opt.value)}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        style={[
                          styles.choiceChip,
                          {
                            backgroundColor: active
                              ? theme.colors.primary
                              : theme.colors.surfaceSubtle,
                            borderColor: active ? theme.colors.primary : theme.colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.choiceChipText,
                            { color: active ? theme.colors.textOnPrimary : theme.colors.text },
                          ]}
                        >
                          {opt.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            )}

            {/* Available English Voice Selection */}
            {speechCaps.supportsVoiceSelection && (
              <View
                style={[
                  styles.controlBlock,
                  { borderBottomWidth: 1, borderBottomColor: theme.colors.border },
                ]}
              >
                <Text style={[styles.rowTitle, { color: theme.colors.text }]}>
                  Navigation Voice
                </Text>
                <Text style={[styles.rowSub, { color: theme.colors.textSecondary }]}>
                  {availableVoices.length > 0
                    ? 'Choose an English voice available on this device, or let Rydr pick the clearest natural voice.'
                    : 'Using your device default English voice.'}
                </Text>
                <View style={styles.voiceList}>
                  <TouchableOpacity
                    onPress={() => setVoiceIdentifier(null)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: voiceIdentifier === null }}
                    style={[
                      styles.voiceOptionRow,
                      {
                        backgroundColor:
                          voiceIdentifier === null
                            ? theme.colors.primarySoft
                            : theme.colors.surfaceSubtle,
                        borderColor:
                          voiceIdentifier === null ? theme.colors.primary : theme.colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.voiceOptionName,
                        {
                          color:
                            voiceIdentifier === null ? theme.colors.primary : theme.colors.text,
                        },
                      ]}
                    >
                      Auto (Best Natural English)
                    </Text>
                    <Text style={[styles.voiceOptionLang, { color: theme.colors.textSecondary }]}>
                      Recommended
                    </Text>
                  </TouchableOpacity>

                  {displayedVoices.map((v) => {
                    const selected = voiceIdentifier === v.id;
                    return (
                      <TouchableOpacity
                        key={v.id}
                        onPress={() => setVoiceIdentifier(v.id)}
                        accessibilityRole="radio"
                        accessibilityState={{ selected }}
                        style={[
                          styles.voiceOptionRow,
                          {
                            backgroundColor: selected
                              ? theme.colors.primarySoft
                              : theme.colors.surfaceSubtle,
                            borderColor: selected ? theme.colors.primary : theme.colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.voiceOptionName,
                            { color: selected ? theme.colors.primary : theme.colors.text },
                          ]}
                          numberOfLines={1}
                        >
                          {v.name}
                        </Text>
                        <Text
                          style={[styles.voiceOptionLang, { color: theme.colors.textSecondary }]}
                        >
                          {v.language}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}

                  {availableVoices.length > 5 && (
                    <TouchableOpacity
                      onPress={() => setShowAllVoices((prev) => !prev)}
                      accessibilityRole="button"
                      style={styles.moreVoicesBtn}
                    >
                      <Text style={[styles.moreVoicesText, { color: theme.colors.primary }]}>
                        {showAllVoices
                          ? 'Show fewer voices'
                          : `Show all ${availableVoices.length} English voices`}
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>
              </View>
            )}

            {/* Preview & Stop Controls */}
            <View style={styles.previewRow}>
              <TouchableOpacity
                style={[styles.previewBtn, { backgroundColor: theme.colors.primary }]}
                onPress={handlePreviewVoice}
                accessibilityRole="button"
                accessibilityLabel="Preview navigation voice"
              >
                <Text style={[styles.previewBtnText, { color: theme.colors.textOnPrimary }]}>
                  Preview Voice
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.stopBtn, { borderColor: theme.colors.border }]}
                onPress={() => voiceService.stop()}
                accessibilityRole="button"
                accessibilityLabel="Stop voice preview"
              >
                <Text style={[styles.stopBtnText, { color: theme.colors.textSecondary }]}>
                  Stop
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>

        {/* Platform Audio & Background Limits */}
        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: theme.colors.textSecondary }]}>
            BACKGROUND & AUDIO GUIDANCE LIMITS
          </Text>
          <View
            style={[
              styles.card,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
                padding: 16,
                gap: 8,
              },
            ]}
          >
            <Text style={[styles.rowTitle, { color: theme.colors.text }]}>
              Foreground vs. Screen-Lock Behavior
            </Text>
            <Text style={[styles.rowSub, { color: theme.colors.textSecondary }]}>
              • Web Browser: Browser geolocation and spoken audio require keeping this tab open and
              awake.
            </Text>
            <Text style={[styles.rowSub, { color: theme.colors.textSecondary }]}>
              • Expo Go: Supports foreground voice cues and haptics; lock-screen background GPS and
              background audio depend on native OS builds.
            </Text>
            <Text style={[styles.rowSub, { color: theme.colors.textSecondary }]}>
              • Native Android & iOS Builds: Full background tracking requires granting "Always" or
              background location access and excluding Rydr from strict battery sleep.
            </Text>
          </View>
        </View>

        {/* Account */}
        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: theme.colors.textSecondary }]}>ACCOUNT</Text>
          <View
            style={[
              styles.card,
              { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
            ]}
          >
            <View
              style={[
                styles.infoRow,
                { borderBottomWidth: 1, borderBottomColor: theme.colors.border },
              ]}
            >
              <Text style={[styles.rowTitle, { color: theme.colors.text }]}>Signed In As</Text>
              <Text style={[styles.rowSub, { color: theme.colors.textSecondary }]}>
                {user?.is_guest ? 'Guest Commuter' : user?.email || user?.full_name || 'Rydr User'}
              </Text>
            </View>
            {user?.is_guest ? (
              <TouchableOpacity
                style={[
                  styles.actionRow,
                  { borderBottomWidth: 1, borderBottomColor: theme.colors.border },
                ]}
                onPress={handleUpgradeGuest}
                accessibilityRole="button"
                accessibilityLabel="Sign in or create account to sync saved places"
              >
                <Text style={[styles.actionLink, { color: theme.colors.primary }]}>
                  Sign In or Create Account
                </Text>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity
              style={styles.actionRow}
              onPress={handleSignOut}
              accessibilityRole="button"
              accessibilityLabel="Sign out of Rydr"
            >
              <Text style={[styles.actionLink, { color: theme.colors.error }]}>
                {user?.is_guest ? 'Exit Guest Session' : 'Sign Out'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* About Rydr */}
        <View
          style={[
            styles.aboutBox,
            { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
          ]}
        >
          <RydrLogo size="sm" showTagline />
          <Text style={[styles.aboutText, { color: theme.colors.textSecondary }]}>
            Rydr guides passengers step by step across Lagos State by Danfo, BRT, Keke Napep, and
            walking connections. Version {APP_CONFIG.APP_VERSION} ({APP_CONFIG.BUILD_NUMBER}).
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
  controlBlock: { padding: 16, gap: 10 },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choiceChip: {
    flexGrow: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
  },
  choiceChipText: { fontSize: 12, fontWeight: '700' },
  voiceList: { gap: 8, marginTop: 2 },
  voiceOptionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    gap: 10,
  },
  voiceOptionName: { flex: 1, fontSize: 13, fontWeight: '700' },
  voiceOptionLang: { fontSize: 11, fontWeight: '600' },
  moreVoicesBtn: { paddingVertical: 4, alignSelf: 'flex-start' },
  moreVoicesText: { fontSize: 12, fontWeight: '700' },
  previewRow: { flexDirection: 'row', padding: 14, gap: 10 },
  previewBtn: {
    flex: 2,
    minHeight: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewBtnText: { fontSize: 14, fontWeight: '800' },
  stopBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopBtnText: { fontSize: 14, fontWeight: '700' },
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
