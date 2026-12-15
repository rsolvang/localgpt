import * as Clipboard from 'expo-clipboard';
import * as WebBrowser from 'expo-web-browser';
import { AppWindow, ChevronRight, Copy, X } from 'lucide-react-native';
import { memo, useMemo, useState, type ComponentProps } from 'react';
import { Modal, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import WebView from 'react-native-webview';

import { Segmented } from '@/components/ui/Form';
import { IconButton } from '@/components/ui/IconButton';
import { PressableScale } from '@/components/ui/PressableScale';
import { artifactHtml, splitArtifacts, type Artifact } from '@/lib/artifacts';
import { hx } from '@/lib/haptics';
import { toast } from '@/store/ui';
import { useTheme } from '@/theme/useTheme';

import { Markdown } from './Markdown';

/** Assistant markdown with complete html/svg/react code blocks lifted out into artifact cards. */
export const ArtifactMarkdown = memo(function ArtifactMarkdown(props: ComponentProps<typeof Markdown>) {
  const segs = useMemo(() => splitArtifacts(props.text), [props.text]);
  if (segs.length === 1 && 'md' in segs[0]) return <Markdown {...props} />;
  return segs.map((s, i) =>
    'md' in s ? (
      <Markdown key={i} {...props} text={s.md} streaming={props.streaming && i === segs.length - 1} />
    ) : (
      <ArtifactCard key={i} artifact={s.artifact} />
    ),
  );
});

function ArtifactCard({ artifact }: { artifact: Artifact }) {
  const { c, t } = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={`Open ${artifact.title} preview`}
        haptic="light"
        onPress={() => setOpen(true)}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, marginBottom: 14, borderRadius: 14, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface }}
      >
        <View style={{ width: 40, height: 40, borderRadius: 10, backgroundColor: c.surface2, alignItems: 'center', justifyContent: 'center' }}>
          <AppWindow size={20} color={c.accent} strokeWidth={1.9} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[t.bodyMedium, { color: c.text }]} numberOfLines={1}>
            {artifact.title}
          </Text>
          <Text style={[t.small, { color: c.textMuted }]}>{artifact.kind === 'react' ? 'React' : artifact.lang.toUpperCase()} · Tap to preview</Text>
        </View>
        <ChevronRight size={18} color={c.textFaint} />
      </PressableScale>
      {open && <ArtifactViewer artifact={artifact} onClose={() => setOpen(false)} />}
    </>
  );
}

function ArtifactViewer({ artifact, onClose }: { artifact: Artifact; onClose: () => void }) {
  const { c, t } = useTheme();
  const insets = useSafeAreaInsets();
  const [mode, setMode] = useState<'preview' | 'code'>('preview');
  const html = useMemo(() => artifactHtml(artifact), [artifact]);
  const fenced = useMemo(() => '```' + artifact.lang + '\n' + artifact.code + '\n```', [artifact]);
  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: c.bg, paddingTop: insets.top }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, gap: 4 }}>
          <IconButton icon={X} label="Close preview" onPress={onClose} haptic="tick" />
          <Text style={[t.title, { color: c.text, flex: 1 }]} numberOfLines={1}>
            {artifact.title}
          </Text>
          <IconButton
            icon={Copy}
            label="Copy code"
            size={19}
            onPress={async () => {
              await Clipboard.setStringAsync(artifact.code);
              hx.success();
              toast('Code copied');
            }}
          />
        </View>
        <Segmented
          options={[
            { value: 'preview', label: 'Preview' },
            { value: 'code', label: 'Code' },
          ]}
          value={mode}
          onChange={setMode}
        />
        {/* the preview stays mounted under the code view so app state survives the toggle */}
        <View style={{ flex: 1, paddingBottom: insets.bottom, display: mode === 'preview' ? 'flex' : 'none' }}>
          <WebView
            source={{ html }}
            originWhitelist={['*']}
            // sandbox: no native bridge (no onMessage), no popups, no file access, no persistent storage,
            // and top-level navigation leaves the app's webview for the system browser
            incognito
            allowFileAccess={false}
            setSupportMultipleWindows={false}
            javaScriptCanOpenWindowsAutomatically={false}
            allowsLinkPreview={false}
            mediaPlaybackRequiresUserAction
            onShouldStartLoadWithRequest={(r) => {
              if (!r.isTopFrame || r.url.startsWith('about:') || r.url.startsWith('data:')) return true;
              if (/^https?:/.test(r.url)) WebBrowser.openBrowserAsync(r.url);
              return false;
            }}
            style={{ flex: 1, backgroundColor: '#fff' }}
          />
        </View>
        {mode === 'code' && (
          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 16 }}>
            <Markdown text={fenced} streaming={false} selectable />
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}
