import { Tabs } from 'expo-router';
import { colors, touch } from '../../src/theme';
import { useSession } from '../../src/session';
import { BootGate } from '../../src/screens/Gate';

export default function ManagerLayout() {
  const session = useSession();
  const caps = session.workspace?.capabilities;
  return (
    <BootGate>
      <Tabs
        screenOptions={{
          headerShown: false,
          tabBarActiveTintColor: colors.primary,
          tabBarInactiveTintColor: colors.muted,
          tabBarStyle: { minHeight: touch + 8, backgroundColor: colors.card, borderTopColor: colors.border },
          tabBarLabelStyle: { fontSize: 13, fontWeight: '600', marginBottom: 8 },
          tabBarIconStyle: { display: 'none' }
        }}
      >
        <Tabs.Screen name="index" options={{ title: 'Home' }} />
        <Tabs.Screen name="services" options={{ title: 'Services', href: caps?.createService ? undefined : null }} />
        <Tabs.Screen name="dispatch" options={{ title: 'Dispatch', href: caps?.assign ? undefined : null }} />
        <Tabs.Screen name="team" options={{ title: 'Team', href: caps?.team ? undefined : null }} />
        <Tabs.Screen name="more" options={{ title: 'More' }} />
      </Tabs>
    </BootGate>
  );
}
