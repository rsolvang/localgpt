import { ReduceMotion } from 'react-native-reanimated';

export const spring = { damping: 18, stiffness: 220, reduceMotion: ReduceMotion.System } as const;
export const snappy = { damping: 22, stiffness: 320, reduceMotion: ReduceMotion.System } as const;
export const fade = { duration: 180, reduceMotion: ReduceMotion.System } as const;
