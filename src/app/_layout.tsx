import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import { useEffect } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';

import '@/lib/devlog';
import { AppLock, noteTouch } from '@/components/AppLock';
import { Toast } from '@/components/ui/Toast';
import { PdfWorkerHost } from '@/pdf/PdfWorker';
import { useApp } from '@/store/app';
import { watchConnectivity } from '@/store/chat';
import { useTheme } from '@/theme/useTheme';

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const { c, dark } = useTheme();
  const ready = useApp((s) => s.ready);
  // until a server is connected, only the Connect screen is reachable (the splash covers loading)
  const connected = useApp((s) => !s.ready || !!s.settings.connection);

  useEffect(() => {
    useApp.getState().init();
  }, []);
  useEffect(() => {
    SystemUI.setBackgroundColorAsync(c.bg);
  }, [c.bg]);
  useEffect(() => {
    if (ready) SplashScreen.hideAsync();
  }, [ready]);
  useEffect(() => {
    if (!ready) return;
    const sub = watchConnectivity(); // sends messages queued while offline
    return () => sub.remove();
  }, [ready]);

  // Always render the navigator (expo-router requires it); the splash screen covers DB init.
  // Fonts are embedded at build time (expo-font plugin), so text is measured with Inter from the first frame.
  return (
    // touch capture also sees touches inside RN Modals: responder events bubble through the React tree
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: c.bg }} onTouchEndCapture={noteTouch}>
      <KeyboardProvider>
        <BottomSheetModalProvider>
          <StatusBar style={dark ? 'light' : 'dark'} />
          <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.bg }, animation: 'slide_from_right' }}>
            <Stack.Protected guard={connected}>
              <Stack.Screen name="(drawer)" />
              <Stack.Screen name="settings" dangerouslySingular />
              <Stack.Screen name="private" dangerouslySingular options={{ animation: 'fade' }} />
              <Stack.Screen name="call/[id]" options={{ animation: 'fade', presentation: 'fullScreenModal', contentStyle: { backgroundColor: '#000' } }} />
              {/* a screen, not a Modal: keyboard avoidance only works in the main window on Android */}
              <Stack.Screen name="browser" options={{ animation: 'slide_from_bottom', presentation: 'fullScreenModal' }} />
            </Stack.Protected>
            <Stack.Screen name="connect" dangerouslySingular />
          </Stack>
          <PdfWorkerHost />
          <Toast />
          <AppLock />
        </BottomSheetModalProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}
