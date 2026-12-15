import { useColorScheme } from 'react-native';
import { createContext, useContext } from 'react';

import { useApp } from '@/store/app';

import { radii, tokens, type } from './tokens';
import type { Colors } from './tokens';

export const ThemeOverride = createContext<{ dark: boolean; c: Colors } | null>(null);
export const PRIVATE_THEME = { dark: true, c: { ...tokens.dark, bg: '#202124', surface: '#292A2D', surface2: '#35363A', bubble: '#3C4043', border: '#44464B', text: '#E8EAED', textMuted: '#BDC1C6', accent: '#C4B5FD', accentText: '#202124' } };

export function useTheme() {
  const system = useColorScheme();
  const pref = useApp((s) => s.settings.theme);
  const override = useContext(ThemeOverride);
  const dark = pref === 'system' ? system !== 'light' : pref === 'dark';
  return { dark: override?.dark ?? dark, c: override?.c ?? (dark ? tokens.dark : tokens.light), s: (n: number) => n * 4, r: radii, t: type };
}

export type Theme = ReturnType<typeof useTheme>;
