import React, { useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, SafeAreaView, ActivityIndicator } from 'react-native';
import * as Notifications from 'expo-notifications';
import { useNavigation } from '@react-navigation/native';
import { useAppTheme } from '../../components/ThemeProvider';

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
      <View style={styles.content}>
        <View style={[styles.iconCircle, { backgroundColor: theme.colors.secondarySoft }]}>
          <Text style={[styles.iconSymbol, { color: theme.colors.secondary }]}>!</Text>
        </View>
        <Text style={[styles.title, { color: theme.colors.text }]}>Never Miss Your Stop</Text>
        <Text style={[styles.subtitle, { color: theme.colors.textSecondary }]}>
          Allow Rydr alerts so you know when to alight or transfer even when your phone is locked.
        </Text>
        <View style={[styles.infoBox, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
          <Text style={[styles.infoText, { color: theme.colors.text }]}>• "Approaching CMS — prepare to alight"</Text>
          <Text style={[styles.infoText, { color: theme.colors.text }]}>• "Transfer alert — board Lekki bus at Bay 2"</Text>
        </View>
      </View>

      <View style={styles.footer}>
        <TouchableOpacity
          style={[styles.button, { backgroundColor: theme.colors.primary }]}
          onPress={requestPermission}
          disabled={isLoading}
          accessibilityRole="button"
          accessibilityLabel="Enable notifications"
        >
          {isLoading ? (
            <ActivityIndicator color={theme.colors.textOnPrimary} />
          ) : (
            <Text style={[styles.primaryText, { color: theme.colors.textOnPrimary }]}>Enable Notifications</Text>
          )}
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.skipBtn}
          onPress={() => navigation.navigate('Ready')}
          accessibilityRole="button"
          accessibilityLabel="Skip notifications for now"
        >
          <Text style={[styles.skipText, { color: theme.colors.textSecondary }]}>Not Now</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
  iconCircle: { width: 76, height: 76, borderRadius: 38, alignItems: 'center', justifyContent: 'center', marginBottom: 20 },
  iconSymbol: { fontSize: 34, fontWeight: '800' },
  title: { fontSize: 24, fontWeight: '800', marginBottom: 8, textAlign: 'center' },
  subtitle: { fontSize: 15, lineHeight: 22, textAlign: 'center', marginBottom: 24 },
  infoBox: { alignSelf: 'stretch', padding: 16, borderRadius: 16, borderWidth: 1, gap: 10 },
  infoText: { fontSize: 14, lineHeight: 20 },
  footer: { padding: 24, gap: 10 },
  button: { minHeight: 52, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  primaryText: { fontSize: 16, fontWeight: '700' },
  skipBtn: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  skipText: { fontSize: 14, fontWeight: '600' },
});
