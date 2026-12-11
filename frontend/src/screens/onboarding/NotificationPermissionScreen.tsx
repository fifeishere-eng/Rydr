import React, { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  SafeAreaView,
  ScrollView,
  ActivityIndicator,
} from 'react-native';
import * as Notifications from 'expo-notifications';
import { useNavigation } from '@react-navigation/native';
import { useAppTheme } from '../../components/ThemeProvider';
import { RydrLogo } from '../../components/brand/RydrLogo';

const SAMPLE_ALERTS = [
  {
    tag: 'APPROACHING STOP',
    title: 'Approaching CMS Terminal',
    body: 'Prepare to alight — your Lekki transfer is next.',
    accent: 'secondary' as const,
  },
  {
    tag: 'NEXT WALK',
    title: 'Walk to Lekki Phase 1 Gate',
    body: 'Turn left onto Admiralty Way for your final 6-minute walk.',
    accent: 'primary' as const,
  },
];

export const NotificationPermissionScreen = () => {
  const navigation = useNavigation<any>();
  const { theme } = useAppTheme();
  const [isLoading, setIsLoading] = useState(false);

  const requestPermission = async () => {
    setIsLoading(true);
    try {
      await Notifications.requestPermissionsAsync();
      navigation.navigate('Ready');
    } catch {
      navigation.navigate('Ready');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <View style={styles.topBar}>
        <RydrLogo size="sm" />
        <View style={styles.progressPills}>
          <View style={[styles.pillDone, { backgroundColor: theme.colors.primary }]} />
          <View style={[styles.pillDone, { backgroundColor: theme.colors.primary }]} />
          <View style={[styles.pillActive, { backgroundColor: theme.colors.primary }]} />
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <Text style={[styles.stepTag, { color: theme.colors.primary }]}>STEP 3 OF 3</Text>
        <Text style={[styles.title, { color: theme.colors.text }]}>Timely stop reminders</Text>
        <Text style={[styles.subtitle, { color: theme.colors.textSecondary }]}>
          Get calm alerts based on your own trip progress when it is almost time to alight, transfer,
          or start your final walk.
        </Text>

        <View style={styles.alertStack}>
          {SAMPLE_ALERTS.map((item) => {
            const pillBg =
              item.accent === 'secondary' ? theme.colors.secondarySoft : theme.colors.primarySoft;
            const pillColor =
              item.accent === 'secondary' ? theme.colors.secondary : theme.colors.primary;
            return (
              <View
                key={item.title}
                style={[
                  styles.alertCard,
                  { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                  theme.shadows.sm,
                ]}
              >
                <View style={styles.alertHeader}>
                  <View style={[styles.alertBadge, { backgroundColor: pillBg }]}>
                    <Text style={[styles.alertTag, { color: pillColor }]}>{item.tag}</Text>
                  </View>
                  <Text style={[styles.alertTime, { color: theme.colors.textMuted }]}>Rydr</Text>
                </View>
                <Text style={[styles.alertTitle, { color: theme.colors.text }]}>{item.title}</Text>
                <Text style={[styles.alertBody, { color: theme.colors.textSecondary }]}>
                  {item.body}
                </Text>
              </View>
            );
          })}
        </View>

        <Text style={[styles.noteText, { color: theme.colors.textMuted }]}>
          No marketing spam — alerts only fire during an active journey you start.
        </Text>
      </ScrollView>

      <View
        style={[
          styles.footer,
          { backgroundColor: theme.colors.background, borderTopColor: theme.colors.border },
        ]}
      >
        <TouchableOpacity
          style={[styles.button, { backgroundColor: theme.colors.primary }]}
          onPress={requestPermission}
          disabled={isLoading}
          accessibilityRole="button"
          accessibilityLabel="Allow notifications"
        >
          {isLoading ? (
            <ActivityIndicator color={theme.colors.textOnPrimary} />
          ) : (
            <Text style={[styles.primaryText, { color: theme.colors.textOnPrimary }]}>
              Allow notifications
            </Text>
          )}
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.skipBtn}
          onPress={() => navigation.navigate('Ready')}
          accessibilityRole="button"
          accessibilityLabel="Skip notifications for now"
        >
          <Text style={[styles.skipText, { color: theme.colors.textSecondary }]}>Maybe later</Text>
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
  pillDone: { width: 12, height: 6, borderRadius: 3 },
  pillActive: { width: 22, height: 6, borderRadius: 3 },
  content: { paddingHorizontal: 22, paddingTop: 12, paddingBottom: 20 },
  stepTag: { fontSize: 11, fontWeight: '800', letterSpacing: 0.8, marginBottom: 6 },
  title: { fontSize: 25, fontWeight: '800', lineHeight: 31, letterSpacing: -0.5, marginBottom: 8 },
  subtitle: { fontSize: 14.5, lineHeight: 21, marginBottom: 20 },
  alertStack: { gap: 12, marginBottom: 14 },
  alertCard: { padding: 15, borderRadius: 16, borderWidth: 1 },
  alertHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  alertBadge: { paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999 },
  alertTag: { fontSize: 10.5, fontWeight: '800', letterSpacing: 0.5 },
  alertTime: { fontSize: 11.5, fontWeight: '600' },
  alertTitle: { fontSize: 15, fontWeight: '800', marginBottom: 3 },
  alertBody: { fontSize: 13.5, lineHeight: 19 },
  noteText: { fontSize: 12.5, lineHeight: 18 },
  footer: {
    paddingHorizontal: 22,
    paddingTop: 12,
    paddingBottom: 18,
    borderTopWidth: 1,
    gap: 6,
  },
  button: { minHeight: 50, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  primaryText: { fontSize: 15.5, fontWeight: '800' },
  skipBtn: { minHeight: 40, alignItems: 'center', justifyContent: 'center' },
  skipText: { fontSize: 14, fontWeight: '600' },
});
