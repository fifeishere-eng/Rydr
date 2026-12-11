import React, { useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Pressable,
} from 'react-native';
import { AppModal } from '../layout/AppModal';
import { useAppTheme } from '../ThemeProvider';
import { DepartureTimeMode } from '../../types/routing';
import {
  buildLagosDate,
  createLagosDateAtTime,
  formatClock12h,
  formatLagosDateLabel,
  getLagosClockParts,
  isOutsidePrimaryLagosServiceHours,
} from '../../utils/departureTime';

export interface DepartureTimeSelection {
  mode: DepartureTimeMode;
  date: Date;
}

interface DepartureTimeModalProps {
  visible: boolean;
  mode: DepartureTimeMode;
  selectedDate: Date;
  onClose: () => void;
  onApply: (selection: DepartureTimeSelection) => void;
}

const QUICK_TIME_PRESETS: Array<{ label: string; hour24: number; minute: number }> = [
  { label: '7:30 AM', hour24: 7, minute: 30 },
  { label: '10:00 AM', hour24: 10, minute: 0 },
  { label: '1:00 PM', hour24: 13, minute: 0 },
  { label: '5:30 PM', hour24: 17, minute: 30 },
];

const MINUTE_OPTIONS = [0, 15, 30, 45];

export const DepartureTimeModal: React.FC<DepartureTimeModalProps> = ({
  visible,
  mode,
  selectedDate,
  onClose,
  onApply,
}) => {
  const { theme } = useAppTheme();

  const [draftMode, setDraftMode] = useState<DepartureTimeMode>(mode);
  const [dayOffset, setDayOffset] = useState<number>(0);
  const [hour24, setHour24] = useState<number>(10);
  const [minute, setMinute] = useState<number>(0);

  // Sync modal draft whenever opened
  useEffect(() => {
    if (!visible) return;
    setDraftMode(mode);
    const now = getLagosClockParts(new Date());
    const sel = getLagosClockParts(selectedDate);
    const nowMid = Date.UTC(now.year, now.month - 1, now.day);
    const selMid = Date.UTC(sel.year, sel.month - 1, sel.day);
    const diffDays = Math.max(0, Math.min(30, Math.round((selMid - nowMid) / 86400000)));
    setDayOffset(mode === 'datetime' ? diffDays : 0);
    setHour24(sel.hour);
    setMinute(sel.minute);
  }, [visible, mode, selectedDate]);

  const dateChoices = useMemo(() => {
    const now = new Date();
    return Array.from({ length: 7 }, (_, idx) => {
      const sample = createLagosDateAtTime(10, 0, idx, now);
      return {
        offset: idx,
        label: formatLagosDateLabel(sample, now),
      };
    });
  }, [visible]);

  const previewDate = useMemo(() => {
    if (draftMode === 'now') {
      return new Date();
    }
    const effectiveOffset = draftMode === 'datetime' ? dayOffset : 0;
    const base = getLagosClockParts(new Date());
    const targetDay = new Date(Date.UTC(base.year, base.month - 1, base.day + effectiveOffset));
    return buildLagosDate(
      targetDay.getUTCFullYear(),
      targetDay.getUTCMonth() + 1,
      targetDay.getUTCDate(),
      hour24,
      minute
    );
  }, [draftMode, dayOffset, hour24, minute]);

  const isOffHours = useMemo(
    () => draftMode !== 'now' && isOutsidePrimaryLagosServiceHours(previewDate),
    [draftMode, previewDate]
  );

  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  const isPm = hour24 >= 12;

  const adjustHour = (delta: number) => {
    setHour24((prev) => (prev + delta + 24) % 24);
  };

  const adjustMinute = (delta: number) => {
    setMinute((prev) => {
      const next = prev + delta;
      if (next >= 60) {
        setHour24((h) => (h + 1) % 24);
        return next - 60;
      }
      if (next < 0) {
        setHour24((h) => (h + 23) % 24);
        return next + 60;
      }
      return next;
    });
  };

  const setMeridiem = (pm: boolean) => {
    setHour24((prev) => {
      const h12 = prev % 12;
      return pm ? h12 + 12 : h12;
    });
  };

  const handleApply = () => {
    if (draftMode === 'now') {
      onApply({ mode: 'now', date: new Date() });
      return;
    }
    onApply({ mode: draftMode, date: previewDate });
  };

  return (
    <AppModal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable
          style={[
            styles.dialog,
            { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
          ]}
          onPress={(e) => e.stopPropagation()}
        >
          <View style={styles.headerRow}>
            <View>
              <Text style={[styles.title, { color: theme.colors.text }]}>Departure Time</Text>
              <Text style={[styles.subtitle, { color: theme.colors.textSecondary }]}>
                Lagos local time (WAT · UTC+1)
              </Text>
            </View>
            <TouchableOpacity
              onPress={onClose}
              style={[styles.closeBtn, { backgroundColor: theme.colors.surfaceSubtle }]}
              accessibilityRole="button"
              accessibilityLabel="Close departure time picker"
            >
              <Text style={[styles.closeText, { color: theme.colors.text }]}>✕</Text>
            </TouchableOpacity>
          </View>

          {/* 3-Mode Tabs: Depart Now | Select Time | Date & Time */}
          <View
            style={[
              styles.modeTabs,
              { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
            ]}
          >
            {(
              [
                { key: 'now', label: 'Depart Now' },
                { key: 'time', label: 'Select Time' },
                { key: 'datetime', label: 'Date & Time' },
              ] as Array<{ key: DepartureTimeMode; label: string }>
            ).map((tab) => {
              const active = draftMode === tab.key;
              return (
                <TouchableOpacity
                  key={tab.key}
                  onPress={() => setDraftMode(tab.key)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  style={[
                    styles.modeTab,
                    active && { backgroundColor: theme.colors.primary },
                  ]}
                >
                  <Text
                    style={[
                      styles.modeTabText,
                      { color: active ? theme.colors.textOnPrimary : theme.colors.textSecondary },
                    ]}
                  >
                    {tab.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {draftMode === 'now' ? (
            <View
              style={[
                styles.nowBox,
                { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
              ]}
            >
              <Text style={[styles.nowHeadline, { color: theme.colors.text }]}>
                Leave immediately
              </Text>
              <Text style={[styles.nowBody, { color: theme.colors.textSecondary }]}>
                Rydr will search live Lagos routes departing right now ({formatClock12h(
                  getLagosClockParts(new Date()).hour,
                  getLagosClockParts(new Date()).minute
                )}{' '}
                WAT).
              </Text>
            </View>
          ) : (
            <View style={styles.pickerContent}>
              {/* Date selector shown for Date & Time mode */}
              {draftMode === 'datetime' && (
                <View style={styles.sectionBlock}>
                  <View style={styles.sectionHeaderRow}>
                    <Text style={[styles.sectionLabel, { color: theme.colors.textSecondary }]}>
                      DEPARTURE DATE
                    </Text>
                    <View style={styles.dayStepperRow}>
                      <TouchableOpacity
                        onPress={() => setDayOffset((d) => Math.max(0, d - 1))}
                        disabled={dayOffset === 0}
                        style={[
                          styles.miniStepBtn,
                          {
                            borderColor: theme.colors.border,
                            opacity: dayOffset === 0 ? 0.4 : 1,
                          },
                        ]}
                        accessibilityRole="button"
                        accessibilityLabel="Previous day"
                      >
                        <Text style={[styles.miniStepText, { color: theme.colors.text }]}>‹</Text>
                      </TouchableOpacity>
                      <Text style={[styles.daySummary, { color: theme.colors.text }]}>
                        {formatLagosDateLabel(previewDate)}
                      </Text>
                      <TouchableOpacity
                        onPress={() => setDayOffset((d) => Math.min(30, d + 1))}
                        style={[styles.miniStepBtn, { borderColor: theme.colors.border }]}
                        accessibilityRole="button"
                        accessibilityLabel="Next day"
                      >
                        <Text style={[styles.miniStepText, { color: theme.colors.text }]}>›</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.chipsRow}
                  >
                    {dateChoices.map((choice) => {
                      const active = dayOffset === choice.offset;
                      return (
                        <TouchableOpacity
                          key={choice.offset}
                          onPress={() => setDayOffset(choice.offset)}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          style={[
                            styles.chip,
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
                              styles.chipText,
                              { color: active ? theme.colors.textOnPrimary : theme.colors.text },
                            ]}
                          >
                            {choice.label}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                </View>
              )}

              {/* Quick Commuter Presets */}
              <View style={styles.sectionBlock}>
                <Text style={[styles.sectionLabel, { color: theme.colors.textSecondary }]}>
                  QUICK TIMES
                </Text>
                <View style={styles.presetsGrid}>
                  {QUICK_TIME_PRESETS.map((preset) => {
                    const active = hour24 === preset.hour24 && minute === preset.minute;
                    return (
                      <TouchableOpacity
                        key={preset.label}
                        onPress={() => {
                          setHour24(preset.hour24);
                          setMinute(preset.minute);
                        }}
                        accessibilityRole="button"
                        accessibilityLabel={`Select ${preset.label}`}
                        style={[
                          styles.presetBtn,
                          {
                            backgroundColor: active
                              ? theme.colors.primarySoft
                              : theme.colors.surfaceSubtle,
                            borderColor: active ? theme.colors.primary : theme.colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.presetText,
                            { color: active ? theme.colors.primary : theme.colors.text },
                          ]}
                        >
                          {preset.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              {/* Precise Hour / Minute / AM-PM Controls */}
              <View style={styles.sectionBlock}>
                <Text style={[styles.sectionLabel, { color: theme.colors.textSecondary }]}>
                  CUSTOM TIME
                </Text>
                <View
                  style={[
                    styles.clockRow,
                    { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
                  ]}
                >
                  {/* Hour Stepper */}
                  <View style={styles.clockCol}>
                    <TouchableOpacity
                      onPress={() => adjustHour(1)}
                      style={styles.clockArrowBtn}
                      accessibilityRole="button"
                      accessibilityLabel="Increase hour"
                    >
                      <Text style={[styles.clockArrow, { color: theme.colors.primary }]}>▲</Text>
                    </TouchableOpacity>
                    <Text style={[styles.clockValue, { color: theme.colors.text }]}>
                      {String(hour12).padStart(2, '0')}
                    </Text>
                    <TouchableOpacity
                      onPress={() => adjustHour(-1)}
                      style={styles.clockArrowBtn}
                      accessibilityRole="button"
                      accessibilityLabel="Decrease hour"
                    >
                      <Text style={[styles.clockArrow, { color: theme.colors.primary }]}>▼</Text>
                    </TouchableOpacity>
                  </View>

                  <Text style={[styles.clockColon, { color: theme.colors.textMuted }]}>:</Text>

                  {/* Minute Stepper */}
                  <View style={styles.clockCol}>
                    <TouchableOpacity
                      onPress={() => adjustMinute(5)}
                      style={styles.clockArrowBtn}
                      accessibilityRole="button"
                      accessibilityLabel="Increase minutes by 5"
                    >
                      <Text style={[styles.clockArrow, { color: theme.colors.primary }]}>▲</Text>
                    </TouchableOpacity>
                    <Text style={[styles.clockValue, { color: theme.colors.text }]}>
                      {String(minute).padStart(2, '0')}
                    </Text>
                    <TouchableOpacity
                      onPress={() => adjustMinute(-5)}
                      style={styles.clockArrowBtn}
                      accessibilityRole="button"
                      accessibilityLabel="Decrease minutes by 5"
                    >
                      <Text style={[styles.clockArrow, { color: theme.colors.primary }]}>▼</Text>
                    </TouchableOpacity>
                  </View>

                  {/* AM / PM Switch */}
                  <View style={styles.meridiemCol}>
                    <TouchableOpacity
                      onPress={() => setMeridiem(false)}
                      accessibilityRole="button"
                      accessibilityLabel="Select AM"
                      style={[
                        styles.meridiemBtn,
                        {
                          backgroundColor: !isPm ? theme.colors.primary : theme.colors.surface,
                          borderColor: !isPm ? theme.colors.primary : theme.colors.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.meridiemText,
                          { color: !isPm ? theme.colors.textOnPrimary : theme.colors.text },
                        ]}
                      >
                        AM
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => setMeridiem(true)}
                      accessibilityRole="button"
                      accessibilityLabel="Select PM"
                      style={[
                        styles.meridiemBtn,
                        {
                          backgroundColor: isPm ? theme.colors.primary : theme.colors.surface,
                          borderColor: isPm ? theme.colors.primary : theme.colors.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.meridiemText,
                          { color: isPm ? theme.colors.textOnPrimary : theme.colors.text },
                        ]}
                      >
                        PM
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>

                {/* Quick Minute Quarters */}
                <View style={styles.quarterRow}>
                  {MINUTE_OPTIONS.map((m) => {
                    const active = minute === m;
                    return (
                      <TouchableOpacity
                        key={m}
                        onPress={() => setMinute(m)}
                        style={[
                          styles.quarterChip,
                          {
                            backgroundColor: active
                              ? theme.colors.primarySoft
                              : theme.colors.surface,
                            borderColor: active ? theme.colors.primary : theme.colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.quarterText,
                            { color: active ? theme.colors.primary : theme.colors.textSecondary },
                          ]}
                        >
                          :{String(m).padStart(2, '0')}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              {isOffHours && (
                <View
                  style={[
                    styles.advisoryBox,
                    { backgroundColor: theme.colors.warningSoft, borderColor: theme.colors.border },
                  ]}
                >
                  <Text style={[styles.advisoryText, { color: theme.colors.warning }]}>
                    Most curated Lagos BRT, Danfo, and Keke corridors operate between 5:30 AM and
                    10:00 PM WAT. Fewer or no scheduled routes may be available at this hour.
                  </Text>
                </View>
              )}
            </View>
          )}

          {/* Footer Actions */}
          <View style={styles.footerRow}>
            <TouchableOpacity
              onPress={onClose}
              style={[styles.cancelBtn, { borderColor: theme.colors.border }]}
              accessibilityRole="button"
              accessibilityLabel="Cancel departure time selection"
            >
              <Text style={[styles.cancelText, { color: theme.colors.textSecondary }]}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={handleApply}
              style={[styles.applyBtn, { backgroundColor: theme.colors.primary }]}
              accessibilityRole="button"
              accessibilityLabel="Apply departure time"
            >
              <Text style={[styles.applyText, { color: theme.colors.textOnPrimary }]}>
                {draftMode === 'now'
                  ? 'Use Depart Now'
                  : `Set ${formatClock12h(hour24, minute)}`}
              </Text>
            </TouchableOpacity>
          </View>
        </Pressable>
      </Pressable>
    </AppModal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(2, 6, 23, 0.56)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 18,
  },
  dialog: {
    width: '100%',
    maxWidth: 400,
    borderRadius: 20,
    borderWidth: 1,
    padding: 18,
    gap: 14,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  title: { fontSize: 18, fontWeight: '800' },
  subtitle: { fontSize: 12, fontWeight: '600', marginTop: 2 },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
  },
  closeText: { fontSize: 15, fontWeight: '700' },
  modeTabs: {
    flexDirection: 'row',
    borderRadius: 12,
    borderWidth: 1,
    padding: 3,
    gap: 4,
  },
  modeTab: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeTabText: { fontSize: 12, fontWeight: '700' },
  nowBox: {
    padding: 16,
    borderRadius: 14,
    borderWidth: 1,
    gap: 6,
  },
  nowHeadline: { fontSize: 15, fontWeight: '700' },
  nowBody: { fontSize: 13, lineHeight: 19 },
  pickerContent: { gap: 14 },
  sectionBlock: { gap: 8 },
  sectionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  sectionLabel: { fontSize: 11, fontWeight: '700', letterSpacing: 0.6 },
  dayStepperRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  miniStepBtn: {
    width: 28,
    height: 28,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  miniStepText: { fontSize: 16, fontWeight: '700' },
  daySummary: { fontSize: 12, fontWeight: '700', minWidth: 84, textAlign: 'center' },
  chipsRow: { gap: 8, paddingVertical: 2 },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  chipText: { fontSize: 12, fontWeight: '700' },
  presetsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  presetBtn: {
    flexBasis: '47%',
    flexGrow: 1,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
  },
  presetText: { fontSize: 13, fontWeight: '700' },
  clockRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    borderRadius: 14,
    borderWidth: 1,
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  clockCol: { alignItems: 'center', gap: 4, minWidth: 64 },
  clockArrowBtn: { paddingHorizontal: 14, paddingVertical: 4 },
  clockArrow: { fontSize: 14, fontWeight: '800' },
  clockValue: { fontSize: 28, fontWeight: '800', fontVariant: ['tabular-nums'] },
  clockColon: { fontSize: 24, fontWeight: '800' },
  meridiemCol: { gap: 6 },
  meridiemBtn: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 9,
    borderWidth: 1,
    alignItems: 'center',
  },
  meridiemText: { fontSize: 12, fontWeight: '800' },
  quarterRow: { flexDirection: 'row', gap: 8 },
  quarterChip: {
    flex: 1,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
  },
  quarterText: { fontSize: 12, fontWeight: '700' },
  advisoryBox: {
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
  },
  advisoryText: { fontSize: 12, fontWeight: '600', lineHeight: 17 },
  footerRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 2,
  },
  cancelBtn: {
    flex: 1,
    minHeight: 46,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelText: { fontSize: 14, fontWeight: '700' },
  applyBtn: {
    flex: 1.5,
    minHeight: 46,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyText: { fontSize: 14, fontWeight: '800' },
});
