import React, { useEffect } from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { View, ActivityIndicator } from 'react-native';
import { useAuthStore } from '../store/useAuthStore';
import { useOnboardingStore } from '../store/useOnboardingStore';
import { useAppTheme } from '../components/ThemeProvider';

import { WelcomeScreen } from '../screens/auth/WelcomeScreen';
import { SignInScreen } from '../screens/auth/SignInScreen';
import { SignUpScreen } from '../screens/auth/SignUpScreen';
import { PasswordResetScreen } from '../screens/auth/PasswordResetScreen';

import { HowItWorksScreen } from '../screens/onboarding/HowItWorksScreen';
import { LocationPermissionScreen } from '../screens/onboarding/LocationPermissionScreen';
import { NotificationPermissionScreen } from '../screens/onboarding/NotificationPermissionScreen';
import { ReadyScreen } from '../screens/onboarding/ReadyScreen';
import { DemoJourneyScreen } from '../screens/onboarding/DemoJourneyScreen';

import { HomeDashboardScreen } from '../screens/dashboard/HomeDashboardScreen';
import { DestinationSearchScreen } from '../screens/search/DestinationSearchScreen';
import { LocationAcquisitionScreen } from '../screens/location/LocationAcquisitionScreen';
import { RouteSelectionScreen } from '../screens/routing/RouteSelectionScreen';
import { ActiveNavigationScreen } from '../screens/navigation/ActiveNavigationScreen';
import { SettingsScreen } from '../screens/settings/SettingsScreen';
import { RydrLogo } from '../components/brand/RydrLogo';

const Stack = createNativeStackNavigator();

const SplashScreen = () => {
  const { theme } = useAppTheme();
  return (
    <View
      style={{
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
        backgroundColor: theme.colors.background,
        gap: 20,
      }}
    >
      <RydrLogo size="lg" showTagline />
      <ActivityIndicator size="large" color={theme.colors.primary} />
    </View>
  );
};

export const RootNavigator = () => {
  const { user, isInitializing: isAuthInitializing, restoreSession, authEntryIntent } = useAuthStore();
  const { hasCompletedOnboarding, isLoading: isOnboardingLoading, checkOnboardingStatus } = useOnboardingStore();

  useEffect(() => {
    restoreSession();
    checkOnboardingStatus();
  }, []);

  if (isAuthInitializing || isOnboardingLoading) {
    return <SplashScreen />;
  }

  const hasAccess = user !== null;
  const onboardingDone = hasCompletedOnboarding || Boolean(user?.onboarding_completed);
  const authInitialRoute =
    authEntryIntent === 'upgrade_signup'
      ? 'SignUp'
      : authEntryIntent === 'upgrade_signin' || authEntryIntent === 'reauth_signin'
        ? 'SignIn'
        : 'Welcome';

  return (
    <NavigationContainer>
      <Stack.Navigator
        key={hasAccess ? 'app-stack' : `auth-${authInitialRoute}`}
        initialRouteName={!hasAccess ? authInitialRoute : undefined}
        screenOptions={{ headerShown: false }}
      >
        {!hasAccess ? (
          <Stack.Group>
            <Stack.Screen name="Welcome" component={WelcomeScreen} />
            <Stack.Screen name="SignIn" component={SignInScreen} />
            <Stack.Screen name="SignUp" component={SignUpScreen} />
            <Stack.Screen name="PasswordReset" component={PasswordResetScreen} />
          </Stack.Group>
        ) : !onboardingDone ? (
          <Stack.Group>
            <Stack.Screen name="HowItWorks" component={HowItWorksScreen} />
            <Stack.Screen name="LocationPermission" component={LocationPermissionScreen} />
            <Stack.Screen name="NotificationPermission" component={NotificationPermissionScreen} />
            <Stack.Screen name="Ready" component={ReadyScreen} />
            <Stack.Screen name="DemoJourney" component={DemoJourneyScreen} />
          </Stack.Group>
        ) : (
          <Stack.Group>
            <Stack.Screen name="Home" component={HomeDashboardScreen} />
            <Stack.Screen name="DestinationSearch" component={DestinationSearchScreen} />
            <Stack.Screen name="LocationAcquisition" component={LocationAcquisitionScreen} />
            <Stack.Screen name="RouteSelection" component={RouteSelectionScreen} />
            <Stack.Screen name="ActiveNavigation" component={ActiveNavigationScreen} />
            <Stack.Screen name="Settings" component={SettingsScreen} />
          </Stack.Group>
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
};
