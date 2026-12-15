import { router } from 'expo-router';
import { useEffect } from 'react';

import { BrowserFullScreen } from '@/components/chat/BrowserLiveView';
import { useBrowserView } from '@/store/browserView';
import { PRIVATE_THEME, ThemeOverride } from '@/theme/useTheme';
import { StatusBar } from 'expo-status-bar';

const close = () => (router.canGoBack() ? router.back() : router.replace('/'));

export default function BrowserScreen() {
  const job = useBrowserView((s) => s.job);
  const privateChat = useBrowserView((s) => s.private);
  useEffect(() => {
    if (!job) close(); // the run ended or was replaced
  }, [job]);
  // leaving the screen, by any route, ends a manual session
  useEffect(() => () => useBrowserView.getState().onClose?.(), []);
  return job ? <ThemeOverride.Provider value={privateChat ? PRIVATE_THEME : null}>{privateChat && <StatusBar style="light" />}<BrowserFullScreen job={job} onClose={close} /></ThemeOverride.Provider> : null;
}
