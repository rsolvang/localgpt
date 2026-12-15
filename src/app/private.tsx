import { useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

import { PrivateScreen } from '@/components/private/PrivateScreen';
import { PRIVATE_THEME, ThemeOverride } from '@/theme/useTheme';
import { SheetBackGuard } from '@/components/ui/Sheet';

export default function PrivateRoute() {
  const params = useLocalSearchParams<{ new?: string }>();
  return <ThemeOverride.Provider value={PRIVATE_THEME}><SheetBackGuard.Provider value><StatusBar style="light" /><PrivateScreen key={params.new === 'chat' ? 'new' : 'history'} newChat={params.new === 'chat'} /></SheetBackGuard.Provider></ThemeOverride.Provider>;
}
