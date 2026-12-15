import * as Clipboard from 'expo-clipboard';
import { Copy, Link2, RefreshCw, Share2, Trash } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Share, Text, View } from 'react-native';

import { PressableScale } from '@/components/ui/PressableScale';
import { Sheet, SheetDivider, SheetItem } from '@/components/ui/Sheet';
import type { ShareLink } from '@/lib/db';
import { hx } from '@/lib/haptics';
import { getShareLink, shareChat, shareIsStale, unshareChat } from '@/store/shares';
import { toast } from '@/store/ui';
import { useTheme } from '@/theme/useTheme';

type Busy = null | 'create' | 'update' | 'delete';

const ago = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Public link to a read-only copy of the chat: create, copy, share, update to the latest messages, delete. */
export function ShareSheet({ chatId, open, onClose }: { chatId: string | null; open: boolean; onClose: () => void }) {
  const { c, t } = useTheme();
  // keyed by chat so another chat's link never shows while this one loads
  const [loaded, setLoaded] = useState<{ chatId: string; link: ShareLink | null }>();
  const link = loaded && loaded.chatId === chatId ? loaded.link : undefined;
  const setLink = (l: ShareLink | null) => chatId && setLoaded({ chatId, link: l });
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);

  useEffect(() => {
    if (!open || !chatId) return;
    let live = true;
    getShareLink(chatId).then(async (l) => {
      const s = l ? await shareIsStale(l) : false;
      if (!live) return;
      setLoaded({ chatId, link: l });
      setStale(s);
    });
    return () => {
      live = false;
    };
  }, [open, chatId]);

  const run = async (kind: Exclude<Busy, null>, f: () => Promise<void>) => {
    if (busy) return;
    setBusy(kind);
    try {
      await f();
    } catch (e) {
      hx.error();
      toast((e as Error).message || 'Sharing failed', { kind: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const copy = async (url: string) => {
    await Clipboard.setStringAsync(url);
    hx.success();
    toast('Link copied');
  };

  const publish = (kind: 'create' | 'update') =>
    run(kind, async () => {
      const l = await shareChat(chatId!);
      setLink(l);
      setStale(false);
      if (kind === 'create') await copy(l.url);
      else toast('Link updated');
    });

  const remove = () =>
    run('delete', async () => {
      await unshareChat(chatId!);
      setLink(null);
      hx.success();
      toast('Link deleted');
    });

  const note = (s: string) => <Text style={[t.small, { color: c.textMuted, paddingHorizontal: 20, paddingBottom: 14 }]}>{s}</Text>;

  return (
    <Sheet open={open} onClose={onClose} title="Share chat">
      {link === undefined ? (
        <ActivityIndicator color={c.textMuted} style={{ paddingVertical: 28 }} />
      ) : link === null ? (
        <>
          {note('Anyone with the link can read this chat, including its images. Document contents, thinking and memories stay on your phone. Messages you send after sharing stay private until you update the link.')}
          <View style={{ paddingHorizontal: 20, paddingBottom: 8 }}>
            <PressableScale
              haptic="tick"
              accessibilityRole="button"
              accessibilityLabel="Create link"
              onPress={() => publish('create')}
              disabled={!!busy}
              style={{ height: 50, borderRadius: 25, backgroundColor: c.text, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }}
            >
              {busy === 'create' ? <ActivityIndicator color={c.bg} /> : <Link2 size={19} color={c.bg} strokeWidth={2.1} />}
              <Text style={[t.bodyMedium, { color: c.bg }]}>{busy === 'create' ? 'Uploading…' : 'Create link'}</Text>
            </PressableScale>
          </View>
        </>
      ) : (
        <>
          <PressableScale
            to={0.98}
            accessibilityRole="button"
            accessibilityLabel="Copy link"
            onPress={() => copy(link.url)}
            style={{ marginHorizontal: 20, marginBottom: 10, backgroundColor: c.surface2, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 10 }}
          >
            <Text selectable numberOfLines={1} style={[t.small, { color: c.text, flex: 1, fontFamily: 'JetBrainsMono_400Regular' }]}>
              {link.url.replace(/^https?:\/\//, '')}
            </Text>
            <Copy size={18} color={c.textMuted} strokeWidth={1.9} />
          </PressableScale>
          {note(stale ? `Shows the chat as of ${ago(link.updatedAt)}. Newer messages aren't in it yet.` : `Up to date · anyone with the link can read it.`)}
          <SheetItem icon={Share2} label="Share link…" onPress={() => Share.share({ message: link.url })} />
          {stale && (
            <SheetItem
              icon={RefreshCw}
              label={busy === 'update' ? 'Updating…' : 'Update with new messages'}
              onPress={() => publish('update')}
              right={busy === 'update' ? <ActivityIndicator color={c.textMuted} /> : null}
            />
          )}
          <SheetDivider />
          <SheetItem
            icon={Trash}
            label={busy === 'delete' ? 'Deleting…' : 'Delete link'}
            destructive
            onPress={remove}
            right={busy === 'delete' ? <ActivityIndicator color={c.danger} /> : null}
          />
        </>
      )}
    </Sheet>
  );
}
