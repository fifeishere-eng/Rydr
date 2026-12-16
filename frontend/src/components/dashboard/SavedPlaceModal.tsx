import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  TouchableOpacity,
  SafeAreaView,
  ScrollView,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { AppModal } from '../layout/AppModal';
import { useAppTheme } from '../ThemeProvider';
import { Location, SavePlaceInput } from '../../store/useDashboardStore';
import { SearchResult } from '../../store/useSearchStore';
import { apiClient } from '../../api/client';
import { SearchResultItem } from '../search/SearchResultItem';
import { MapPinPickerModal } from '../map/MapPinPickerModal';
import {
  classifyApiRequestError,
  formatResultSecondaryLine,
  normalizeSearchResult,
} from '../../utils/locationSearch';

interface SavedPlaceModalProps {
  visible: boolean;
  editingPlace: Location | null;
  presetLabel?: string | null;
  biasCoords?: { latitude: number; longitude: number } | null;
  onClose: () => void;
  onSave: (input: SavePlaceInput) => Promise<void>;
  onDelete?: (id: string) => Promise<void>;
}

const PRESET_LABELS = ['Home', 'Work', 'School'];

export const SavedPlaceModal: React.FC<SavedPlaceModalProps> = ({
  visible,
  editingPlace,
  presetLabel,
  biasCoords = null,
  onClose,
  onSave,
  onDelete,
}) => {
  const { theme } = useAppTheme();

  const [label, setLabel] = useState('');
  const [addressQuery, setAddressQuery] = useState('');
  const [chosenLocation, setChosenLocation] = useState<SearchResult | null>(null);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [pinModalVisible, setPinModalVisible] = useState(false);
  const [pinSeed, setPinSeed] = useState<SearchResult | null>(null);

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!visible) return;
    if (editingPlace) {
      setLabel(editingPlace.name || '');
      setAddressQuery(editingPlace.address || '');
      setChosenLocation(
        normalizeSearchResult({
          id: editingPlace.id || `saved:${editingPlace.latitude},${editingPlace.longitude}`,
          name: editingPlace.name || editingPlace.address,
          subtitle: editingPlace.address,
          type: 'Saved',
          category: editingPlace.category || 'address',
          latitude: editingPlace.latitude,
          longitude: editingPlace.longitude,
          is_transit_stop: Boolean(editingPlace.isTransitStop),
          bus_stop_id: editingPlace.busStopId ?? null,
        })
      );
    } else {
      setLabel(presetLabel || '');
      setAddressQuery('');
      setChosenLocation(null);
    }
    setResults([]);
    setSearchError(null);
    setIsSearching(false);
    setIsSaving(false);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      abortRef.current?.abort();
    };
  }, [visible, editingPlace?.id, presetLabel]);

  const handleAddressTextChange = (text: string) => {
    setAddressQuery(text);
    setChosenLocation(null);
    setSearchError(null);

    if (debounceRef.current) clearTimeout(debounceRef.current);
    abortRef.current?.abort();

    const cleaned = text.trim();
    if (!cleaned) {
      setResults([]);
      setIsSearching(false);
      return;
    }

    setIsSearching(true);
    debounceRef.current = setTimeout(async () => {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      abortRef.current = controller;
      try {
        const params: Record<string, string | number> = { q: cleaned };
        if (biasCoords) {
          params.lat = Number(biasCoords.latitude.toFixed(5));
          params.lng = Number(biasCoords.longitude.toFixed(5));
        }
        const resp = await apiClient.get('/search', { params, signal: controller?.signal });
        const payload = resp.data?.data || {};
        const list = (payload.suggestions || []).map(normalizeSearchResult);
        setResults(list);
        if (list.length === 0 && payload.service_area_status === 'outside_service_area') {
          setSearchError(
            payload.service_area_message ||
              payload.resolution_note ||
              'Rydr currently supports saved places within Lagos State only.'
          );
        } else {
          setSearchError(null);
        }
      } catch (err: any) {
        const classified = classifyApiRequestError(err);
        if (classified.kind === 'canceled') {
          return;
        }
        setResults([]);
        setSearchError(
          classified.isOffline
            ? 'No internet connection. Drop a pin on the map or reconnect to search.'
            : classified.kind === 'request_timeout'
              ? 'Address search timed out. Try again or pick a location on the map.'
              : classified.kind === 'server_error' || classified.kind === 'gateway_unavailable'
                ? 'Rydr hit a temporary server error while searching. Try again or pick a location on the map.'
                : 'Unable to reach address search right now. Try picking a location on the map.'
        );
      } finally {
        setIsSearching(false);
      }
    }, 320);
  };

  const handleSelectSuggestion = (item: SearchResult) => {
    const normalized = normalizeSearchResult(item);
    setPinSeed(normalized);
    setPinModalVisible(true);
  };

  const handleConfirmPin = (confirmed: SearchResult) => {
    const normalized = normalizeSearchResult(confirmed);
    setPinModalVisible(false);
    setChosenLocation(normalized);
    const desc =
      normalized.subtitle && !normalized.name.includes(normalized.subtitle)
        ? `${normalized.name}, ${normalized.subtitle}`
        : normalized.name;
    setAddressQuery(desc);
    setResults([]);
    if (!label.trim()) {
      setLabel(normalized.name);
    }
  };

  const handleSave = async () => {
    const finalLabel = label.trim() || chosenLocation?.name || '';
    if (!finalLabel || !chosenLocation) return;
    if (chosenLocation.service_area_status === 'outside_service_area') {
      setSearchError(
        chosenLocation.precision_note ||
          'Rydr currently supports saved places within Lagos State only.'
      );
      return;
    }
    setIsSaving(true);
    try {
      await onSave({
        id: editingPlace?.id,
        name: finalLabel,
        address:
          addressQuery.trim() ||
          chosenLocation.subtitle ||
          formatResultSecondaryLine(chosenLocation),
        city: chosenLocation.address_components?.city || 'Lagos',
        latitude: chosenLocation.latitude,
        longitude: chosenLocation.longitude,
        category: String(chosenLocation.category || 'address'),
        isTransitStop: Boolean(chosenLocation.is_transit_stop),
        busStopId: chosenLocation.is_transit_stop ? chosenLocation.bus_stop_id ?? null : null,
      });
      onClose();
    } catch (err: any) {
      setSearchError(
        err?.response?.data?.message ||
          err?.message ||
          'Could not save this place. Ensure the pin is inside Lagos State.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!editingPlace?.id || !onDelete) return;
    setIsSaving(true);
    try {
      await onDelete(editingPlace.id);
      onClose();
    } finally {
      setIsSaving(false);
    }
  };

  if (!visible) return null;

  const canSave = Boolean(label.trim() && chosenLocation && !isSaving);

  return (
    <AppModal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          {/* Header */}
          <View
            style={[
              styles.header,
              { backgroundColor: theme.colors.surface, borderBottomColor: theme.colors.border },
            ]}
          >
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeBtn}
              accessibilityRole="button"
              accessibilityLabel="Cancel editing saved place"
            >
              <Text style={[styles.closeText, { color: theme.colors.text }]}>✕</Text>
            </TouchableOpacity>
            <Text style={[styles.title, { color: theme.colors.text }]}>
              {editingPlace ? 'Edit saved place' : 'Add a saved place'}
            </Text>
            <View style={{ width: 40 }} />
          </View>

          <ScrollView
            style={styles.body}
            contentContainerStyle={styles.bodyContent}
            keyboardShouldPersistTaps="handled"
          >
            {/* Preset Labels */}
            <Text style={[styles.fieldLabel, { color: theme.colors.textSecondary }]}>LABEL</Text>
            <View style={styles.presetsRow}>
              {PRESET_LABELS.map((preset) => {
                const active = label.trim().toLowerCase() === preset.toLowerCase();
                return (
                  <TouchableOpacity
                    key={preset}
                    onPress={() => setLabel(preset)}
                    style={[
                      styles.presetChip,
                      {
                        backgroundColor: active ? theme.colors.primary : theme.colors.surface,
                        borderColor: active ? theme.colors.primary : theme.colors.border,
                      },
                    ]}
                    accessibilityRole="button"
                  >
                    <Text
                      style={[
                        styles.presetText,
                        { color: active ? theme.colors.textOnPrimary : theme.colors.text },
                      ]}
                    >
                      {preset}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <TextInput
              style={[
                styles.input,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.border,
                  color: theme.colors.text,
                },
              ]}
              placeholder="e.g. Home, Work, School, Office"
              placeholderTextColor={theme.colors.textMuted}
              value={label}
              onChangeText={setLabel}
              accessibilityLabel="Saved place label"
            />

            {/* Address Search */}
            <View style={styles.addressHeaderRow}>
              <Text style={[styles.fieldLabel, { color: theme.colors.textSecondary }]}>
                ADDRESS OR PLACE
              </Text>
              <TouchableOpacity
                onPress={() => {
                  setPinSeed(chosenLocation);
                  setPinModalVisible(true);
                }}
                accessibilityRole="button"
                accessibilityLabel="Pick saved place on map"
              >
                <Text style={[styles.mapLink, { color: theme.colors.primary }]}>Pick on map</Text>
              </TouchableOpacity>
            </View>

            <View
              style={[
                styles.searchInputRow,
                { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
              ]}
            >
              <TextInput
                style={[styles.searchInput, { color: theme.colors.text }]}
                placeholder="Search any address, street, estate or bus stop..."
                placeholderTextColor={theme.colors.textMuted}
                value={addressQuery}
                onChangeText={handleAddressTextChange}
                autoCorrect={false}
                accessibilityLabel="Search address for saved place"
              />
              {isSearching && <ActivityIndicator size="small" color={theme.colors.primary} />}
            </View>

            {chosenLocation && (
              <View
                style={[
                  styles.confirmedBox,
                  { backgroundColor: theme.colors.primarySoft, borderColor: theme.colors.primary },
                ]}
              >
                <View style={{ flex: 1 }}>
                  <Text style={[styles.confirmedTitle, { color: theme.colors.primary }]}>
                    Location confirmed
                  </Text>
                  <Text style={[styles.confirmedSub, { color: theme.colors.text }]} numberOfLines={2}>
                    {chosenLocation.name} · {chosenLocation.latitude.toFixed(5)},{' '}
                    {chosenLocation.longitude.toFixed(5)}
                  </Text>
                </View>
                <TouchableOpacity
                  onPress={() => {
                    setPinSeed(chosenLocation);
                    setPinModalVisible(true);
                  }}
                  accessibilityRole="button"
                >
                  <Text style={[styles.adjustLink, { color: theme.colors.primary }]}>Adjust</Text>
                </TouchableOpacity>
              </View>
            )}

            {searchError && (
              <Text style={[styles.errorText, { color: theme.colors.error }]}>{searchError}</Text>
            )}

            {results.length > 0 && (
              <View
                style={[
                  styles.resultsBox,
                  { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                ]}
              >
                {results.slice(0, 6).map((item) => (
                  <SearchResultItem
                    key={item.id}
                    result={item}
                    onPress={handleSelectSuggestion}
                    onPreviewOnMap={handleSelectSuggestion}
                  />
                ))}
              </View>
            )}
          </ScrollView>

          {/* Footer Buttons */}
          <View
            style={[
              styles.footer,
              { backgroundColor: theme.colors.surface, borderTopColor: theme.colors.border },
            ]}
          >
            {editingPlace?.id && onDelete && (
              <TouchableOpacity
                onPress={handleDelete}
                disabled={isSaving}
                style={[
                  styles.deleteBtn,
                  { backgroundColor: theme.colors.errorSoft, borderColor: theme.colors.error },
                ]}
                accessibilityRole="button"
                accessibilityLabel={`Remove saved place ${editingPlace.name}`}
              >
                <Text style={[styles.deleteBtnText, { color: theme.colors.error }]}>Remove</Text>
              </TouchableOpacity>
            )}

            <TouchableOpacity
              onPress={handleSave}
              disabled={!canSave}
              style={[
                styles.saveBtn,
                {
                  backgroundColor: canSave ? theme.colors.primary : theme.colors.surfaceSubtle,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel={editingPlace ? 'Update saved place' : 'Save place'}
            >
              <Text
                style={[
                  styles.saveBtnText,
                  { color: canSave ? theme.colors.textOnPrimary : theme.colors.textMuted },
                ]}
              >
                {isSaving ? 'Saving...' : editingPlace ? 'Update place' : 'Save place'}
              </Text>
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>

        <MapPinPickerModal
          visible={pinModalVisible}
          initialLocation={pinSeed}
          title="Set saved place on map"
          confirmLabel="Use this spot"
          pinRole="saved"
          onClose={() => setPinModalVisible(false)}
          onConfirm={handleConfirmPin}
        />
      </SafeAreaView>
    </AppModal>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  closeBtn: { width: 40, height: 40, justifyContent: 'center', alignItems: 'center' },
  closeText: { fontSize: 18, fontWeight: '700' },
  title: { fontSize: 17, fontWeight: '800' },
  body: { flex: 1 },
  bodyContent: { padding: 18, gap: 10 },
  fieldLabel: { fontSize: 11, fontWeight: '800', letterSpacing: 0.7, marginTop: 6 },
  presetsRow: { flexDirection: 'row', gap: 8 },
  presetChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  presetText: { fontSize: 13, fontWeight: '700' },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    height: 46,
    fontSize: 15,
  },
  addressHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 8,
  },
  mapLink: { fontSize: 13, fontWeight: '700' },
  searchInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    height: 46,
    gap: 8,
  },
  searchInput: { flex: 1, fontSize: 15 },
  confirmedBox: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    gap: 10,
  },
  confirmedTitle: { fontSize: 12, fontWeight: '800' },
  confirmedSub: { fontSize: 13, marginTop: 2 },
  adjustLink: { fontSize: 13, fontWeight: '800' },
  errorText: { fontSize: 13, lineHeight: 18 },
  resultsBox: {
    borderWidth: 1,
    borderRadius: 14,
    overflow: 'hidden',
  },
  footer: {
    flexDirection: 'row',
    padding: 16,
    gap: 10,
    borderTopWidth: 1,
  },
  deleteBtn: {
    minHeight: 48,
    paddingHorizontal: 18,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  deleteBtnText: { fontSize: 14, fontWeight: '800' },
  saveBtn: {
    flex: 1,
    minHeight: 48,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  saveBtnText: { fontSize: 15, fontWeight: '800' },
});
