import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Share,
  Platform,
  SafeAreaView,
} from 'react-native';
import { AppModal } from '../layout/AppModal';
import { useAppTheme } from '../ThemeProvider';
import {
  buildTrustedJourneyShareMessage,
  formatShareTimestamp,
  SAFETY_GUIDANCE_ITEMS,
  TrustedShareSession,
} from '../../utils/safetySharing';

export interface SafetyAndShareModalProps {
  visible: boolean;
  originName: string;
  destinationName: string;
  currentStageTitle: string;
  currentModeLabel?: string | null;
  boardingOrAlightingStop?: string | null;
  passengerCoords: {
    latitude: number;
    longitude: number;
    accuracy?: number | null;
  } | null;
  shareSession: TrustedShareSession;
  onUpdateShareSession: (next: TrustedShareSession) => void;
  onStopSharing: () => void;
  onClose: () => void;
}

export const SafetyAndShareModal: React.FC<SafetyAndShareModalProps> = ({
  visible,
  originName,
  destinationName,
  currentStageTitle,
  currentModeLabel,
  boardingOrAlightingStop,
  passengerCoords,
  shareSession,
  onUpdateShareSession,
  onStopSharing,
  onClose,
}) => {
  const { theme } = useAppTheme();
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);

  useEffect(() => {
    if (visible) {
      setFeedbackMessage(null);
    }
  }, [visible]);

  const handleShareSnapshot = async () => {
    const nowIso = new Date().toISOString();
    const message = buildTrustedJourneyShareMessage({
      originName,
      destinationName,
      currentStageTitle,
      currentModeLabel,
      boardingOrAlightingStop,
      passengerCoords,
      timestampIso: nowIso,
    });

    const nextSession: TrustedShareSession = {
      isActive: true,
      startedAtIso: shareSession.startedAtIso || nowIso,
      lastSharedAtIso: nowIso,
      lastSharedMessage: message,
      lastSharedCoords: passengerCoords
        ? {
            latitude: passengerCoords.latitude,
            longitude: passengerCoords.longitude,
            accuracy: passengerCoords.accuracy ?? null,
            capturedAtIso: nowIso,
          }
        : null,
    };

    try {
      if (Platform.OS === 'web') {
        const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
        if (nav && typeof nav.share === 'function') {
          await nav.share({
            title: `Rydr trip to ${destinationName}`,
            text: message,
          });
          setFeedbackMessage('Trip snapshot shared using your browser share sheet.');
        } else if (nav?.clipboard && typeof nav.clipboard.writeText === 'function') {
          await nav.clipboard.writeText(message);
          setFeedbackMessage('Trip snapshot copied to your clipboard. Paste it into WhatsApp or SMS for your trusted contact.');
        } else {
          setFeedbackMessage('Trip snapshot prepared below. Copy it to share with your trusted contact.');
        }
      } else {
        await Share.share({
          message,
          title: `Rydr trip to ${destinationName}`,
        });
        setFeedbackMessage('Trip snapshot sent to your share menu.');
      }
      onUpdateShareSession(nextSession);
    } catch (err: any) {
      // User cancelling native or browser share sheet shouldn't activate sharing silently
      if (
        err?.name === 'AbortError' ||
        /cancel|dismiss|abort/i.test(String(err?.message || ''))
      ) {
        setFeedbackMessage('Share cancelled — nothing was sent.');
        return;
      }
      // If browser share failed/blocked, try clipboard fallback cleanly
      try {
        const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
        if (nav?.clipboard && typeof nav.clipboard.writeText === 'function') {
          await nav.clipboard.writeText(message);
          setFeedbackMessage('Trip snapshot copied to your clipboard so you can paste it to a trusted contact.');
          onUpdateShareSession(nextSession);
          return;
        }
      } catch {
        // ignore clipboard failure
      }
      onUpdateShareSession(nextSession);
      setFeedbackMessage('Trip snapshot prepared below for manual copy.');
    }
  };

  const handleStop = () => {
    onStopSharing();
    setFeedbackMessage('Trip sharing ended on this device.');
  };

  return (
    <AppModal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={[styles.backdrop, { backgroundColor: theme.colors.overlay }]}>
        <SafeAreaView
          style={[
            styles.sheet,
            { backgroundColor: theme.colors.background, borderColor: theme.colors.border },
          ]}
        >
          <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.headerTitle, { color: theme.colors.text }]}>
                Safety & Trusted Share
              </Text>
              <Text style={[styles.headerSub, { color: theme.colors.textSecondary }]}>
                Share a trip update only when you choose to
              </Text>
            </View>
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeBtn}
              accessibilityRole="button"
              accessibilityLabel="Close safety and trip sharing dialog"
            >
              <Text style={[styles.closeText, { color: theme.colors.primary }]}>Done</Text>
            </TouchableOpacity>
          </View>

          <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            {/* Opt-In Trusted Journey Share */}
            <View
              style={[
                styles.card,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: shareSession.isActive ? theme.colors.primary : theme.colors.border,
                },
              ]}
            >
              <View style={styles.cardTopRow}>
                <Text style={[styles.cardTitle, { color: theme.colors.text }]}>
                  Trusted Journey Share
                </Text>
                <View
                  style={[
                    styles.statusChip,
                    {
                      backgroundColor: shareSession.isActive
                        ? theme.colors.primarySoft
                        : theme.colors.surfaceSubtle,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.statusChipText,
                      {
                        color: shareSession.isActive
                          ? theme.colors.primary
                          : theme.colors.textSecondary,
                      },
                    ]}
                  >
                    {shareSession.isActive ? 'ACTIVE' : 'OFF'}
                  </Text>
                </View>
              </View>

              <Text style={[styles.cardDesc, { color: theme.colors.textSecondary }]}>
                Generates a clear summary with your route, current step, and last known device GPS
                point for WhatsApp, SMS, or Messages. Nothing is shared automatically in the
                background.
              </Text>

              {shareSession.isActive && shareSession.lastSharedAtIso && (
                <View
                  style={[styles.activeInfoBox, { backgroundColor: theme.colors.primarySoft }]}
                >
                  <Text style={[styles.activeInfoText, { color: theme.colors.primary }]}>
                    Snapshot active (last prepared at{' '}
                    {formatShareTimestamp(shareSession.lastSharedAtIso)}). Tap Update Snapshot after
                    boarding or changing vehicles to send fresh coordinates.
                  </Text>
                </View>
              )}

              {feedbackMessage && (
                <View
                  style={[styles.feedbackBox, { backgroundColor: theme.colors.surfaceSubtle }]}
                >
                  <Text style={[styles.feedbackText, { color: theme.colors.text }]}>
                    {feedbackMessage}
                  </Text>
                </View>
              )}

              <View style={styles.shareActions}>
                <TouchableOpacity
                  onPress={handleShareSnapshot}
                  style={[styles.primaryShareBtn, { backgroundColor: theme.colors.primary }]}
                  accessibilityRole="button"
                  accessibilityLabel={
                    shareSession.isActive
                      ? 'Share updated trip snapshot'
                      : 'Share trip snapshot with trusted contact'
                  }
                >
                  <Text style={[styles.primaryShareText, { color: theme.colors.textOnPrimary }]}>
                    {shareSession.isActive
                      ? 'Send Updated Trip Snapshot'
                      : 'Share Trip Snapshot'}
                  </Text>
                </TouchableOpacity>

                {shareSession.isActive && (
                  <TouchableOpacity
                    onPress={handleStop}
                    style={[styles.stopShareBtn, { borderColor: theme.colors.error }]}
                    accessibilityRole="button"
                    accessibilityLabel="End trip sharing"
                  >
                    <Text style={[styles.stopShareText, { color: theme.colors.error }]}>
                      End Sharing
                    </Text>
                  </TouchableOpacity>
                )}
              </View>

              {shareSession.lastSharedMessage && (
                <View
                  style={[
                    styles.previewBox,
                    { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
                  ]}
                >
                  <Text style={[styles.previewLabel, { color: theme.colors.textMuted }]}>
                    LAST PREPARED MESSAGE
                  </Text>
                  <Text selectable style={[styles.previewBody, { color: theme.colors.textSecondary }]}>
                    {shareSession.lastSharedMessage}
                  </Text>
                </View>
              )}
            </View>

            {/* Commuter Safety Guidance & Honest Limits */}
            <Text style={[styles.sectionTitle, { color: theme.colors.textSecondary }]}>
              PASSENGER SAFETY GUIDANCE
            </Text>
            <View
              style={[
                styles.card,
                { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
              ]}
            >
              {SAFETY_GUIDANCE_ITEMS.map((item, idx) => (
                <View
                  key={item.id}
                  style={[
                    styles.guidanceRow,
                    idx < SAFETY_GUIDANCE_ITEMS.length - 1 && {
                      borderBottomWidth: 1,
                      borderBottomColor: theme.colors.border,
                    },
                  ]}
                >
                  <Text style={[styles.guidanceTitle, { color: theme.colors.text }]}>
                    {item.title}
                  </Text>
                  <Text style={[styles.guidanceDetail, { color: theme.colors.textSecondary }]}>
                    {item.detail}
                  </Text>
                </View>
              ))}
            </View>
          </ScrollView>
        </SafeAreaView>
      </View>
    </AppModal>
  );
};

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', paddingTop: 28 },
  sheet: {
    flex: 1,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: 1,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  headerTitle: { fontSize: 18, fontWeight: '800' },
  headerSub: { fontSize: 12, marginTop: 2 },
  closeBtn: { minHeight: 40, minWidth: 52, justifyContent: 'center', alignItems: 'flex-end' },
  closeText: { fontSize: 15, fontWeight: '800' },
  content: { padding: 16, paddingBottom: 36, gap: 14 },
  card: { borderRadius: 16, borderWidth: 1, padding: 16, gap: 12 },
  cardTopRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  cardTitle: { fontSize: 16, fontWeight: '800' },
  statusChip: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  statusChipText: { fontSize: 11, fontWeight: '800', letterSpacing: 0.4 },
  cardDesc: { fontSize: 13, lineHeight: 19 },
  activeInfoBox: { padding: 11, borderRadius: 10 },
  activeInfoText: { fontSize: 12, fontWeight: '700', lineHeight: 17 },
  feedbackBox: { padding: 10, borderRadius: 10 },
  feedbackText: { fontSize: 12, fontWeight: '600', lineHeight: 17 },
  shareActions: { gap: 8 },
  primaryShareBtn: {
    minHeight: 48,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  primaryShareText: { fontSize: 14, fontWeight: '800' },
  stopShareBtn: {
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1.5,
    justifyContent: 'center',
    alignItems: 'center',
  },
  stopShareText: { fontSize: 14, fontWeight: '800' },
  previewBox: { padding: 12, borderRadius: 10, borderWidth: 1, gap: 6 },
  previewLabel: { fontSize: 10, fontWeight: '800', letterSpacing: 0.6 },
  previewBody: { fontSize: 12, lineHeight: 17 },
  sectionTitle: { fontSize: 11, fontWeight: '800', letterSpacing: 0.8, paddingHorizontal: 4 },
  guidanceRow: { paddingVertical: 10, gap: 4 },
  guidanceTitle: { fontSize: 14, fontWeight: '700' },
  guidanceDetail: { fontSize: 12, lineHeight: 18 },
});
