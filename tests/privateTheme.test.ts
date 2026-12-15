import React from 'react';
jest.mock('@/store/app', () => ({ useApp: (selector: any) => selector({ settings: { theme: 'light' } }) }));
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({ __esModule: true, default: () => 'light' }));
jest.mock('expo-router/react-navigation', () => ({ usePreventRemove: () => {} }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('@gorhom/bottom-sheet', () => {
  const R = require('react');
  return { BottomSheetModal: R.forwardRef((props: any, ref: any) => { R.useImperativeHandle(ref, () => ({ present() {}, dismiss() {} })); return R.createElement('BottomSheetModal', props); }), BottomSheetView: 'BottomSheetView', BottomSheetScrollView: 'BottomSheetScrollView', BottomSheetBackdrop: 'Backdrop' };
});
jest.mock('@/components/ui/PressableScale', () => ({ PressableScale: 'Pressable' }));
// eslint-disable-next-line import/first
import { PRIVATE_THEME, ThemeOverride, useTheme } from '../src/theme/useTheme';
// eslint-disable-next-line import/first
import { Sheet } from '../src/components/ui/Sheet';
const { create, act } = require('react-test-renderer');
function Reader() { const theme = useTheme(); return React.createElement('ThemeProbe', { dark: theme.dark, bg: theme.c.bg }); }

test('private descendants and portalled sheet contents remain dark while the regular theme stays light', async () => {
  let normal: any; let privateScreen: any; let portal: any;
  await act(async () => {
    normal = create(React.createElement(Reader));
    privateScreen = create(React.createElement(ThemeOverride.Provider, { value: PRIVATE_THEME }, React.createElement(Sheet, { open: true, onClose: () => {}, children: React.createElement(Reader) })));
  });
  const contents = privateScreen.root.findByType('BottomSheetModal').props.children;
  // Reparent exactly as the portal host does, outside the route's provider.
  await act(async () => { portal = create(contents); });
  expect(portal.root.findByType('ThemeProbe').props).toMatchObject({ dark: true, bg: '#202124' });
  expect(normal.root.findByType('ThemeProbe').props).toMatchObject({ dark: false, bg: '#FFFFFF' });
  await act(async () => { normal.unmount(); privateScreen.unmount(); portal.unmount(); });
});
