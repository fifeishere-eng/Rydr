import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useAuthStore } from '../../store/useAuthStore';
import { useAppTheme } from '../ThemeProvider';

export const GreetingSection = () => {
  const { user } = useAuthStore();
  const { theme } = useAppTheme();
  const [greeting, setGreeting] = useState('Hello');

  useEffect(() => {
    const hour = new Date().getHours();
    if (hour < 12) setGreeting('Good morning');
    else if (hour < 18) setGreeting('Good afternoon');
    else setGreeting('Good evening');
  }, []);

  const displayName = user?.full_name
    ? user.full_name.split(' ')[0]
    : user?.is_guest
      ? 'Commuter'
      : 'Explorer';

  return (
    <View style={styles.container}>
      <Text style={[styles.greetingText, { color: theme.colors.text }]}>
        {greeting}, {displayName}
      </Text>
      <Text style={[styles.subText, { color: theme.colors.textSecondary }]}>
        Where in Lagos are you headed?
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { paddingVertical: 12, paddingHorizontal: 20 },
  greetingText: { fontSize: 24, fontWeight: '800', letterSpacing: -0.5 },
  subText: { fontSize: 15, marginTop: 4 },
});
