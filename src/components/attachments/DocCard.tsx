import * as Clipboard from 'expo-clipboard';
import * as Sharing from 'expo-sharing';
import { Copy, ExternalLink, Info } from 'lucide-react-native';
import { useState } from 'react';
import { Text, View } from 'react-native';

import { DocBadge, fmtSize } from '@/components/composer/AttachmentTray';
import { PressableScale } from '@/components/ui/PressableScale';
import { Sheet, SheetItem } from '@/components/ui/Sheet';
import type { Attachment } from '@/lib/db';
import { hx } from '@/lib/haptics';
import { toast } from '@/store/ui';
import { useTheme } from '@/theme/useTheme';

export const docSubtitle = (a: Attachment) => {
  const m = a.meta;
  if (m?.scanned) return `Scanned · ${m.pages ?? '?'} page${m.pages === 1 ? '' : 's'}`;
  const base = m?.pages ? `${a.name.split('.').pop()?.toUpperCase()} · ${m.pages} page${m.pages === 1 ? '' : 's'}` : fmtSize(a.size);
  return m?.truncated ? `${base} · partly included` : base;
};

export function DocCard({ a }: { a: Attachment }) {
  const { c, t } = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <>
      <PressableScale
        haptic="tick"
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`${a.name}, ${docSubtitle(a)}`}
        style={{
          width: 240,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          padding: 10,
          borderRadius: 16,
          backgroundColor: c.surface,
          borderWidth: 1,
          borderColor: c.border,
        }}
      >
        <DocBadge name={a.name} size={40} />
        <View style={{ flex: 1 }}>
          <Text style={[t.small, { color: c.text, fontFamily: 'Inter_500Medium' }]} numberOfLines={1} ellipsizeMode="middle">
            {a.name}
          </Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            {a.meta?.truncated && <Info size={11} color={c.textMuted} />}
            <Text style={[t.caption, { color: c.textMuted, fontFamily: 'Inter_400Regular' }]} numberOfLines={1}>
              {docSubtitle(a)}
            </Text>
          </View>
        </View>
      </PressableScale>
      <Sheet open={open} onClose={() => setOpen(false)} title={a.name} scroll>
        <Text style={[t.caption, { color: c.textMuted, fontFamily: 'Inter_400Regular', paddingHorizontal: 20, marginTop: -6, marginBottom: 10 }]}>
          {docSubtitle(a)}
        </Text>
        <SheetItem
          icon={ExternalLink}
          label="Open"
          onPress={() => {
            setOpen(false);
            Sharing.shareAsync(a.uri, { mimeType: a.mime }).catch(() => toast("Couldn't open the file", { kind: 'error' }));
          }}
        />
        {!!a.text && !a.meta?.scanned && (
          <SheetItem
            icon={Copy}
            label="Copy text"
            onPress={async () => {
              await Clipboard.setStringAsync(a.text ?? '');
              hx.success();
              setOpen(false);
              toast('Text copied');
            }}
          />
        )}
        {!!a.text && !a.meta?.scanned && (
          <View style={{ margin: 16, marginTop: 8, padding: 14, borderRadius: 12, backgroundColor: c.surface2 }}>
            <Text selectable style={[t.small, { color: c.textMuted, lineHeight: 20 }]}>
              {a.text.slice(0, 3000)}
              {a.text.length > 3000 ? '…' : ''}
            </Text>
          </View>
        )}
      </Sheet>
    </>
  );
}
