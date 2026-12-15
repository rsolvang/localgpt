import { withBackgroundWork } from '@/lib/chatBackground';
import { clearSharedPayloads, getResolvedSharedPayloadsAsync, getSharedPayloads, type ResolvedSharePayload, type SharePayload } from 'expo-sharing';
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { create } from 'zustand';

export type SharedItem = SharePayload & Partial<Pick<ResolvedSharePayload, 'contentUri' | 'contentMimeType' | 'contentSize' | 'originalName'>>;

/** Payloads shared from other apps, waiting for the focused composer to take them. */
export const useSharedInbox = create<{ pending: SharedItem[] | null }>(() => ({ pending: null }));

const isText = (p: SharePayload) => p.shareType === 'text' || p.shareType === 'url';
let taking = false;

async function take() {
  const raw = getSharedPayloads();
  if (taking || !raw.length) return;
  taking = true;
  try {
    // only files need resolving (name/size); resolving a shared URL would fetch the page for nothing
    // resolving copies each file into the cache natively (off the JS thread); contentUri is that copy
    const items: SharedItem[] = raw.every(isText) ? raw : await withBackgroundWork('Importing shared files', getResolvedSharedPayloadsAsync).catch(() => raw);
    clearSharedPayloads();
    // a second share before the composer took the first must not drop it
    useSharedInbox.setState((s) => ({ pending: [...(s.pending ?? []), ...items] }));
  } finally {
    taking = false;
  }
}

/** Mount once (drawer layout): moves incoming Android share intents into the inbox. */
export function useShareReceiver() {
  useEffect(() => {
    take();
    const sub = AppState.addEventListener('change', (s) => s === 'active' && take());
    return () => sub.remove();
  }, []);
}
