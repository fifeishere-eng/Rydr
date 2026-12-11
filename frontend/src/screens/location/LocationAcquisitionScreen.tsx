import React, { useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  SafeAreaView,
  ActivityIndicator,
  TouchableOpacity,
} from 'react-native';
import { useIsFocused, useNavigation, useRoute } from '@react-navigation/native';
import {
  LocationStatus,
  WebGeoFailureReason,
  useLocationStore,
} from '../../store/useLocationStore';
import { useAppTheme } from '../../components/ThemeProvider';

function getFailureHeading(status: LocationStatus, reason: WebGeoFailureReason | null): string {
  if (reason === 'os_location_blocked') {
    return 'Device Location Services Blocked';
  }
  if (reason === 'insecure_context') {
    return 'Secure Connection Required';
  }
  switch (status) {
    case 'DENIED':
      return 'Location Permission Denied';
    case 'TIMEOUT':
      return 'Location Timed Out';
    case 'UNAVAILABLE':
      return 'Location Unavailable';
    case 'ERROR':
      return 'Unable to Match Stop';
    default:
      return 'Location Unavailable';
  }
}

export const LocationAcquisitionScreen = () => {
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const isFocused = useIsFocused();
  const { theme } = useAppTheme();

  const destinationId: string | null = route?.params?.destinationId ?? null;
  const destinationName: string = route?.params?.destinationName ?? 'Destination';
  const destinationLat: number | null = route?.params?.destinationLat ?? null;
  const destinationLng: number | null = route?.params?.destinationLng ?? null;

  const {
    status,
    errorMessage,
    failureReason,
    originObject,
    originSource,
    lastAcquiredCoords,
    isRetrying,
    requestLocation,
    cancelRequest,
  } = useLocationStore();

  useEffect(() => {
    requestLocation();
    return () => cancelRequest();
  }, [requestLocation, cancelRequest]);

  // Only auto-navigate when this screen is actively focused AND the origin came from live GPS.
  // Prevents manual origin selection in DestinationSearch from triggering a second RouteSelection mount.
  useEffect(() => {
    if (isFocused && status === 'SUCCESS' && originObject && originSource === 'gps') {
      const timer = setTimeout(() => {
        navigation.replace('RouteSelection', {
          origin: originObject,
          originSource: 'gps',
          passengerStartCoords: lastAcquiredCoords,
          destinationId,
          destinationName,
          destinationLat,
          destinationLng,
        });
      }, 750);
      return () => clearTimeout(timer);
    }
  }, [
    isFocused,
    status,
    originObject,
    originSource,
    lastAcquiredCoords,
    navigation,
    destinationId,
    destinationName,
    destinationLat,
    destinationLng,
  ]);

  const handleManualSelection = () => {
    cancelRequest();
    navigation.navigate('DestinationSearch', {
      mode: 'origin',
      pendingDestination: {
        id: destinationId,
        name: destinationName,
        latitude: destinationLat,
        longitude: destinationLng,
      },
    });
  };

  const isFailureState =
    status === 'DENIED' ||
    status === 'UNAVAILABLE' ||
    status === 'TIMEOUT' ||
    status === 'ERROR';

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <View style={styles.topRow}>
        <TouchableOpacity
          style={styles.closeBtn}
          onPress={() => {
            cancelRequest();
            navigation.goBack();
          }}
          accessibilityRole="button"
          accessibilityLabel="Cancel location detection"
        >
          <Text style={[styles.closeText, { color: theme.colors.text }]}>✕</Text>
        </TouchableOpacity>
        <Text
          style={[styles.destPreview, { color: theme.colors.textSecondary }]}
          numberOfLines={1}
        >
          To: {destinationName}
        </Text>
      </View>

      <View style={styles.centerContainer}>
        {(status === 'IDLE' || status === 'ACQUIRING' || status === 'RESOLVING') && (
          <>
            <ActivityIndicator
              size="large"
              color={theme.colors.primary}
              style={{ marginBottom: 20 }}
            />
            <Text style={[styles.title, { color: theme.colors.text }]}>
              {status === 'RESOLVING'
                ? 'Matching nearest Lagos stop...'
                : 'Pinpointing your starting location...'}
            </Text>
            <Text style={[styles.subtitle, { color: theme.colors.textSecondary }]}>
              {isRetrying
                ? 'Refining GPS accuracy. Please hold on...'
                : 'Rydr snaps your origin to the closest transit hub or plans a walking connection.'}
            </Text>
            <TouchableOpacity
              style={[styles.secondaryBtn, { borderColor: theme.colors.border }]}
              onPress={handleManualSelection}
              accessibilityRole="button"
              accessibilityLabel="Choose starting stop manually"
            >
              <Text style={[styles.secondaryText, { color: theme.colors.primary }]}>
                Enter Starting Address or Stop
              </Text>
            </TouchableOpacity>
          </>
        )}

        {status === 'SUCCESS' && originObject && (
          <>
            <View style={[styles.okBadge, { backgroundColor: theme.colors.primarySoft }]}>
              <Text style={[styles.okText, { color: theme.colors.primary }]}>✓</Text>
            </View>
            <Text style={[styles.title, { color: theme.colors.text }]}>Origin Confirmed</Text>
            <Text style={[styles.subtitle, { color: theme.colors.textSecondary }]}>
              {originObject.name}
            </Text>
            {originObject.snapped && (
              <View style={[styles.pill, { backgroundColor: theme.colors.primarySoft }]}>
                <Text style={[styles.pillText, { color: theme.colors.primary }]}>
                  Snapped to nearest transit stop
                </Text>
              </View>
            )}
            <TouchableOpacity
              style={[
                styles.secondaryBtn,
                { borderColor: theme.colors.border, marginTop: 20 },
              ]}
              onPress={handleManualSelection}
              accessibilityRole="button"
              accessibilityLabel="Choose a different starting stop manually"
            >
              <Text style={[styles.secondaryText, { color: theme.colors.primary }]}>
                Choose Different Starting Location
              </Text>
            </TouchableOpacity>
          </>
        )}

        {isFailureState && (
          <>
            <View style={[styles.okBadge, { backgroundColor: theme.colors.warningSoft }]}>
              <Text style={[styles.okText, { color: theme.colors.warning }]}>!</Text>
            </View>
            <Text style={[styles.title, { color: theme.colors.text }]}>
              {getFailureHeading(status, failureReason)}
            </Text>
            <Text style={[styles.subtitle, { color: theme.colors.textSecondary }]}>
              {errorMessage}
            </Text>

            <TouchableOpacity
              style={[styles.primaryBtn, { backgroundColor: theme.colors.primary }]}
              onPress={requestLocation}
              accessibilityRole="button"
              accessibilityLabel="Retry GPS location acquisition"
            >
              <Text style={[styles.primaryText, { color: theme.colors.textOnPrimary }]}>
                Try GPS Again
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.secondaryBtn, { borderColor: theme.colors.border }]}
              onPress={handleManualSelection}
              accessibilityRole="button"
              accessibilityLabel="Select starting location manually"
            >
              <Text style={[styles.secondaryText, { color: theme.colors.primary }]}>
                Enter Starting Address or Stop
              </Text>
            </TouchableOpacity>
          </>
        )}
      </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  topRow: { flexDirection: 'row', alignItems: 'center', padding: 16, gap: 12 },
  closeBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  closeText: { fontSize: 20, fontWeight: '700' },
  destPreview: { flex: 1, fontSize: 14, fontWeight: '600' },
  centerContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 28 },
  okBadge: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  okText: { fontSize: 28, fontWeight: '800' },
  title: { fontSize: 22, fontWeight: '800', textAlign: 'center', marginBottom: 8 },
  subtitle: { fontSize: 15, textAlign: 'center', lineHeight: 22, marginBottom: 24 },
  pill: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999 },
  pillText: { fontSize: 12, fontWeight: '700' },
  primaryBtn: {
    minHeight: 52,
    width: '100%',
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  primaryText: { fontSize: 16, fontWeight: '700' },
  secondaryBtn: {
    minHeight: 48,
    width: '100%',
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryText: { fontSize: 15, fontWeight: '700' },
});
