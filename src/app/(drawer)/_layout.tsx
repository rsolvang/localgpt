import { Drawer, getDrawerStatusFromState } from 'expo-router/drawer';
import { useWindowDimensions } from 'react-native';

import { DrawerContent } from '@/components/drawer/DrawerContent';
import { useShareReceiver } from '@/components/useShareIntake';
import { useTheme } from '@/theme/useTheme';

export default function DrawerLayout() {
  const { c } = useTheme();
  const { width } = useWindowDimensions();
  useShareReceiver();
  return (
    <Drawer
      drawerContent={(p) => <DrawerContent {...p} />}
      screenOptions={({ navigation }) => {
        const open = getDrawerStatusFromState(navigation.getState()) === 'open';
        return {
          headerShown: false,
          drawerType: 'slide',
          drawerStyle: { width: Math.min(width * 0.84, 380), backgroundColor: c.bg },
          overlayColor: c.scrim,
          sceneStyle: { backgroundColor: c.bg },
          // Open by swiping right from the left 45% of the screen (the very edge is Android's back gesture).
          // While closed, a leftward swipe fails the drawer pan at once so code blocks and tables can scroll.
          swipeEdgeWidth: width * 0.45,
          configureGestureHandler: (g) => (open ? g : g.activeOffsetX([-9999, 16]).failOffsetX(-8)),
        };
      }}
    >
      <Drawer.Screen name="index" />
      <Drawer.Screen name="c/[id]" />
    </Drawer>
  );
}
