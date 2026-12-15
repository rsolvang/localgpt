import { Camera, FileText, Image as ImageIcon } from 'lucide-react-native';
import { Text, View } from 'react-native';

import { PressableScale } from '@/components/ui/PressableScale';
import { Sheet } from '@/components/ui/Sheet';
import { useTheme } from '@/theme/useTheme';

export type AttachSource = 'camera' | 'library' | 'files';

export function AttachSheet({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (s: AttachSource) => void }) {
  const { c, t } = useTheme();
  const tiles: { key: AttachSource; label: string; icon: typeof Camera }[] = [
    { key: 'camera', label: 'Camera', icon: Camera },
    { key: 'library', label: 'Photos', icon: ImageIcon },
    { key: 'files', label: 'Files', icon: FileText },
  ];
  return (
    <Sheet open={open} onClose={onClose}>
      <View style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingTop: 4, paddingBottom: 8 }}>
        {tiles.map((x) => (
          <PressableScale
            key={x.key}
            haptic="tick"
            accessibilityRole="button"
            onPress={() => {
              onClose();
              setTimeout(() => onPick(x.key), 220); // let the sheet get out of the way first
            }}
            style={{ flex: 1, height: 92, borderRadius: 18, backgroundColor: c.surface2, alignItems: 'center', justifyContent: 'center', gap: 8 }}
          >
            <x.icon size={24} color={c.text} strokeWidth={1.8} />
            <Text style={[t.small, { color: c.text, fontFamily: 'Inter_500Medium' }]}>{x.label}</Text>
          </PressableScale>
        ))}
      </View>
    </Sheet>
  );
}
