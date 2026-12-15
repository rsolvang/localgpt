import { keepWorkRunning } from '@/lib/chatBackground';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { ArrowLeft, ChevronDown, ChevronRight, Globe, Keyboard as KeyboardIcon, Maximize2, X, ZoomIn, ZoomOut } from 'lucide-react-native';
import { useContext, useEffect, useRef, useState } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { KeyboardAvoidingView, useKeyboardState } from 'react-native-keyboard-controller';
import Animated, { FadeIn, ReduceMotion, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withSpring, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import WebView, { type WebViewMessageEvent } from 'react-native-webview';

import { ImageViewer, type Rect as ViewRect } from '@/components/attachments/ImageViewer';
import { IconButton } from '@/components/ui/IconButton';
import { PressableScale } from '@/components/ui/PressableScale';
import { authHeaders } from '@/lib/auth';
import { type BrowseJob, editFor, isOver, type PageField, resumeBrowse, sendBrowserInput, stopBrowse, takeOver, track, viewUrl } from '@/lib/browser';
import { hostOf } from '@/lib/citations';
import type { Attachment } from '@/lib/db';
import { endBrowserView, openBrowserView, updateBrowserView } from '@/store/browserView';
import { toast } from '@/store/ui';
import { snappy } from '@/theme/motion';
import { useTheme } from '@/theme/useTheme';

import { Pulsing } from './Bits';
import { ChatSessionContext } from './ChatSessionContext';

const RADIUS = 18;

/** The card in the chat: as wide as the reply column, the page's shape (a desktop page shows whole), at most the top of a tall one. */
function useCardFrame(w?: number, h?: number) {
  const win = useWindowDimensions();
  const width = Math.min(win.width - 32, 420);
  const ratio = w && h ? Math.min(h / w, 0.9) : 0.625;
  return { width, height: Math.round(Math.min(width * ratio, win.height * 0.42)) };
}

const host = (url?: string) => (url && /^https?:/.test(url) ? hostOf(url) : undefined);

/** Browser tasks in a reply: the finished ones as their final page, the running one live. */
export function BrowserCards({ shots, job }: { shots: Attachment[]; job?: BrowseJob }) {
  if (!shots.length && !job) return null;
  return (
    <View style={{ gap: 14, marginBottom: 10 }}>
      {shots.map((a) => (
        <FinishedCard key={a.id} a={a} />
      ))}
      {job && <LiveCard job={job} />}
    </View>
  );
}

const statusLabel = (j: BrowseJob) =>
  j.status === 'needs_user' ? 'Needs you' : j.status === 'starting' || !j.id ? 'Starting browser' : j.steps.length ? `Step ${j.steps.length}` : 'Opening';

function LiveCard({ job }: { job: BrowseJob }) {
  const { c, t } = useTheme();
  const session = useContext(ChatSessionContext);
  const size = useCardFrame(job.width, job.height);
  const needsUser = job.status === 'needs_user';
  const openFull = () => {
    if (!job.id) return;
    if (session && !session.valid()) return;
    openBrowserView(job, undefined, !!session?.private);
    if (session) session.openBrowser(); else router.push('/browser');
  };
  useEffect(() => (isOver(job.status) ? endBrowserView(job.id) : updateBrowserView(job)), [job]);
  useEffect(() => () => endBrowserView(job.id), [job.id]);

  return (
    <View style={{ width: size.width, gap: 8 }}>
      <Pressable
        onPress={openFull}
        accessibilityRole="button"
        accessibilityLabel={`Browser, ${statusLabel(job)}. Opens it full screen, where you can take over`}
        style={{ ...size, borderRadius: RADIUS, overflow: 'hidden', backgroundColor: c.surface2, borderWidth: needsUser ? 2 : StyleSheet.hairlineWidth, borderColor: needsUser ? c.accent : c.border }}
      >
        {/* view-only: touches go to the Pressable, so drags still scroll the chat */}
        {!!job.id && (
          <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            <WebView
              key={job.id}
              source={{ uri: viewUrl(job, true), headers: authHeaders(viewUrl(job, true)) }}
              style={{ flex: 1, backgroundColor: c.surface2 }}
              scrollEnabled={false}
              overScrollMode="never"
              cacheEnabled={false}
              incognito
              setSupportMultipleWindows={false}
              onShouldStartLoadWithRequest={(r) => r.url.startsWith(viewUrl(job))}
            />
          </View>
        )}
        <View pointerEvents="none" style={{ position: 'absolute', top: 10, left: 10, right: 10, flexDirection: 'row', justifyContent: 'space-between' }}>
          <Animated.View
            entering={FadeIn.duration(200)}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 7, height: 28, paddingHorizontal: 11, borderRadius: 14, backgroundColor: needsUser ? c.accent : 'rgba(0,0,0,0.6)' }}
          >
            {!needsUser && <Beacon />}
            <Text style={{ color: needsUser ? c.accentText : '#fff', fontFamily: 'Inter_500Medium', fontSize: 12.5 }} accessibilityLiveRegion="polite">
              {statusLabel(job)}
            </Text>
          </Animated.View>
          {!!job.id && (
            <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center' }}>
              <Maximize2 size={14} color="#fff" />
            </View>
          )}
        </View>
      </Pressable>
      {needsUser ? (
        <Animated.View entering={FadeIn.duration(180)} style={{ backgroundColor: c.surface, borderRadius: 14, padding: 12, gap: 10 }} accessibilityLiveRegion="polite">
          <Text style={[t.small, { color: c.text }]}>{job.reason ?? 'The browser needs you.'}</Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <SmallButton label="Open browser" primary onPress={openFull} />
            <SmallButton label="Continue" onPress={() => resumeBrowse(job)} />
          </View>
        </Animated.View>
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 2 }}>
          <View style={{ flex: 1 }}>
            <Pulsing style={[t.small, { color: c.textMuted }]}>{job.steps.at(-1)?.text ?? job.task}</Pulsing>
            <Text numberOfLines={1} style={[t.caption, { color: c.textFaint, fontFamily: 'Inter_400Regular' }]}>
              {host(job.url) ? `${host(job.url)} · tap to watch or take over` : 'Tap to watch or take over'}
            </Text>
          </View>
          {!!job.id && <SmallButton label="Stop" onPress={() => stopBrowse(job)} />}
        </View>
      )}
    </View>
  );
}

function SmallButton({ label, onPress, primary }: { label: string; onPress: () => void; primary?: boolean }) {
  const { c, t } = useTheme();
  return (
    <PressableScale
      haptic="tick"
      onPress={onPress}
      accessibilityRole="button"
      style={{ height: 36, paddingHorizontal: 14, borderRadius: 18, justifyContent: 'center', backgroundColor: primary ? c.accent : c.surface2 }}
    >
      <Text style={[t.small, { color: primary ? c.accentText : c.text, fontFamily: 'Inter_500Medium' }]}>{label}</Text>
    </PressableScale>
  );
}

/**
 * The live page filling the screen, a desktop page fitted to width. Pinch zooms and a drag pans the zoomed page (past
 * its edge, or unzoomed, it scrolls the real page); taps go to the real browser (and pause the agent). Tapping a text
 * field on the page zooms to it and brings up the phone keyboard; what you type is mirrored into it as keystrokes.
 */
export function BrowserFullScreen({ job, onClose }: { job: BrowseJob; onClose: () => void }) {
  const { c, t } = useTheme();
  const insets = useSafeAreaInsets();
  const web = useRef<WebView>(null);
  const input = useRef<TextInput>(null);
  const [field, setField] = useState<PageField | null>(null);
  // a fresh input per page field: Android drops focus when a focused input turns secure (password) or back
  const [fieldKey, setFieldKey] = useState(0);
  const [text, setText] = useState('');
  const [zoomed, setZoomed] = useState(false);
  const sent = useRef(''); // what the page's field holds, as far as we've told it
  const queue = useRef(Promise.resolve());
  const keyboardUp = useKeyboardState((s) => s.isVisible);
  const needsUser = job.status === 'needs_user';
  // edits must reach the page in order, one at a time
  const enqueue = (f: () => Promise<unknown>) => void (queue.current = queue.current.then(f, f).then(() => {}));

  // the chat composer underneath must not keep focus, or typing lands there unseen
  useEffect(() => Keyboard.dismiss(), []);
  useEffect(() => {
    if (!fieldKey) return;
    const t = setTimeout(() => input.current?.focus(), 120);
    return () => clearTimeout(t);
  }, [fieldKey]);

  const openField = (f: PageField) => {
    setField(f);
    setFieldKey((k) => k + 1);
    setText(f.value);
    sent.current = f.value;
    const at = { top: Number(f.top) || 0, left: Number(f.left) || 0, right: Number(f.right) || 0 };
    web.current?.injectJavaScript(`window.typing(true, ${JSON.stringify(at)}); true;`);
  };
  const closeField = () => {
    setField(null);
    Keyboard.dismiss();
    web.current?.injectJavaScript('window.typing(false); true;');
  };
  const onMessage = (e: WebViewMessageEvent) => {
    let m: { type: string; field?: PageField | null; zoomed?: boolean };
    try {
      m = JSON.parse(e.nativeEvent.data);
    } catch {
      return;
    }
    if (m.type === 'zoom') setZoomed(!!m.zoomed);
    if (m.type !== 'field') return;
    if (m.field) openField(m.field);
    else closeField();
  };
  const onChange = (next: string) => {
    setText(next);
    const edit = editFor(sent.current, next);
    sent.current = next;
    if (edit.backspaces || edit.text) enqueue(() => sendBrowserInput(job, { type: 'edit', ...edit }));
  };

  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: c.bg, paddingTop: insets.top }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, paddingRight: 12, gap: 4, minHeight: 56 }}>
          <IconButton icon={X} label="Close" onPress={onClose} haptic="tick" />
          <View style={{ flex: 1 }}>
            <Text style={[t.bodyMedium, { color: c.text }]} numberOfLines={1}>
              {host(job.url) ?? 'Browser'}
            </Text>
            <Text style={[t.caption, { color: c.textMuted, fontFamily: 'Inter_400Regular' }]} numberOfLines={1}>
              {job.manual ? 'You’re in control' : needsUser ? 'Paused · you’re in control' : `${statusLabel(job)} · ${job.steps.at(-1)?.text ?? job.task}`}
            </Text>
          </View>
          {job.manual ? <SmallButton label="Done" primary onPress={() => resumeBrowse(job)} /> : <SmallButton label="Stop" onPress={() => stopBrowse(job)} />}
        </View>
        {needsUser && !job.manual && !field && (
          <Animated.View entering={FadeIn.duration(160)} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 12, marginBottom: 8, padding: 10, paddingLeft: 14, borderRadius: 14, backgroundColor: c.surface }}>
            <Text style={[t.small, { color: c.text, flex: 1 }]}>{job.reason ?? 'The browser needs you.'}</Text>
            <SmallButton label="Continue" primary onPress={() => resumeBrowse(job)} />
          </Animated.View>
        )}
        <View style={{ flex: 1, backgroundColor: '#000' }}>
          <WebView
            ref={web}
            key={job.id}
            source={{ uri: viewUrl(job), headers: authHeaders(viewUrl(job)) }}
            style={{ flex: 1, backgroundColor: '#000' }}
            scrollEnabled={false}
            overScrollMode="never"
            cacheEnabled={false}
            incognito
            setSupportMultipleWindows={false}
            onMessage={onMessage}
            onShouldStartLoadWithRequest={(r) => r.url.startsWith(viewUrl(job))}
          />
        </View>
        {field ? (
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 4, paddingLeft: 10, paddingRight: 4, paddingTop: 8, paddingBottom: keyboardUp ? 8 : insets.bottom + 8, backgroundColor: c.bg }}>
            <TextInput
              key={fieldKey}
              ref={input}
              autoFocus
              value={text}
              onChangeText={onChange}
              onSubmitEditing={() => {
                enqueue(() => sendBrowserInput(job, { type: 'key', key: 'Enter' }));
                closeField();
              }}
              placeholder={field.hint || 'Type here'}
              placeholderTextColor={c.textFaint}
              secureTextEntry={field.password}
              multiline={field.multiline}
              submitBehavior={field.multiline ? 'newline' : 'submit'}
              returnKeyType={field.multiline ? 'default' : 'go'}
              autoCapitalize={field.kind === 'email' || field.kind === 'url' || field.password ? 'none' : 'sentences'}
              autoCorrect={!field.password && field.kind !== 'email' && field.kind !== 'url'}
              keyboardType={field.kind === 'email' ? 'email-address' : field.kind === 'url' ? 'url' : field.kind === 'tel' ? 'phone-pad' : field.kind === 'number' ? 'numeric' : 'default'}
              style={[t.body, { flex: 1, minHeight: 44, maxHeight: 120, borderRadius: 22, paddingHorizontal: 16, paddingVertical: 10, backgroundColor: c.surface2, color: c.text }]}
              accessibilityLabel="Text for the field on the page"
            />
            <IconButton icon={ChevronDown} label="Hide the keyboard" onPress={closeField} haptic="tick" />
          </View>
        ) : (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingTop: 6, paddingBottom: insets.bottom + 6, backgroundColor: c.bg }}>
            <IconButton icon={ArrowLeft} label="Back to the previous page" onPress={() => sendBrowserInput(job, { type: 'back' })} haptic="tick" />
            <IconButton
              icon={KeyboardIcon}
              label="Type into the page"
              onPress={() => openField({ value: '', password: false, multiline: false, hint: 'Type into the page', kind: '', top: 0 })}
              haptic="tick"
            />
            <IconButton
              icon={zoomed ? ZoomOut : ZoomIn}
              label={zoomed ? 'Fit the page to the screen' : 'Zoom in'}
              onPress={() => web.current?.injectJavaScript(zoomed ? 'window.fit(); true;' : 'window.zoom(); true;')}
              haptic="tick"
            />
            <Text style={[t.caption, { color: c.textFaint, fontFamily: 'Inter_400Regular', flex: 1, textAlign: 'right', paddingRight: 8 }]} numberOfLines={1}>
              Pinch to zoom · drag to scroll
            </Text>
          </View>
        )}
    </KeyboardAvoidingView>
  );
}

const DONE_LABEL: Record<string, string> = { done: 'Done', stopped: 'Stopped', error: 'Failed' };

/** A finished browser task: its final page, and the steps it took. */
function FinishedCard({ a }: { a: Attachment }) {
  const { c, t } = useTheme();
  const session = useContext(ChatSessionContext);
  const b = a.meta!.browse!;
  const size = useCardFrame(a.width, a.height);
  const [open, setOpen] = useState(false);
  const [viewer, setViewer] = useState<{ rect: ViewRect | null } | null>(null);
  const ref = useRef<View>(null);
  const chevron = useAnimatedStyle(() => ({ transform: [{ rotate: withSpring(open ? '90deg' : '0deg', snappy) }] }), [open]);
  const where = host(b.url);
  const n = b.steps.length;
  const [opening, setOpening] = useState(false);

  const reopen = async () => {
    if (!b.base || !b.id || opening) return;
    setOpening(true);
    let release = keepWorkRunning('Browser session');
    try {
      const job = await takeOver(b.base, b.id, b.task);
      if (session && !session.valid()) { void stopBrowse(job).catch(() => {}); return; }
      const ctl = new AbortController();
      openBrowserView(job, () => ctl.abort(), !!session?.private); // leaving the screen ends the session on the agent too
      if (session) session.openBrowser(); else router.push('/browser');
      const finish = release;
      release = () => {};
      track(job, ctl.signal, updateBrowserView)
        .catch(() => {})
        .finally(() => { finish(); endBrowserView(job.id); });
    } catch (e: any) {
      toast(e?.message ?? 'Couldn’t open the browser', { kind: 'error' });
    } finally {
      release();
      setOpening(false);
    }
  };

  return (
    <View style={{ width: size.width, gap: 8 }}>
      <Pressable
        ref={ref}
        onPress={() => (ref.current ? ref.current.measureInWindow((x, y, width, height) => setViewer({ rect: { x, y, width, height } })) : setViewer({ rect: null }))}
        accessibilityRole="imagebutton"
        accessibilityLabel={`Final page${where ? ` on ${where}` : ''}. Opens full screen`}
        style={{ ...size, borderRadius: RADIUS, overflow: 'hidden', backgroundColor: c.surface2, borderWidth: StyleSheet.hairlineWidth, borderColor: c.border }}
      >
        <Image source={{ uri: a.uri }} style={StyleSheet.absoluteFill} contentFit="cover" contentPosition="top" transition={{ duration: 300, effect: 'cross-dissolve' }} />
      </Pressable>
      <Pressable
        onPress={() => n && setOpen((v) => !v)}
        accessibilityRole="button"
        accessibilityLabel={`Browser task, ${DONE_LABEL[b.status] ?? b.status}, ${n} steps`}
        accessibilityHint={n ? (open ? 'Hides the steps' : 'Shows the steps') : undefined}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 2, minHeight: 28 }}
      >
        <Globe size={14} color={c.textMuted} />
        <Text numberOfLines={1} style={[t.small, { color: c.textMuted, flexShrink: 1 }]}>
          {[where, DONE_LABEL[b.status] ?? b.status, n ? `${n} step${n === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ')}
        </Text>
        {n > 0 && (
          <Animated.View style={chevron}>
            <ChevronRight size={14} color={c.textFaint} />
          </Animated.View>
        )}
        <View style={{ flex: 1 }} />
        {!!b.base && !!b.id && (
          <Pressable onPress={reopen} hitSlop={10} accessibilityRole="button" accessibilityLabel="Open the browser on this page and take over">
            <Text style={[t.small, { color: c.accent, fontFamily: 'Inter_500Medium' }]}>{opening ? 'Opening…' : 'Open browser'}</Text>
          </Pressable>
        )}
      </Pressable>
      {open && (
        <Animated.View entering={FadeIn.duration(160)} style={{ gap: 4, paddingHorizontal: 2 }}>
          {b.steps.map((s, i) => (
            <View key={i} style={{ flexDirection: 'row', gap: 8 }}>
              <Text style={[t.caption, { color: c.textFaint, width: 18, textAlign: 'right', lineHeight: 20 }]}>{i + 1}</Text>
              <Text style={[t.small, { color: c.textMuted, flex: 1 }]}>{s}</Text>
            </View>
          ))}
        </Animated.View>
      )}
      {viewer && <ImageViewer images={[a]} start={0} origin={viewer.rect} onClose={() => setViewer(null)} />}
    </View>
  );
}

function Beacon() {
  const { c } = useTheme();
  const o = useSharedValue(1);
  useEffect(() => {
    o.set(withRepeat(withSequence(withTiming(0.3, { duration: 650 }), withTiming(1, { duration: 650 })), -1, false, undefined, ReduceMotion.System));
  }, [o]);
  const st = useAnimatedStyle(() => ({ opacity: o.value }));
  return <Animated.View style={[{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.accent }, st]} />;
}
