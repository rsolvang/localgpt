import { withBackgroundWork } from '@/lib/chatBackground';
import { ImageIcon, Mic, Plus } from 'lucide-react-native';
import { File, Paths } from 'expo-file-system';
import { useIsFocused } from 'expo-router';
import { forwardRef, useContext, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { Keyboard, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { IconButton } from '@/components/ui/IconButton';
import { ChatSessionContext } from '@/components/chat/ChatSessionContext';
import { type SharedItem, useSharedInbox } from '@/components/useShareIntake';
import { sharedText } from '@/lib/sharedText';
import { useStt } from '@/components/useStt';
import {
  deleteAttachmentFiles,
  type Draft,
  inCache,
  type Incoming,
  MAX_IMAGES,
  normalizeImage,
  pickFiles,
  pickImages,
  processDocument,
  stageDocument,
} from '@/lib/attachments';
import { kindForFile, nameForFile, transcribeTimeout, whisperName } from '@/lib/extract';
import { hx } from '@/lib/haptics';
import { newId } from '@/lib/ids';
import { transcribeFile } from '@/lib/stt';
import { pdfApi } from '@/pdf/PdfWorker';
import { useApp } from '@/store/app';
import { toast } from '@/store/ui';
import { useTheme } from '@/theme/useTheme';

import { ActionButton, type ActionMode } from './ActionButton';
import { type AttachSource, AttachSheet } from './AttachSheet';
import { AttachmentTray, type Clip } from './AttachmentTray';
import { DictationBar } from './DictationBar';
import { ToolChip } from './ToolChip';

/** Lets the new tray chips paint before heavy work starts on the JS thread. */
const afterPaint = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));

/** The tool the user picked for the next message, if any. */
export type ComposerTool = 'image' | null;

export interface ComposerHandle {
  setText(t: string): void;
  focus(): void;
  setTool(t: ComposerTool): void;
  attach(source: AttachSource): void;
}

type Props = {
  streaming: boolean;
  keyboardOpen: boolean;
  onSend: (text: string, drafts: Draft[], tool: ComposerTool) => void | Promise<void>;
  onStop: () => void;
  onCall?: () => void;
  onUnsavedWorkChange?: (unsaved: boolean) => void;
};

export const Composer = forwardRef<ComposerHandle, Props>(function Composer({ streaming, keyboardOpen, onSend, onStop, onCall, onUnsavedWorkChange }, ref) {
  const { c, t } = useTheme();
  const session = useContext(ChatSessionContext);
  const runNative = <T,>(work: () => Promise<T>) => session ? session.runNative(work) : work();
  const insets = useSafeAreaInsets();
  const imagesOn = useApp((s) => !!s.settings.imageUrl?.trim());
  const [text, setText] = useState('');
  const [tool, setTool] = useState<ComposerTool>(null);
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [clips, setClips] = useState<Clip[]>([]);
  const [sheet, setSheet] = useState(false);
  const input = useRef<TextInput>(null);
  // ids removed from the tray while still processing: their results are dropped and files deleted
  const removed = useRef(new Set<string>());
  // audio is transcribed one file at a time, so several shared clips land in the prompt in order
  const whisperQueue = useRef<Promise<void>>(Promise.resolve());
  const clipFiles = useRef(new Map<string, string>());
  const stt = useStt({ keepFailed: true, background: !session });
  const dictating = stt.state !== 'idle';
  // Report before lifecycle events can discard the composer, including failed takes.
  const unsaved = dictating || !!text || drafts.length > 0 || clips.length > 0 || saving;
  useLayoutEffect(() => { onUnsavedWorkChange?.(unsaved); }, [onUnsavedWorkChange, unsaved]);

  const patchDraft = (id: string, p: Partial<Draft>) => setDrafts((d) => d.map((x) => (x.id === id ? { ...x, ...p } : x)));

  const addDocuments = (picked: Draft[]) => {
    if (!picked.length) return;
    setDrafts((d) => [...d, ...picked]);
    const { server } = useApp.getState();
    // documents in one message share half the context window
    const docCount = drafts.filter((d) => d.kind === 'document').length + picked.length;
    const budget = Math.floor(((server?.nCtx ?? 8192) * 0.5) / Math.max(1, docCount));
    for (const p of picked.filter((x) => x.status === 'processing')) {
      withBackgroundWork('Reading document', () => afterPaint()
        .then(() => processDocument(p, budget, pdfApi, { vision: server?.vision, onProgress: (progress) => patchDraft(p.id, { progress }) }))
        .then((done) => {
          if (removed.current.has(done.id)) return deleteAttachmentFiles([done.uri, ...(done.extraImages ?? []).map((x) => x.uri)]);
          if (done.status === 'error') hx.error();
          setDrafts((d) => d.map((x) => (x.id === done.id ? done : x)));
        }));
    }
  };

  const dropClip = (id: string) => {
    const f = clipFiles.current.get(id);
    if (f) deleteAttachmentFiles([f]);
    clipFiles.current.delete(id);
    setClips((cs) => cs.filter((c) => c.id !== id));
  };
  const transcribe = (clip: Clip) => {
    removed.current.delete(clip.id);
    setClips((cs) => (cs.some((c) => c.id === clip.id) ? cs.map((c) => (c.id === clip.id ? { ...clip, status: 'processing' } : c)) : [...cs, clip]));
    whisperQueue.current = withBackgroundWork('Transcribing audio', () => whisperQueue.current.then(async () => {
      if (removed.current.has(clip.id)) return;
      try {
        const { whisperUrl, whisperModel } = useApp.getState().settings;
        if (!whisperUrl?.trim()) throw new Error('Set a Whisper server in Settings to transcribe audio');
        let local = clipFiles.current.get(clip.id);
        if (!local) {
          // our own copy with a real audio extension: share/picker names can lack one, and a content:// grant may lapse
          const dest = new File(Paths.cache, `clip-${clip.id}.${whisperName(clip.name).split('.').pop()}`);
          const src = new File(clip.uri);
          await (inCache(clip.uri) ? src.move(dest) : src.copy(dest));
          local = dest.uri;
          clipFiles.current.set(clip.id, local);
        }
        const said = await transcribeFile(local, { whisperUrl, whisperModel }, undefined, whisperName(clip.name), transcribeTimeout(clip.size));
        const gone = removed.current.has(clip.id);
        dropClip(clip.id);
        if (gone) return;
        if (said) appendText(said);
        else toast(`No speech found in ${clip.name}`);
      } catch (e: any) {
        if (removed.current.has(clip.id)) return dropClip(clip.id);
        hx.error();
        const error = e?.message ?? 'Transcription failed';
        setClips((cs) => cs.map((c) => (c.id === clip.id ? { ...c, status: 'error', error } : c)));
        toast(error, { kind: 'error', action: { label: 'Retry', onPress: () => transcribe(clip) } });
      }
    }));
  };
  const remove = (id: string) => {
    removed.current.add(id);
    const d = drafts.find((x) => x.id === id);
    if (d && d.status !== 'processing') deleteAttachmentFiles([d.uri, ...(d.extraImages ?? []).map((x) => x.uri)]);
    setDrafts((ds) => ds.filter((x) => x.id !== id));
    if (clips.some((c) => c.id === id && c.status === 'error')) dropClip(id);
    else setClips((cs) => cs.filter((c) => c.id !== id));
  };

  /** Files from the picker or a share: audio is transcribed into the prompt, the rest become document drafts. */
  const intake = (files: Incoming[]) => {
    const docs: Draft[] = [];
    for (const f of files) {
      if (kindForFile(f.name, f.mime) === 'audio') transcribe({ id: newId(), name: f.name, uri: f.uri, size: f.size, status: 'processing' });
      else docs.push(stageDocument(f));
    }
    addDocuments(docs);
  };
  const addImages = (imgs: Draft[]) => {
    if (!imgs.length) return;
    if (useApp.getState().server?.vision === false) toast("This model can't see images");
    setDrafts((d) => [...d, ...imgs]);
  };
  const appendText = (t: string) => setText((cur) => (cur.trim() ? `${cur.trimEnd()}\n\n${t}` : t));

  const attach = async (source: AttachSource) => {
    try {
      if (source === 'files') return intake(await runNative(pickFiles));
      const used = drafts.filter((d) => d.kind === 'image').length;
      if (used >= MAX_IMAGES) return toast(`Up to ${MAX_IMAGES} images per message`);
      addImages(await runNative(() => pickImages(source, MAX_IMAGES - used)));
    } catch (e: any) {
      if (e?.name === 'AbortError') return;
      toast(e?.message ?? "Couldn't add that", { kind: 'error' });
    }
  };

  /** Content shared from another app: text goes into the prompt, audio is transcribed, files become attachments. */
  const receiveShared = async (items: SharedItem[]) => {
    const files: Incoming[] = [];
    const imgs: Incoming[] = [];
    for (const p of items) {
      const uri = p.contentUri ?? p.value;
      const mime = p.contentMimeType ?? p.mimeType ?? '';
      if (p.shareType === 'text' || p.shareType === 'url' || !uri) {
        if (p.value?.trim()) appendText(sharedText(p.value));
        continue;
      }
      // content:// names often lack an extension (or are 'unknown'): the mime supplies one
      const f = { uri, name: nameForFile(p.originalName, mime), mime, size: p.contentSize ?? 0 };
      (mime.startsWith('image/') ? imgs : files).push(f);
    }
    intake(files);
    requestAnimationFrame(() => input.current?.focus());
    const room = MAX_IMAGES - drafts.filter((d) => d.kind === 'image').length;
    if (imgs.length > room) toast(`Up to ${MAX_IMAGES} images per message`);
    const out: Draft[] = [];
    for (const i of imgs.slice(0, Math.max(0, room))) {
      try {
        out.push(await normalizeImage(i.uri, i.name));
      } catch (e: any) {
        toast(e?.message ?? "Couldn't add shared image", { kind: 'error' });
      }
    }
    addImages(out);
  };

  const focused = useIsFocused();
  const appReady = useApp((s) => s.ready);
  const shared = useSharedInbox((s) => s.pending);
  useEffect(() => {
    if (!focused || !appReady || !shared) return;
    // read and clear in one step: a re-run of this effect must not take the same share twice
    const items = useSharedInbox.getState().pending;
    if (!items) return;
    useSharedInbox.setState({ pending: null });
    receiveShared(items);
  }, [focused, appReady, shared]); // eslint-disable-line react-hooks/exhaustive-deps

  useImperativeHandle(ref, () => ({ setText, focus: () => input.current?.focus(), setTool, attach }));

  const ready = drafts.filter((d) => d.status === 'ready');
  const processing = drafts.some((d) => d.status === 'processing') || clips.some((c) => c.status === 'processing');
  const canSend = (text.trim().length > 0 || ready.length > 0) && !processing;
  const empty = !text.trim() && !drafts.length && !clips.length;
  const mode: ActionMode = streaming ? 'stop' : empty && onCall ? 'call' : 'send';

  const submit = async (value: string) => {
    if (submitting.current) return;
    submitting.current = true;
    setSaving(true);
    try {
      if (session && !session.valid()) return;
      await onSend(value, ready, tool);
      setText('');
      setTool(null);
      setDrafts([]);
    } catch {
      // Keep the transcript and attachments when local persistence fails.
      setText(value);
      toast('Couldn’t save your message. Try again.', { kind: 'error' });
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };
  const send = () => canSend && submit(text);

  const startDictation = async () => {
    stt.warm();
    try { if (await runNative(() => stt.start(false))) hx.light(); }
    catch (e: any) { if (e?.name !== 'AbortError') toast(e?.message ?? 'Couldn’t start dictation', { kind: 'error' }); }
  };
  const finishDictation = async (andSend = false) => {
    const said = (await stt.stop()).trim();
    if (!said) {
      if (!stt.holding()) toast("Didn't catch that"); // else the bar offers a retry of the saved recording
      return;
    }
    if (andSend && !processing && !streaming) {
      await submit(text.trim() ? `${text.trimEnd()} ${said}` : said);
      return;
    }
    setText((cur) => (cur.trim() ? `${cur.trimEnd()} ${said}` : said));
    requestAnimationFrame(() => input.current?.focus());
  };

  return (
    <View style={{ paddingHorizontal: 10, paddingTop: 6, paddingBottom: keyboardOpen ? 8 : insets.bottom + 8, backgroundColor: c.bg }}>
      <View
        style={{ backgroundColor: c.surface, borderRadius: 26, borderWidth: 1, borderColor: c.border, paddingTop: 4, paddingBottom: 6, paddingHorizontal: 6 }}
      >
        {dictating ? (
          <DictationBar
            state={stt.state}
            level={stt.level}
            partial={stt.partial}
            showPartial={stt.engine === 'android'}
            slow={stt.slow}
            onCancel={() => {
              hx.tick();
              stt.cancel();
            }}
            onDone={() => finishDictation()}
            onSend={() => finishDictation(true)}
          />
        ) : (
          <>
            <AttachmentTray drafts={drafts} clips={clips} onRemove={remove} onRetry={transcribe} />
            <TextInput
              ref={input}
              value={text}
              onChangeText={setText}
              placeholder={tool === 'image' ? 'Describe an image' : 'Message'}
              placeholderTextColor={c.textFaint}
              selectionColor={c.accent + '66'}
              cursorColor={c.accent}
              multiline
              accessibilityLabel="Message"
              editable={!saving}
              style={[
                t.body,
                { color: c.text, maxHeight: 6 * 24 + 16, minHeight: 44, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 8, textAlignVertical: 'top' },
              ]}
            />
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 2 }}>
              <IconButton icon={Plus} label="Add photos or files" disabled={saving} haptic="tick" onPress={() => { Keyboard.dismiss(); setSheet(true); }} diameter={36} size={21} color={c.textMuted} />
              <View style={{ flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {imagesOn && (
                  <ToolChip
                    icon={ImageIcon}
                    label="Image"
                    a11yLabel="Create an image"
                    on={tool === 'image'}
                    disabled={saving}
                    onToggle={() => setTool((v) => (v === 'image' ? null : 'image'))}
                  />
                )}
              </View>
              {!streaming && <IconButton icon={Mic} label="Dictate" disabled={saving} onPress={startDictation} diameter={38} size={21} color={c.textMuted} />}
              <ActionButton
                mode={mode}
                disabled={saving || (mode === 'send' && !canSend)}
                onPress={() => (mode === 'stop' ? onStop() : mode === 'send' ? send() : onCall?.())}
              />
            </View>
          </>
        )}
      </View>
      <AttachSheet open={sheet} onClose={() => setSheet(false)} onPick={attach} />
    </View>
  );
});
