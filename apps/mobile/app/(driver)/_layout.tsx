import { Tabs } from 'expo-router';
import { colors, touch } from '../../src/theme';
import { BootGate } from '../../src/screens/Gate';

export default function DriverLayout() {
  return (
    <BootGate>
      <Tabs
        screenOptions={{
          headerShown: false,
          tabBarActiveTintColor: colors.primary,
          tabBarInactiveTintColor: colors.muted,
          tabBarStyle: { minHeight: touch + 8, backgroundColor: colors.card, borderTopColor: colors.border },
          tabBarLabelStyle: { fontSize: 12, fontWeight: '600' }
        }}
      >
        <Tabs.Screen name="index" options={{ title: 'Home' }} />
        <Tabs.Screen name="jobs" options={{ title: 'Jobs' }} />
        <Tabs.Screen name="more" options={{ title: 'More' }} />
      </Tabs>
    </BootGate>
  );
}
