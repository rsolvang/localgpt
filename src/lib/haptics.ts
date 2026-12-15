import * as Haptics from 'expo-haptics';

import { useApp } from '@/store/app';

const on = () => useApp.getState().settings.haptics;

/** Haptic vocabulary: tick = toggles/morphs, light = sends/long-press, success/error = outcomes. */
export const hx = {
  tick: () => on() && Haptics.selectionAsync().catch(() => {}),
  light: () => on() && Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {}),
  medium: () => on() && Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {}),
  success: () => on() && Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {}),
  error: () => on() && Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {}),
};
