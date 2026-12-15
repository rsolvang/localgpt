export const tokens = {
  dark: {
    bg: '#0D0D0D',
    surface: '#171717',
    surface2: '#212121',
    border: '#2A2A2A',
    text: '#ECECEC',
    textMuted: '#A3A3A3',
    textFaint: '#6B6B6B',
    accent: '#7AA2FF',
    accentText: '#0D0D0D',
    danger: '#FF6B6B',
    success: '#4ADE80',
    scrim: 'rgba(0,0,0,0.55)',
    bubble: '#2A2A2A',
  },
  light: {
    bg: '#FFFFFF',
    surface: '#F7F7F8',
    surface2: '#EFEFF1',
    border: '#E5E5E7',
    text: '#0D0D0D',
    textMuted: '#5D5D63',
    textFaint: '#9A9AA1',
    accent: '#2F6BFF',
    accentText: '#FFFFFF',
    danger: '#D93D3D',
    success: '#16A34A',
    scrim: 'rgba(0,0,0,0.35)',
    bubble: '#F1F1F3',
  },
};

export type Colors = typeof tokens.dark;

export const radii = { sm: 8, md: 12, lg: 20, xl: 28, pill: 999 };

export const type = {
  body: { fontFamily: 'Inter_400Regular', fontSize: 16, lineHeight: 24 },
  bodyMedium: { fontFamily: 'Inter_500Medium', fontSize: 16, lineHeight: 24 },
  small: { fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 20 },
  caption: { fontFamily: 'Inter_500Medium', fontSize: 12, lineHeight: 16 },
  title: { fontFamily: 'Inter_600SemiBold', fontSize: 17, lineHeight: 22 },
  display: { fontFamily: 'Inter_600SemiBold', fontSize: 28, lineHeight: 34, letterSpacing: -0.4 },
  mono: { fontFamily: 'JetBrainsMono_400Regular', fontSize: 13.5, lineHeight: 20 },
} as const;
