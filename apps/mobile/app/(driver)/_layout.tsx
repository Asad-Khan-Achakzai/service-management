import { Tabs } from 'expo-router';
import { Briefcase, Home, Menu } from 'lucide-react-native';
import { CurvedTabBar } from '../../src/navigation/CurvedTabBar';
import { BootGate } from '../../src/screens/Gate';
import { colors } from '../../src/theme';

export default function DriverLayout() {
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
          name="jobs"
          options={{
            title: 'Jobs',
            tabBarIcon: ({ color, size }) => <Briefcase color={color} size={size ?? 22} />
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
