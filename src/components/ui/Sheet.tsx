import { BottomSheetBackdrop, type BottomSheetBackdropProps, BottomSheetModal, BottomSheetScrollView, BottomSheetView } from '@gorhom/bottom-sheet';
import { usePreventRemove } from 'expo-router/react-navigation';
import type { LucideIcon } from 'lucide-react-native';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef } from 'react';
import { BackHandler, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemeOverride, useTheme } from '@/theme/useTheme';
import { ChatSessionContext } from '@/components/chat/ChatSessionContext';

import { PressableScale } from './PressableScale';

/**
 * Pushed stack screens (settings, call) wrap their content in this so Android back closes an open sheet
 * instead of popping the screen — native-stack consumes hardware back before BackHandler sees it.
 */
export const SheetBackGuard = createContext(false);

type Props = {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  /** long lists: fixed snap points + scroll view */
  scroll?: boolean;
};

/** Controlled bottom sheet with themed surface and fading scrim. */
export function Sheet({ open, onClose, title, children, scroll }: Props) {
  const ref = useRef<BottomSheetModal>(null);
  const { c, t } = useTheme();
  const themeOverride = useContext(ThemeOverride);
  const chatSession = useContext(ChatSessionContext);
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();

  const shown = useRef(false);
  const dismissing = useRef(false);
  useEffect(() => {
    if (open) {
      shown.current = true;
      ref.current?.present();
    } else if (shown.current) {
      shown.current = false;
      dismissing.current = true;
      ref.current?.dismiss();
    }
  }, [open]);

  // A programmatic dismiss finishes (and fires onDismiss) after its animation. If the sheet was reopened or another
  // sheet took over in the meantime, that late event must not report a user close, and a reopen must survive the unmount.
  const handleDismiss = () => {
    if (!dismissing.current) return onClose();
    dismissing.current = false;
    if (shown.current) ref.current?.present();
  };

  // Android back closes the sheet instead of leaving the screen; BackHandler covers non-stack contexts (drawer, root).
  const guard = useContext(SheetBackGuard);
  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [open, onClose]);

  const backdrop = useCallback(
    (p: BottomSheetBackdropProps) => <BottomSheetBackdrop {...p} appearsOnIndex={0} disappearsOnIndex={-1} opacity={0.5} pressBehavior="close" />,
    [],
  );

  const header = title ? (
    <Text style={[t.title, { color: c.text, paddingHorizontal: 20, paddingTop: 4, paddingBottom: 12 }]} accessibilityRole="header">
      {title}
    </Text>
  ) : null;

  return (
    <>
      {guard && <PreventRemove open={open} onClose={onClose} />}
      <BottomSheetModal
        ref={ref}
        onDismiss={handleDismiss}
        onChange={(i) => i >= 0 && (dismissing.current = false)}
        backdropComponent={backdrop}
        backgroundStyle={{ backgroundColor: c.surface, borderRadius: 24 }}
        handleIndicatorStyle={{ backgroundColor: c.textFaint, width: 36, height: 4 }}
        enableDynamicSizing
        maxDynamicContentSize={height * 0.88}
        enablePanDownToClose
      >
        <ThemeOverride.Provider value={themeOverride}><ChatSessionContext.Provider value={chatSession}>{scroll ? (
          <BottomSheetScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}>
            {header}
            {children}
          </BottomSheetScrollView>
        ) : (
          <BottomSheetView style={{ paddingBottom: insets.bottom + 12 }}>
            {header}
            {children}
          </BottomSheetView>
        )}</ChatSessionContext.Provider></ThemeOverride.Provider>
      </BottomSheetModal>
    </>
  );
}

/** Blocks leaving the screen while the sheet is open (native-stack consumes hardware back before BackHandler). */
function PreventRemove({ open, onClose }: { open: boolean; onClose: () => void }) {
  usePreventRemove(open, onClose);
  return null;
}

export function SheetItem({
  icon: Icon,
  label,
  onPress,
  destructive,
  selected,
  right,
}: {
  icon?: LucideIcon;
  label: string;
  onPress: () => void;
  destructive?: boolean;
  selected?: boolean;
  right?: ReactNode;
}) {
  const { c, t } = useTheme();
  const color = destructive ? c.danger : c.text;
  return (
    <PressableScale
      to={0.98}
      haptic="tick"
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 52, paddingHorizontal: 20 }}
    >
      {Icon && <Icon size={20} color={color} strokeWidth={1.9} />}
      <Text style={[t.body, { color, flex: 1 }]} numberOfLines={1}>
        {label}
      </Text>
      {right}
    </PressableScale>
  );
}

export const SheetDivider = () => {
  const { c } = useTheme();
  return <View style={{ height: 1, backgroundColor: c.border, marginVertical: 6, marginHorizontal: 20 }} />;
};
