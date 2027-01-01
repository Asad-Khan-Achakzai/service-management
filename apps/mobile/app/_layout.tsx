import 'react-native-gesture-handler';
import { QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { queryClient } from '../src/query';
import { SessionProvider } from '../src/session';
import { OfferWatcher } from '../src/offers/OfferWatcher';
import { PushRuntime } from '../src/push/runtime';
import { AlertSetupPrompt } from '../src/push/setupPrompt';
import '../src/tracking/register';

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <SessionProvider>
          <StatusBar style="dark" />
          <PushRuntime />
          <OfferWatcher />
          <AlertSetupPrompt />
          <Stack screenOptions={{ headerShown: false }}>
            <Stack.Screen name="index" />
            <Stack.Screen name="(auth)" />
            <Stack.Screen name="(manager)" />
            <Stack.Screen name="(driver)" />
            <Stack.Screen name="create" />
            <Stack.Screen name="service/[id]" />
            <Stack.Screen name="job/[id]" />
            <Stack.Screen name="notifications" />
            <Stack.Screen name="notification-settings" />
            <Stack.Screen name="alert-setup" />
            <Stack.Screen name="offer/[assignmentId]" />
            <Stack.Screen name="history" />
            <Stack.Screen name="devices" />
            <Stack.Screen name="map" />
            <Stack.Screen name="driver/[id]" />
            <Stack.Screen name="expenses" />
            <Stack.Screen name="approvals" />
            <Stack.Screen name="finance" />
            <Stack.Screen name="leave" />
            <Stack.Screen name="attendance" />
            <Stack.Screen name="attendance/[id]" />
            <Stack.Screen name="attendance-history" />
            <Stack.Screen name="attendance-approvals" />
          </Stack>
        </SessionProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
