import { create } from 'zustand';

export interface ToastMsg {
  id: number;
  message: string;
  kind: 'info' | 'error';
  action?: { label: string; onPress: () => void };
}

let n = 0;
export const useToast = create<{ current: ToastMsg | null }>(() => ({ current: null }));

export function toast(message: string, opts: { kind?: 'info' | 'error'; action?: ToastMsg['action'] } = {}) {
  useToast.setState({ current: { id: ++n, message, kind: opts.kind ?? 'info', action: opts.action } });
}
export const dismissToast = () => useToast.setState({ current: null });
