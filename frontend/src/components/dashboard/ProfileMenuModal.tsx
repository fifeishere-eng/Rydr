import React, { useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Pressable,
} from 'react-native';
import { AppModal } from '../layout/AppModal';
import { useAppTheme } from '../ThemeProvider';
import { ThemeModePreference } from '../../constants/theme';
import { useAuthStore } from '../../store/useAuthStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { useProgressStore } from '../../store/useProgressStore';
import { RydrLogo } from '../brand/RydrLogo';

interface ProfileMenuModalProps {
  visible: boolean;
  onClose: () => void;
  onOpenSettings: () => void;
}

export function getUserAvatarInitials(
  fullName?: string | null,
  email?: string | null,
  isGuest?: boolean
): string {
  if (isGuest) return 'G';
  const cleaned = (fullName || '').trim();
  if (cleaned) {
    const parts = cleaned.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    }
    return cleaned.slice(0, 2).toUpperCase();
  }
  const cleanEmail = (email || '').trim();
  if (cleanEmail) {
    return cleanEmail[0].toUpperCase();
  }
  return 'R';
}

const THEME_OPTIONS: Array<{ value: ThemeModePreference; label: string }> = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
];

export const ProfileMenuModal: React.FC<ProfileMenuModalProps> = ({
  visible,
  onClose,
  onOpenSettings,
}) => {
  const { theme, themePreference, setThemePreference } = useAppTheme();
  const { user, logout, beginGuestUpgrade } = useAuthStore();
  const { voiceGuidanceEnabled } = useSettingsStore();
  const {
    completedTripsCount,
    mainlandAreas,
    islandAreas,
    badges,
    recentCompletedTrips,
    hydrateProgress,
  } = useProgressStore();

  useEffect(() => {
    if (visible) {
      hydrateProgress();
    }
  }, [visible, hydrateProgress]);

  const isGuest = !user || Boolean(user.is_guest);
  const initials = getUserAvatarInitials(user?.full_name, user?.email, isGuest);
  const unlockedCount = badges.filter((b) => b.unlocked).length;

  const handleOpenSettings = () => {
    onClose();
    onOpenSettings();
  };

  const handleSignOutOrSignIn = async () => {
    onClose();
    if (isGuest && typeof beginGuestUpgrade === 'function') {
      await beginGuestUpgrade('SignUp');
    } else {
      await logout();
    }
  };

  return (
    <AppModal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable
        style={[styles.backdrop, { backgroundColor: theme.colors.overlay }]}
        onPress={onClose}
      >
        <Pressable
          style={[
            styles.sheet,
            { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
          ]}
          onPress={(e) => e.stopPropagation()}
        >
          {/* Sheet Top Bar */}
          <View style={[styles.topRow, { borderBottomColor: theme.colors.border }]}>
            <RydrLogo size="sm" />
            <TouchableOpacity
              onPress={onClose}
              style={[styles.closeBtn, { backgroundColor: theme.colors.surfaceSubtle }]}
              accessibilityRole="button"
              accessibilityLabel="Close profile menu"
            >
              <Text style={[styles.closeText, { color: theme.colors.text }]}>✕</Text>
            </TouchableOpacity>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
          >
            {/* Account Identity Card (Honest Guest vs Authenticated) */}
            <View
              style={[
                styles.identityCard,
                { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
              ]}
            >
              <View
                style={[
                  styles.avatarLarge,
                  { backgroundColor: theme.colors.primarySoft, borderColor: theme.colors.primary },
                ]}
              >
                <Text style={[styles.avatarLargeText, { color: theme.colors.primary }]}>
                  {initials}
                </Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.identityName, { color: theme.colors.text }]} numberOfLines={1}>
                  {isGuest ? 'Guest session' : user?.full_name || 'Rydr commuter'}
                </Text>
                <Text
                  style={[styles.identitySub, { color: theme.colors.textSecondary }]}
                  numberOfLines={2}
                >
                  {isGuest
                    ? 'Using Rydr without an account. Saved places and milestones stay on this device.'
                    : user?.email || 'Signed in with Rydr'}
                </Text>
              </View>
            </View>

            {/* Quick Theme Switcher */}
            <View style={styles.sectionBlock}>
              <Text style={[styles.sectionLabel, { color: theme.colors.textSecondary }]}>
                APPEARANCE
              </Text>
              <View
                style={[
                  styles.segmentedWrap,
                  { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
                ]}
              >
                {THEME_OPTIONS.map((opt) => {
                  const active = themePreference === opt.value;
                  return (
                    <TouchableOpacity
                      key={opt.value}
                      onPress={() => setThemePreference(opt.value)}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: active }}
                      accessibilityLabel={`Switch theme to ${opt.label}`}
                      style={[
                        styles.segmentBtn,
                        active && {
                          backgroundColor: theme.colors.surface,
                          borderColor: theme.colors.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.segmentText,
                          { color: active ? theme.colors.primary : theme.colors.textSecondary },
                        ]}
                      >
                        {opt.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            {/* Lagos Journey Progress & Badges (100% Real Completed Trips Only) */}
            <View style={styles.sectionBlock}>
              <View style={styles.sectionTitleRow}>
                <Text style={[styles.sectionLabel, { color: theme.colors.textSecondary }]}>
                  LAGOS JOURNEY MILESTONES
                </Text>
                <Text style={[styles.badgeSummaryCount, { color: theme.colors.primary }]}>
                  {unlockedCount}/{badges.length} unlocked
                </Text>
              </View>

              <View
                style={[
                  styles.statsGrid,
                  { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
                ]}
              >
                <View style={styles.statItem}>
                  <Text style={[styles.statVal, { color: theme.colors.text }]}>
                    {completedTripsCount}
                  </Text>
                  <Text style={[styles.statLbl, { color: theme.colors.textSecondary }]}>
                    Trips
                  </Text>
                </View>
                <View style={[styles.statDivider, { backgroundColor: theme.colors.border }]} />
                <View style={styles.statItem}>
                  <Text style={[styles.statVal, { color: theme.colors.text }]}>
                    {mainlandAreas.length}
                  </Text>
                  <Text style={[styles.statLbl, { color: theme.colors.textSecondary }]}>
                    Mainland
                  </Text>
                </View>
                <View style={[styles.statDivider, { backgroundColor: theme.colors.border }]} />
                <View style={styles.statItem}>
                  <Text style={[styles.statVal, { color: theme.colors.text }]}>
                    {islandAreas.length}
                  </Text>
                  <Text style={[styles.statLbl, { color: theme.colors.textSecondary }]}>
                    Island
                  </Text>
                </View>
              </View>

              <View style={styles.badgesGrid}>
                {badges.map((badge) => {
                  const accentColor =
                    badge.accent === 'secondary'
                      ? theme.colors.secondary
                      : badge.accent === 'info'
                        ? theme.colors.info
                        : theme.colors.primary;
                  const accentSoft =
                    badge.accent === 'secondary'
                      ? theme.colors.secondarySoft
                      : badge.accent === 'info'
                        ? theme.colors.infoSoft
                        : theme.colors.primarySoft;

                  return (
                    <View
                      key={badge.id}
                      style={[
                        styles.badgeCard,
                        {
                          backgroundColor: badge.unlocked
                            ? theme.colors.surface
                            : theme.colors.surfaceSubtle,
                          borderColor: badge.unlocked ? accentColor : theme.colors.border,
                          opacity: badge.unlocked ? 1 : 0.78,
                        },
                      ]}
                    >
                      <View style={styles.badgeTop}>
                        <View
                          style={[
                            styles.badgeTag,
                            {
                              backgroundColor: badge.unlocked
                                ? accentSoft
                                : theme.colors.background,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.badgeTagText,
                              {
                                color: badge.unlocked ? accentColor : theme.colors.textMuted,
                              },
                            ]}
                          >
                            {badge.unlocked ? `✓ ${badge.tag}` : badge.tag}
                          </Text>
                        </View>
                        <Text
                          style={[
                            styles.badgeProgress,
                            { color: badge.unlocked ? accentColor : theme.colors.textMuted },
                          ]}
                        >
                          {badge.current}/{badge.target}
                        </Text>
                      </View>
                      <Text
                        style={[styles.badgeTitle, { color: theme.colors.text }]}
                        numberOfLines={1}
                      >
                        {badge.title}
                      </Text>
                      <Text
                        style={[styles.badgeDesc, { color: theme.colors.textSecondary }]}
                        numberOfLines={2}
                      >
                        {badge.description}
                      </Text>
                    </View>
                  );
                })}
              </View>

              {recentCompletedTrips.length > 0 ? (
                <View
                  style={[
                    styles.recentTripsCard,
                    { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
                  ]}
                >
                  <Text style={[styles.recentTripsHeading, { color: theme.colors.textSecondary }]}>
                    Recent completed trips
                  </Text>
                  {recentCompletedTrips.slice(0, 3).map((trip) => (
                    <View key={trip.journeyId} style={styles.recentTripRow}>
                      <Text
                        style={[styles.recentTripRoute, { color: theme.colors.text }]}
                        numberOfLines={1}
                      >
                        {trip.originName} → {trip.destinationName}
                      </Text>
                      <Text style={[styles.recentTripMeta, { color: theme.colors.textMuted }]}>
                        {trip.areasVisited.slice(0, 2).join(' · ') || 'Lagos trip'}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : (
                <Text style={[styles.honestZeroNote, { color: theme.colors.textMuted }]}>
                  Milestones unlock automatically as you complete guided trips in Rydr.
                </Text>
              )}
            </View>

            {/* Navigation & Account Actions */}
            <View
              style={[
                styles.menuCard,
                { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
              ]}
            >
              <TouchableOpacity
                onPress={handleOpenSettings}
                style={[styles.menuRow, { borderBottomWidth: 1, borderBottomColor: theme.colors.border }]}
                accessibilityRole="button"
                accessibilityLabel="Open Settings and Voice Accessibility"
              >
                <View style={{ flex: 1 }}>
                  <Text style={[styles.menuTitle, { color: theme.colors.text }]}>
                    Settings & Accessibility
                  </Text>
                  <Text style={[styles.menuSub, { color: theme.colors.textSecondary }]}>
                    Voice guidance ({voiceGuidanceEnabled ? 'On' : 'Muted'}), speaking pace, and
                    appearance
                  </Text>
                </View>
                <Text style={[styles.menuChevron, { color: theme.colors.textMuted }]}>›</Text>
              </TouchableOpacity>

              <TouchableOpacity
                onPress={handleSignOutOrSignIn}
                style={styles.menuRow}
                accessibilityRole="button"
                accessibilityLabel={isGuest ? 'Sign in or create account' : 'Sign out'}
              >
                <View style={{ flex: 1 }}>
                  <Text
                    style={[
                      styles.menuTitle,
                      { color: isGuest ? theme.colors.primary : theme.colors.error },
                    ]}
                  >
                    {isGuest ? 'Sign in or create account' : 'Sign out'}
                  </Text>
                  <Text style={[styles.menuSub, { color: theme.colors.textSecondary }]}>
                    {isGuest
                      ? 'Sync saved places across devices'
                      : 'Return to the welcome screen'}
                  </Text>
                </View>
                <Text style={[styles.menuChevron, { color: theme.colors.textMuted }]}>›</Text>
              </TouchableOpacity>
            </View>
          </ScrollView>
        </Pressable>
      </Pressable>
    </AppModal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    maxHeight: '90%',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    overflow: 'hidden',
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeText: { fontSize: 15, fontWeight: '700' },
  scroll: { flexGrow: 0 },
  scrollContent: { padding: 18, gap: 18, paddingBottom: 28 },
  identityCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    gap: 12,
  },
  avatarLarge: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarLargeText: { fontSize: 17, fontWeight: '800' },
  identityName: { fontSize: 16, fontWeight: '800' },
  identitySub: { fontSize: 12, lineHeight: 17, marginTop: 2 },
  sectionBlock: { gap: 10 },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionLabel: { fontSize: 11, fontWeight: '800', letterSpacing: 0.7 },
  badgeSummaryCount: { fontSize: 12, fontWeight: '800' },
  segmentedWrap: {
    flexDirection: 'row',
    padding: 4,
    borderRadius: 12,
    borderWidth: 1,
    gap: 4,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: 'transparent',
    alignItems: 'center',
  },
  segmentText: { fontSize: 13, fontWeight: '700' },
  statsGrid: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: 1,
  },
  statItem: { flex: 1, alignItems: 'center', gap: 2 },
  statVal: { fontSize: 20, fontWeight: '800' },
  statLbl: { fontSize: 11, fontWeight: '600' },
  statDivider: { width: 1, height: 28 },
  badgesGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  badgeCard: {
    width: '48.5%',
    padding: 11,
    borderRadius: 13,
    borderWidth: 1,
    gap: 4,
  },
  badgeTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  badgeTag: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  badgeTagText: { fontSize: 10, fontWeight: '800', letterSpacing: 0.4 },
  badgeProgress: { fontSize: 11, fontWeight: '700' },
  badgeTitle: { fontSize: 13, fontWeight: '800', marginTop: 2 },
  badgeDesc: { fontSize: 11, lineHeight: 15 },
  recentTripsCard: {
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    gap: 8,
  },
  recentTripsHeading: { fontSize: 11, fontWeight: '800', textTransform: 'uppercase' },
  recentTripRow: { gap: 1 },
  recentTripRoute: { fontSize: 13, fontWeight: '700' },
  recentTripMeta: { fontSize: 11 },
  honestZeroNote: { fontSize: 12, lineHeight: 17 },
  menuCard: {
    borderRadius: 15,
    borderWidth: 1,
    overflow: 'hidden',
  },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 13,
    gap: 10,
  },
  menuTitle: { fontSize: 14, fontWeight: '700' },
  menuSub: { fontSize: 12, marginTop: 2, lineHeight: 17 },
  menuChevron: { fontSize: 20, fontWeight: '600' },
});
