import { Tabs } from 'expo-router';
import { ClipboardList, Home, Map, Menu, Send, Users } from 'lucide-react-native';
import { hasPermission } from '../../src/role';
import { CurvedTabBar } from '../../src/navigation/CurvedTabBar';
import { BootGate } from '../../src/screens/Gate';
import { useSession } from '../../src/session';
import { colors } from '../../src/theme';

export default function ManagerLayout() {
  const session = useSession();
  const caps = session.workspace?.capabilities;
  return (
    <BootGate>
      <Tabs
        tabBar={(props) => <CurvedTabBar {...props} />}
        screenOptions={{
          headerShown: false,
          tabBarHideOnKeyboard: true,
          tabBarActiveTintColor: colors.primary,
          tabBarInactiveTintColor: colors.muted,
          tabBarBackground: () => null,
          sceneStyle: { backgroundColor: colors.background },
          tabBarStyle: {
            backgroundColor: 'transparent',
            borderTopWidth: 0,
            borderTopColor: 'transparent',
            elevation: 0,
            shadowOpacity: 0,
            shadowColor: 'transparent',
            overflow: 'visible'
          }
        }}
      >
        <Tabs.Screen
          name="index"
          options={{
            title: 'Home',
            tabBarIcon: ({ color, size }) => <Home color={color} size={size ?? 22} />
          }}
        />
        <Tabs.Screen
          name="services"
          options={{
            title: 'Services',
            href: caps?.createService ? undefined : null,
            tabBarIcon: ({ color, size }) => <ClipboardList color={color} size={size ?? 22} />
          }}
        />
        <Tabs.Screen
          name="dispatch"
          options={{
            title: 'Dispatch',
            href: caps?.assign ? undefined : null,
            tabBarIcon: ({ color, size }) => <Send color={color} size={size ?? 22} />
          }}
        />
        <Tabs.Screen
          name="map"
          options={{
            title: 'Map',
            href: hasPermission(session.workspace, 'tracking.view') ? undefined : null,
            tabBarIcon: ({ color, size }) => <Map color={color} size={size ?? 22} />
          }}
        />
        <Tabs.Screen
          name="team"
          options={{
            title: 'Team',
            href: caps?.team ? undefined : null,
            tabBarIcon: ({ color, size }) => <Users color={color} size={size ?? 22} />
          }}
        />
        <Tabs.Screen
          name="more"
          options={{
            title: 'More',
            tabBarIcon: ({ color, size }) => <Menu color={color} size={size ?? 22} />
          }}
        />
      </Tabs>
    </BootGate>
  );
}
