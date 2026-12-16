import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  SafeAreaView,
  ActivityIndicator,
} from 'react-native';
import { AppModal } from '../layout/AppModal';
import { useAppTheme } from '../ThemeProvider';
import { SearchResult } from '../../store/useSearchStore';
import { MapPinPickerCanvas } from './MapPinPickerCanvas';
import {
  formatResultSecondaryLine,
  getPrecisionLabel,
  isExactLocation,
  needsPinConfirmation,
  normalizeSearchResult,
  reverseGeocodeCoordinate,
} from '../../utils/locationSearch';

export interface MapPinPickerModalProps {
  visible: boolean;
  initialLocation: SearchResult | null;
  title?: string;
  confirmLabel?: string;
  pinRole?: 'origin' | 'destination' | 'saved';
  onClose: () => void;
  onConfirm: (location: SearchResult) => void;
}

const DEFAULT_LAGOS_LOCATION: SearchResult = normalizeSearchResult({
  id: 'pin:6.52440,3.37920',
  name: 'Lagos Mainland',
  type: 'Address',
  subtitle: 'Tap or drag the pin to your exact spot in Lagos',
  latitude: 6.5244,
  longitude: 3.3792,
  category: 'address',
  category_label: 'Address',
  precision: 'area_centroid',
  provider: 'map_pin',
  is_transit_stop: false,
  bus_stop_id: null,
});

export const MapPinPickerModal: React.FC<MapPinPickerModalProps> = ({
  visible,
  initialLocation,
  title = 'Confirm location on map',
  confirmLabel = 'Confirm location',
  pinRole = 'destination',
  onClose,
  onConfirm,
}) => {
  const { theme } = useAppTheme();
  const [selected, setSelected] = useState<SearchResult>(
    initialLocation ? normalizeSearchResult(initialLocation) : DEFAULT_LAGOS_LOCATION
  );
  const [hasAdjustedPin, setHasAdjustedPin] = useState(false);
  const [isResolvingPin, setIsResolvingPin] = useState(false);
  const [outsideAreaMessage, setOutsideAreaMessage] = useState<string | null>(null);
  const reverseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!visible) return;
    const seed = initialLocation ? normalizeSearchResult(initialLocation) : DEFAULT_LAGOS_LOCATION;
    setSelected(seed);
    setHasAdjustedPin(false);
    setIsResolvingPin(false);
    setOutsideAreaMessage(
      seed.service_area_status === 'outside_service_area'
        ? seed.precision_note ||
            'This pin is outside Lagos State. Rydr currently supports journeys within Lagos State only.'
        : null
    );
    return () => {
      if (reverseTimerRef.current) clearTimeout(reverseTimerRef.current);
      abortRef.current?.abort();
    };
  }, [visible, initialLocation?.id, initialLocation?.latitude, initialLocation?.longitude]);

  const handlePinMoved = (lat: number, lng: number) => {
    setHasAdjustedPin(true);
    setOutsideAreaMessage(null);
    setSelected((prev) => ({
      ...prev,
      latitude: lat,
      longitude: lng,
      // A passenger-placed pin is explicitly recorded as manual_pin — never mislabeled as a mapped entrance
      is_transit_stop: false,
      bus_stop_id: null,
      category: 'manual_pin',
      category_label: 'Map pin',
      precision: 'manual_pin',
      is_exact: false,
      confidence: 'medium',
      needs_pin_confirmation: false,
      precision_note: 'Placed manually on the map (not a mapped entrance record).',
    }));

    if (reverseTimerRef.current) clearTimeout(reverseTimerRef.current);
    abortRef.current?.abort();

    setIsResolvingPin(true);
    reverseTimerRef.current = setTimeout(async () => {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      abortRef.current = controller;
      try {
        const res = await reverseGeocodeCoordinate(lat, lng, controller?.signal);
        if (!res.inServiceArea) {
          // Backend-authoritative: pin is outside Lagos State and cannot be confirmed.
          const msg =
            res.serviceAreaMessage ||
            'This pin is outside Lagos State. Rydr currently supports journeys within Lagos State only.';
          setOutsideAreaMessage(msg);
          setSelected((prev) => ({
            ...prev,
            name: res.location.name || 'Outside Lagos State',
            subtitle: res.location.subtitle || `${lat.toFixed(5)}, ${lng.toFixed(5)} · Outside service area`,
            latitude: lat,
            longitude: lng,
            service_area_status: 'outside_service_area',
            precision_note: msg,
          }));
          return;
        }
        setOutsideAreaMessage(null);
        setSelected((prev) => {
          const revLoc = res.location;
          const isGenericFallback =
            revLoc.provider === 'map_pin' || revLoc.name === 'Pinned location';
          const preservedName =
            isGenericFallback &&
            initialLocation?.name &&
            !initialLocation.name.toLowerCase().startsWith('choose ')
              ? `${initialLocation.name} (map pin)`
              : revLoc.name;
          return {
            ...revLoc,
            name: preservedName,
            latitude: lat,
            longitude: lng,
            category: revLoc.is_transit_stop ? revLoc.category : 'manual_pin',
            category_label: revLoc.is_transit_stop ? revLoc.category_label : 'Map pin',
            precision: revLoc.is_transit_stop ? 'bus_stop' : 'manual_pin',
            is_exact: revLoc.is_transit_stop,
            confidence: revLoc.is_transit_stop ? 'high' : 'medium',
            needs_pin_confirmation: false,
            precision_note: revLoc.is_transit_stop
              ? null
              : 'Placed manually on the map (not a mapped entrance record).',
          };
        });
      } catch {
        // Canceled by a newer pin movement
      } finally {
        setIsResolvingPin(false);
      }
    }, 350);
  };

  const handleConfirmPress = () => {
    if (
      outsideAreaMessage ||
      isResolvingPin ||
      selected.service_area_status === 'outside_service_area'
    ) {
      return;
    }
    if (reverseTimerRef.current) {
      clearTimeout(reverseTimerRef.current);
      reverseTimerRef.current = null;
    }
    abortRef.current?.abort();
    onConfirm(selected);
  };

  const handleResetPin = () => {
    if (!initialLocation) return;
    if (reverseTimerRef.current) clearTimeout(reverseTimerRef.current);
    abortRef.current?.abort();
    setSelected(normalizeSearchResult(initialLocation));
    setHasAdjustedPin(false);
    setIsResolvingPin(false);
    setOutsideAreaMessage(null);
  };

  if (!visible) return null;

  const pinColor =
    pinRole === 'origin'
      ? theme.colors.primary
      : pinRole === 'saved'
        ? theme.colors.secondary
        : theme.colors.error;
  const secondaryLine = formatResultSecondaryLine(selected);
  const exact = isExactLocation(selected);
  const confirmNeeded = !hasAdjustedPin && needsPinConfirmation(selected);
  const precisionBadgeLabel = hasAdjustedPin
    ? selected.is_transit_stop
      ? 'Transit stop'
      : pinRole === 'origin'
        ? 'Manual pickup pin (map)'
        : pinRole === 'destination'
          ? 'Manual drop-off pin (map)'
          : 'Manual map pin'
    : getPrecisionLabel(selected.precision, exact);

  return (
    <AppModal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
        {/* Header */}
        <View
          style={[
            styles.header,
            { backgroundColor: theme.colors.surface, borderBottomColor: theme.colors.border },
          ]}
        >
          <TouchableOpacity
            onPress={onClose}
            style={styles.headerBtn}
            accessibilityRole="button"
            accessibilityLabel="Close map picker"
          >
            <Text style={[styles.headerBtnText, { color: theme.colors.text }]}>←</Text>
          </TouchableOpacity>
          <View style={styles.headerTextCol}>
            <Text style={[styles.headerTitle, { color: theme.colors.text }]} numberOfLines={1}>
              {title}
            </Text>
            <Text style={[styles.headerHint, { color: theme.colors.textSecondary }]} numberOfLines={1}>
              Tap anywhere on the map or drag the pin to adjust
            </Text>
          </View>
          {hasAdjustedPin && initialLocation ? (
            <TouchableOpacity
              onPress={handleResetPin}
              style={[styles.resetChip, { borderColor: theme.colors.border }]}
              accessibilityRole="button"
              accessibilityLabel="Reset pin to original search result"
            >
              <Text style={[styles.resetChipText, { color: theme.colors.primary }]}>Reset</Text>
            </TouchableOpacity>
          ) : (
            <View style={{ width: 44 }} />
          )}
        </View>

        {/* Full Interactive MapLibre Canvas */}
        <View style={styles.mapWrap}>
          <MapPinPickerCanvas
            latitude={selected.latitude}
            longitude={selected.longitude}
            pinColor={pinColor}
            onPinChange={handlePinMoved}
          />
        </View>

        {/* Selected Location Details & Confirm Bar */}
        <View
          style={[
            styles.footerCard,
            { backgroundColor: theme.colors.surface, borderTopColor: theme.colors.border },
          ]}
        >
          <View style={styles.metaRow}>
            <View style={[styles.categoryPill, { backgroundColor: theme.colors.primarySoft }]}>
              <Text style={[styles.categoryPillText, { color: theme.colors.primary }]}>
                {selected.category_label || selected.type}
              </Text>
            </View>
            <Text
              style={[
                styles.precisionText,
                { color: confirmNeeded ? theme.colors.warning : theme.colors.textMuted },
              ]}
            >
              {precisionBadgeLabel}
            </Text>
            {isResolvingPin && <ActivityIndicator size="small" color={theme.colors.primary} />}
          </View>

          <Text style={[styles.locationName, { color: theme.colors.text }]} numberOfLines={2}>
            {selected.name}
          </Text>
          <Text style={[styles.locationSub, { color: theme.colors.textSecondary }]} numberOfLines={2}>
            {secondaryLine}
          </Text>

          {outsideAreaMessage && (
            <View
              style={[
                styles.precisionNotice,
                { backgroundColor: theme.colors.errorSoft, borderColor: theme.colors.error },
              ]}
              accessibilityRole="alert"
            >
              <Text style={[styles.precisionNoticeText, { color: theme.colors.error }]}>
                {outsideAreaMessage}
              </Text>
            </View>
          )}

          {confirmNeeded && !outsideAreaMessage && (
            <View
              style={[
                styles.precisionNotice,
                { backgroundColor: theme.colors.warningSoft, borderColor: theme.colors.warning },
              ]}
            >
              <Text style={[styles.precisionNoticeText, { color: theme.colors.warning }]}>
                {selected.precision_note ||
                  'This location is not pinned to an exact building or entrance yet. Tap or drag the pin on the map to set your exact spot.'}
              </Text>
            </View>
          )}

          <Text style={[styles.coordsText, { color: theme.colors.textMuted }]}>
            {selected.latitude.toFixed(5)}, {selected.longitude.toFixed(5)}
            {selected.attribution ? ` · ${selected.attribution}` : ''}
          </Text>

          <View style={styles.actionsRow}>
            <TouchableOpacity
              onPress={onClose}
              style={[
                styles.cancelBtn,
                { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Cancel location selection"
            >
              <Text style={[styles.cancelBtnText, { color: theme.colors.text }]}>Cancel</Text>
            </TouchableOpacity>

            <TouchableOpacity
              onPress={handleConfirmPress}
              disabled={
                Boolean(outsideAreaMessage) ||
                isResolvingPin ||
                selected.service_area_status === 'outside_service_area'
              }
              style={[
                styles.confirmBtn,
                {
                  backgroundColor: theme.colors.primary,
                  opacity:
                    outsideAreaMessage ||
                    isResolvingPin ||
                    selected.service_area_status === 'outside_service_area'
                      ? 0.4
                      : 1,
                },
              ]}
              accessibilityRole="button"
              accessibilityState={{
                disabled:
                  Boolean(outsideAreaMessage) ||
                  isResolvingPin ||
                  selected.service_area_status === 'outside_service_area',
              }}
              accessibilityLabel={`${confirmLabel}: ${selected.name}`}
            >
              <Text style={[styles.confirmBtnText, { color: theme.colors.textOnPrimary }]}>
                {confirmLabel}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </SafeAreaView>
    </AppModal>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 8,
  },
  headerBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  headerBtnText: { fontSize: 22, fontWeight: '700' },
  headerTextCol: { flex: 1 },
  headerTitle: { fontSize: 16, fontWeight: '800' },
  headerHint: { fontSize: 12, marginTop: 1 },
  resetChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
  },
  resetChipText: { fontSize: 12, fontWeight: '700' },
  mapWrap: { flex: 1 },
  footerCard: {
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 18,
    borderTopWidth: 1,
    gap: 6,
  },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  categoryPill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  categoryPillText: { fontSize: 11, fontWeight: '800' },
  precisionText: { fontSize: 12, fontWeight: '600', flex: 1 },
  locationName: { fontSize: 18, fontWeight: '800', marginTop: 2 },
  locationSub: { fontSize: 13, lineHeight: 18 },
  precisionNotice: {
    marginTop: 4,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  precisionNoticeText: { fontSize: 12, fontWeight: '600', lineHeight: 17 },
  coordsText: { fontSize: 11, marginTop: 2 },
  actionsRow: { flexDirection: 'row', gap: 10, marginTop: 10 },
  cancelBtn: {
    flex: 1,
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelBtnText: { fontSize: 15, fontWeight: '700' },
  confirmBtn: {
    flex: 2,
    minHeight: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  confirmBtnText: { fontSize: 15, fontWeight: '800' },
});
