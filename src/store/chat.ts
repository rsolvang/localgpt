import * as Network from 'expo-network';
import { create } from 'zustand';

import { createTurnPainter, type ImageJob, runTurn, type TurnUpdate } from '@/lib/agent';
import { deleteAttachmentFiles, type Draft, readImageDataUri } from '@/lib/attachments';
import type { BrowseJob } from '@/lib/browser';
import { keepReplyRunning, withBackgroundWork } from '@/lib/chatBackground';
import type { CodeRun } from '@/lib/code';
import { createChatTools } from '@/lib/chatTools';
import { buildApiMessages, systemPrompt, voiceSystemPrompt } from '@/lib/context';
import * as q from '@/lib/db';
import type { Attachment, Message, ToolCall } from '@/lib/db';
import { hx } from '@/lib/haptics';
import { newId } from '@/lib/ids';
import { generateTitle } from '@/lib/llm';
import { formatPastChats, listChats, readChat, searchPastChats } from '@/lib/pastChats';
import { chatEmbeddings, recallQuery, recallSection, retrieveChatRecall, warmChatRecall } from '@/lib/chatRecall';
import { PROVIDER_LABEL } from '@/lib/search';
import { learnFromExchange, listMemories, memorySection, rememberFact } from '@/lib/memories';
import { draftTitle } from '@/lib/title';
import { getSecret, secretFor } from '@/lib/settings';

import { db, settings, useApp } from './app';
import { toast } from './ui';

export interface Live {
  messageId: string;
  phase: TurnUpdate['phase'];
  searchQuery?: string;
  image?: ImageJob;
  browse?: BrowseJob;
  code?: CodeRun;
  /** the tool round in progress */
  calls?: ToolCall[];
  controller: AbortController;
}

interface ChatState {
  byChat: Record<string, Message[]>;
  live: Record<string, Live | undefined>;
  /** chat started from the new-chat screen, which keeps hosting it (no navigation, keyboard stays up) */
  newChatId: string | null;
}

export const useChat = create<ChatState>(() => ({ byChat: {}, live: {}, newChatId: null }));

/** Drops all in-memory chat state (after "Delete all chats"), aborting anything still streaming. */
export function resetChatState() {
  for (const l of Object.values(useChat.getState().live)) l?.controller.abort();
  useChat.setState({ byChat: {}, live: {}, newChatId: null });
}

/** Chats with a regenerate/edit in its async prelude (before `live` is set). Prevents double-tap duplicate runs. */
const busy = new Set<string>();
const isBusy = (chatId: string) => busy.has(chatId) || !!useChat.getState().live[chatId];

export const startNewChat = () => useChat.setState({ newChatId: null });

const setMsgs = (chatId: string, f: (m: Message[]) => Message[]) => useChat.setState((s) => ({ byChat: { ...s.byChat, [chatId]: f(s.byChat[chatId] ?? []) } }));
const patchMsg = (chatId: string, id: string, p: Partial<Message>) => setMsgs(chatId, (ms) => ms.map((m) => (m.id === id ? { ...m, ...p } : m)));
const setLive = (chatId: string, l: Live | undefined) => useChat.setState((s) => ({ live: { ...s.live, [chatId]: l } }));

export async function loadMessages(chatId: string) {
  const ms = await q.listMessages(db(), chatId);
  // keep in-memory state for a chat that is currently streaming
  if (useChat.getState().live[chatId]) return;
  setMsgs(chatId, () => ms);
}

function draftsToAttachments(messageId: string, drafts: Draft[]): Attachment[] {
  const out: Attachment[] = [];
  for (const d of drafts) {
    if (d.status !== 'ready') continue;
    const { id, kind, name, mime, size, uri, width, height, text, meta } = d;
    out.push({ id, messageId, kind, name, mime, size, uri, width, height, text, meta });
    for (const x of d.extraImages ?? [])
      out.push({ id: x.id, messageId, kind: 'image', name: x.name, mime: x.mime, size: x.size, uri: x.uri, width: x.width, height: x.height });
  }
  return out;
}

export interface SendOpts {
  chatId: string | null;
  text: string;
  drafts?: Draft[];
  forceSearch?: boolean;
  /** the user asked for an image (composer Image mode) */
  forceImage?: boolean;
  /** Store context for later conversations without generating or queueing an assistant reply. */
  contextOnly?: boolean;
  call?: boolean;
  /** extra listener for live updates (Call mode feeds TTS from this) */
  onUpdate?: (u: TurnUpdate) => void;
  /** a new chat's title, kept instead of a generated one */
  title?: string;
  /** started by the model's start_chat tool: its reply can't start chats itself */
  spawned?: boolean;
}

/** Stores a user message, then streams a reply unless this is context-only capture. */
export async function sendMessage(o: SendOpts): Promise<{ chatId: string; done: Promise<void> }> {
  return withBackgroundWork('Sending message', () => sendMessageImpl(o));
}

async function sendMessageImpl(o: SendOpts): Promise<{ chatId: string; done: Promise<void> }> {
  if (o.contextOnly && !o.text.trim() && !o.drafts?.some((draft) => draft.status === 'ready')) {
    throw new Error('Add text or an attachment to save as context.');
  }
  let chatId = o.chatId;
  const created = !chatId;
  if (!chatId) {
    // provisional title from the message itself; replaced by a generated one after the first reply
    chatId = (await q.createChat(db(), { model: settings().model, title: o.title?.trim() || draftTitle(o.text, o.drafts) })).id;
    await useApp.getState().refreshChats();
  }
  // offline: keep the message and send it when the connection returns (Call mode needs an answer now, so it just fails;
  // a chat the model starts runs now too, since the queue would drop its spawned flag and title)
  const queued = !o.contextOnly && !o.call && !o.spawned && !(await isOnline());
  const user: Message = {
    id: newId(),
    chatId,
    role: 'user',
    content: o.text.trim(),
    status: queued ? 'queued' : 'done',
    createdAt: Date.now(),
    meta: o.contextOnly ? { contextOnly: true } : o.forceImage ? { tool: 'image' } : undefined,
  };
  user.attachments = draftsToAttachments(user.id, o.drafts ?? []);
  await q.insertMessage(db(), user);
  for (const a of user.attachments) await q.insertAttachment(db(), a);
  setMsgs(chatId, (ms) => [...ms, user]);
  hx.light();
  if (o.contextOnly) {
    await useApp.getState().refreshChats();
    return { chatId, done: Promise.resolve() };
  }
  if (queued) return { chatId, done: Promise.resolve() };
  const done = runAssistant(chatId, { forceSearchQuery: o.forceSearch ? o.text.trim() || undefined : undefined, call: o.call, onUpdate: o.onUpdate, nameChat: created && !o.title?.trim(), spawned: o.spawned });
  return { chatId, done };
}

type AssistantOpts = { forceSearchQuery?: string; call?: boolean; onUpdate?: (u: TurnUpdate) => void; nameChat?: boolean; spawned?: boolean };

async function runAssistant(chatId: string, o: AssistantOpts): Promise<void> {
  // Start while the user is still in front of the app, before asynchronous context/storage work.
  const release = o.call ? () => {} : keepReplyRunning();
  try {
    await runAssistantTurn(chatId, o);
  } finally {
    release();
  }
}

async function runAssistantTurn(chatId: string, o: AssistantOpts): Promise<void> {
  // any reply answers the messages still waiting to go out, so they count as sent from here on
  if ((useChat.getState().byChat[chatId] ?? []).some((m) => m.status === 'queued')) {
    await q.unqueueMessages(db(), chatId);
    setMsgs(chatId, (ms) => ms.map((m) => (m.status === 'queued' ? { ...m, status: 'done' } : m)));
  }
  const history = (useChat.getState().byChat[chatId] ?? []).filter((m) => m.status !== 'streaming');
  // an explicit image request stays one through retries and edits
  const forceImage = history.at(-1)?.meta?.tool === 'image';
  const asst: Message = { id: newId(), chatId, role: 'assistant', content: '', status: 'streaming', createdAt: Date.now() + 1 };
  await q.insertMessage(db(), asst);
  setMsgs(chatId, (ms) => [...ms, asst]);
  const controller = new AbortController();
  setLive(chatId, { messageId: asst.id, phase: 'waiting', controller });
  busy.delete(chatId); // `live` guards from here on
  let final: Partial<Message>;
  try {
    final = await produceReply(chatId, asst, controller, history, { ...o, forceImage });
  } catch (e: any) {
    // anything outside the turn loop (unreadable attachment, storage error…) still ends the reply cleanly
    final = { status: 'error', error: e?.message ?? 'Something went wrong', meta: { errorKind: 'http' } };
  }
  await q.updateMessage(db(), asst.id, final).catch(() => {});
  for (const a of final.attachments ?? []) await q.insertAttachment(db(), a).catch(() => {});
  patchMsg(chatId, asst.id, final);
  if (useChat.getState().live[chatId]?.messageId === asst.id) setLive(chatId, undefined);
  useApp.getState().refreshChats();
  if (final.status === 'done') {
    if (!o.call) hx.success();
    if (o.nameChat) void withBackgroundWork('Naming conversation', () => nameChat(chatId, history[0].content, final.content ?? '')).catch(() => {});
    if (settings().memory) void withBackgroundWork('Updating memory', () => learnMemories(chatId, history.findLast((m) => m.role === 'user')?.content ?? '', final.content ?? '')).catch(() => {});
  } else if (final.status === 'error') {
    hx.error();
  }
}

async function produceReply(
  chatId: string,
  asst: Message,
  controller: AbortController,
  history: Message[],
  o: AssistantOpts & { forceImage?: boolean },
): Promise<Partial<Message>> {
  const s = settings();
  const keyName = secretFor(s.searchProvider);
  const apiKey = keyName ? await getSecret(keyName) : '';
  const searchOn = s.searchProvider !== 'off' && !!apiKey;
  const imageOn = !!s.imageUrl.trim() && !o.call;
  const browseOn = !!s.browserUrl?.trim() && !o.call;
  const codeOn = !!s.codeUrl?.trim() && !o.call;
  const chat = await q.getChat(db(), chatId);

  let final: Partial<Message>;
  if (o.forceSearchQuery && !searchOn) {
    final = {
      status: 'error',
      error:
        s.searchProvider === 'off'
          ? 'Web search is off. Choose a provider in Settings.'
          : `Add your ${PROVIDER_LABEL[s.searchProvider]} API key in Settings to search the web.`,
      meta: { errorKind: 'search' },
    };
  } else if (o.forceImage && !imageOn) {
    final = { status: 'error', error: 'Image creation is off. Add your ComfyUI URL in Settings.', meta: { errorKind: 'image' } };
  } else {
    const mem = s.memory ? '\n\n' + (await memorySection(db())) : '';
    const baseSystem = systemPrompt({ custom: s.systemPrompt, date: new Date(), searchEnabled: searchOn, fetchEnabled: s.searchProvider !== 'off', imageEnabled: imageOn, browseEnabled: browseOn, codeEnabled: codeOn, pastChats: s.pastChats, manageChats: true, startChat: !o.spawned && !o.call, call: !!o.call }) + mem;
    let recalled = '';
    if (s.pastChats) {
      const embeddings = chatEmbeddings(s.embeddingUrl);
      if (s.embeddingUrl) warmChatRecall(db(), embeddings, () => settings().pastChats && settings().embeddingUrl === s.embeddingUrl);
      const hits = await retrieveChatRecall(db(), recallQuery(history), chatId, embeddings, controller.signal).catch(() => []);
      const nCtx = useApp.getState().server?.nCtx ?? 8192;
      const newest = history.at(-1);
      const newestChars = (newest?.content.length ?? 0) + (newest?.attachments ?? []).reduce((n, a) => n + (a.text?.length ?? 0), 0);
      const room = Math.floor(nCtx * 0.55) - Math.ceil((baseSystem.length + newestChars) / 4);
      if (settings().pastChats) recalled = recallSection(hits, Math.min(1500, Math.floor(nCtx * 0.12), room));
    }
    const messages = await buildApiMessages({
      system: baseSystem + recalled,
      history,
      readImage: readImageDataUri,
      nCtx: useApp.getState().server?.nCtx,
    });
    const shouldPaint = createTurnPainter();
    let imagesSeen = 0;
    // what generate_image's `edit` starts from: the newest image in the chat, attached or generated (this turn's included)
    let editSource = history.flatMap((m) => m.attachments ?? []).findLast((a) => a.kind === 'image' && !a.meta?.browse && !a.meta?.code)?.uri;
    // images attached to this request: all of them are the edit's references until this turn makes an image
    const asked = history.at(-1);
    let attached = asked?.role === 'user' ? (asked.attachments ?? []).filter((a) => a.kind === 'image').map((a) => a.uri) : [];
    // ...and in Image mode they're used whatever the model sets `edit` to
    let mustEdit = !!o.forceImage && attached.length > 0;
    // everything the user attached in this chat goes into its sandbox (once), so code can read the full files
    const userFiles = history.filter((m) => m.role === 'user').flatMap((m) => m.attachments ?? []);
    // the chat start_chat made in this turn, if any
    let startedChat: string | null = null;
    let lastSave = Date.now();
    const r = await runTurn({
      messages,
      forceSearchQuery: o.forceSearchQuery,
      forceImage: o.forceImage,
      signal: controller.signal,
      deps: createChatTools({
        settings: s, apiKey, chatId, messageId: asst.id, model: chat?.model, files: userFiles, private: false, call: o.call, forceImage: o.forceImage,
        remember: s.memory ? (fact) => rememberFact(db(), fact, chatId) : null,
        chats: s.pastChats ? {
          search: async (query, speaker) => formatPastChats(query, await searchPastChats(db(), query, chatId, 8, speaker)),
          read: (id) => readChat(db(), id),
          list: (lo) => listChats(db(), { ...lo, excludeChatId: chatId }),
          // a chat the model started can't start more, voice calls don't start chats, and a turn starts at most one
          start: o.spawned || o.call ? undefined : async ({ message, title }) => {
            if (startedChat) return `Already started chat:${startedChat} in this reply; don't start another.`;
            const started = await sendMessage({ chatId: null, text: message, title, spawned: true });
            startedChat = started.chatId;
            started.done.catch(() => {});
            return `Started "${(await q.getChat(db(), started.chatId))?.title ?? title ?? 'New chat'}" (chat:${started.chatId}). Its reply is being written in the background.`;
          },
        } : null,
        imageSources: (args) => { const refs = attached.length ? attached : editSource ? [editSource] : []; const sources = args.edit || mustEdit ? refs : undefined; mustEdit = false; return sources; },
      }),
      onUpdate: (u) => {
        o.onUpdate?.(u);
        if (u.images.length > imagesSeen) {
          imagesSeen = u.images.length;
          const img = u.images.at(-1)!;
          if (!img.meta?.browse && !img.meta?.code) {
            editSource = img.uri;
            attached = [];
          }
          hx.medium(); // the image has landed
        }
        const now = Date.now();
        // throttle text, but never drop a new image, preview frame or browser step
        if (!shouldPaint(u.phase, now)) return;
        patchMsg(chatId, asst.id, {
          content: u.content,
          reasoning: u.reasoning || undefined,
          sources: u.sources.length ? u.sources : undefined,
          rounds: u.rounds.length ? u.rounds : undefined,
          attachments: u.images.length ? u.images : undefined,
          meta: { thinkMs: u.thinkMs },
        });
        setLive(chatId, { messageId: asst.id, phase: u.phase, searchQuery: u.searchQuery, image: u.imageJob, browse: u.browseJob, code: u.codeJob, calls: u.liveCalls, controller });
        if (now - lastSave > 1000) {
          lastSave = now;
          q.updateMessage(db(), asst.id, { content: u.content, reasoning: u.reasoning || undefined });
        }
      },
    });
    o.onUpdate?.(r);
    final = {
      content: r.content,
      reasoning: r.reasoning || undefined,
      sources: r.sources.length ? r.sources : undefined,
      rounds: r.rounds.length ? r.rounds : undefined,
      attachments: r.images.length ? r.images : undefined,
      status: r.status,
      error: r.error,
      meta: { tps: r.tps, thinkMs: r.thinkMs, searchQuery: r.searchQuery, errorKind: r.errorKind },
    };
  }
  return final;
}

/** Most of the speech-to-speech context (16k tokens) is for the call itself; earlier text turns get this much. */
const VOICE_HISTORY_CHARS = 6000;

/**
 * Session instructions for a speech-to-speech call. The realtime server accepts only user items, so the chat so
 * far goes in here as a transcript (newest turns kept), along with the memories.
 */
export async function voiceInstructions(chatId: string | null) {
  const s = settings();
  let memories: string[] = [];
  let history = '';
  // context, not a requirement: a failed read still leaves a working call
  try {
    if (s.memory) memories = (await listMemories(db())).map((m) => m.text);
    if (chatId) {
      const lines = (await q.listMessages(db(), chatId)).filter((m) => m.content.trim()).map((m) => `${m.role === 'user' ? 'User' : 'You'}: ${m.content.trim()}`);
      for (let i = lines.length - 1; i >= 0 && history.length + lines[i].length < VOICE_HISTORY_CHARS; i--) history = lines[i] + '\n' + history;
    }
  } catch {}
  return voiceSystemPrompt({ custom: s.systemPrompt, date: new Date(), memories, history: history.trim() });
}

/** Stores one speech-to-speech turn (the user's transcribed words and the reply). Creates the chat on the first turn. */
export async function saveVoiceTurn(chatId: string | null, user: string, reply: string, stopped: boolean): Promise<string> {
  const created = !chatId;
  if (!chatId) {
    chatId = (await q.createChat(db(), { model: settings().model, title: draftTitle(user || reply) })).id;
  }
  const now = Date.now();
  const u: Message = { id: newId(), chatId, role: 'user', content: user || '(spoken)', status: 'done', createdAt: now };
  const a: Message = { id: newId(), chatId, role: 'assistant', content: reply, status: stopped ? 'stopped' : 'done', createdAt: now + 1 };
  await q.insertMessage(db(), u);
  await q.insertMessage(db(), a);
  setMsgs(chatId, (ms) => [...ms, u, a]);
  await useApp.getState().refreshChats();
  if (created && user && reply) void withBackgroundWork('Naming conversation', () => nameChat(chatId!, user, reply)).catch(() => {});
  if (settings().memory && user && reply && !stopped) void withBackgroundWork('Updating memory', () => learnMemories(chatId!, user, reply)).catch(() => {});
  return chatId;
}

async function nameChat(chatId: string, user: string, reply: string) {
  try {
    const title = await generateTitle(settings().serverUrl, settings().model, user || '(attachment)', reply);
    await q.updateChat(db(), chatId, { title });
    await useApp.getState().refreshChats();
  } catch {}
}

async function learnMemories(chatId: string, user: string, reply: string) {
  const n = await learnFromExchange(db(), { baseUrl: settings().serverUrl, model: settings().model, chatId, user, reply });
  if (n) toast('Memory updated');
}

/** No network at all (a LAN server needs no internet, so only a missing connection counts). Unknown → assume online. */
const isOnline = async () => (await Network.getNetworkStateAsync().catch(() => null))?.isConnected !== false;

let flushing = false;
/** Sends the messages queued while offline: one reply per chat, answering everything waiting in it. */
export async function flushQueued() {
  if (flushing || !(await isOnline())) return;
  flushing = true;
  try {
    for (const chatId of await q.queuedChatIds(db())) {
      if (isBusy(chatId)) continue;
      busy.add(chatId);
      try {
        await loadMessages(chatId);
        const nameChat = !(useChat.getState().byChat[chatId] ?? []).some((m) => m.role === 'assistant');
        runAssistant(chatId, { nameChat }).catch(() => busy.delete(chatId));
      } catch {
        busy.delete(chatId);
      }
    }
  } finally {
    flushing = false;
  }
}

/** Flushes the queue now and whenever the device reconnects. Returns the subscription to remove. */
export function watchConnectivity() {
  flushQueued().catch(() => {});
  return Network.addNetworkStateListener((s) => {
    if (s.isConnected) flushQueued().catch(() => {});
  });
}

export function stop(chatId: string) {
  useChat.getState().live[chatId]?.controller.abort();
}

/** Re-runs the reply to the last user message, replacing `assistantId` and everything after it. */
export async function regenerate(chatId: string, assistantId: string, o: { forceSearchQuery?: string; nameChat?: boolean } = {}) {
  return withBackgroundWork('Regenerating response', () => regenerateImpl(chatId, assistantId, o));
}

async function regenerateImpl(chatId: string, assistantId: string, o: { forceSearchQuery?: string; nameChat?: boolean } = {}) {
  const ms = useChat.getState().byChat[chatId] ?? [];
  const target = ms.at(-1);
  // only the latest reply can be regenerated: anything older would silently drop the turns after it
  if (!target || target.id !== assistantId || target.role !== 'assistant' || isBusy(chatId)) return;
  busy.add(chatId);
  try {
    await q.deleteMessagesFrom(db(), chatId, target.createdAt);
    setMsgs(chatId, (list) => list.filter((m) => m.createdAt < target.createdAt));
    deleteAttachmentFiles((target.attachments ?? []).map((a) => a.uri)); // e.g. the image being replaced
  } catch (e) {
    busy.delete(chatId);
    throw e;
  }
  return runAssistant(chatId, o);
}

/** Updates saved context in place; ordinary messages drop later turns and ask again. */
export async function editAndResend(chatId: string, userId: string, text: string) {
  return withBackgroundWork('Editing message', () => editAndResendImpl(chatId, userId, text));
}

async function editAndResendImpl(chatId: string, userId: string, text: string) {
  const ms = useChat.getState().byChat[chatId] ?? [];
  const target = ms.find((m) => m.id === userId);
  if (!target || isBusy(chatId)) return;
  busy.add(chatId);
  try {
    await q.updateMessage(db(), userId, { content: text.trim() });
    if (target.meta?.contextOnly) {
      patchMsg(chatId, userId, { content: text.trim() });
      await useApp.getState().refreshChats();
      busy.delete(chatId);
      return;
    }
    await q.deleteMessagesFrom(db(), chatId, target.createdAt + 1);
    deleteAttachmentFiles(ms.filter((m) => m.createdAt > target.createdAt).flatMap((m) => (m.attachments ?? []).map((a) => a.uri)));
    setMsgs(chatId, (list) => list.filter((m) => m.createdAt <= target.createdAt).map((m) => (m.id === userId ? { ...m, content: text.trim() } : m)));
  } catch (e) {
    busy.delete(chatId);
    throw e;
  }
  return runAssistant(chatId, {});
}

/** Deletes a message (a user message takes its reply with it) and offers Undo, which restores both. */
export async function deleteWithUndo(chatId: string, id: string) {
  if (useChat.getState().live[chatId]) return;
  const list = useChat.getState().byChat[chatId] ?? [];
  const i = list.findIndex((m) => m.id === id);
  if (i < 0) return;
  const gone = list[i].role === 'user' && list[i + 1]?.role === 'assistant' ? [list[i], list[i + 1]] : [list[i]];
  for (const m of gone) await q.deleteMessage(db(), m.id);
  setMsgs(chatId, (ms) => ms.filter((m) => !gone.includes(m)));
  toast(gone.length > 1 ? 'Message and reply deleted' : 'Message deleted', {
    action: {
      label: 'Undo',
      onPress: async () => {
        setMsgs(chatId, (ms) => [...ms, ...gone].sort((a, b) => a.createdAt - b.createdAt));
        try {
          for (const m of gone) {
            await q.insertMessage(db(), m);
            for (const a of m.attachments ?? []) await q.insertAttachment(db(), a);
          }
        } catch (e: any) {
          toast(`Couldn't restore: ${e?.message ?? e}`, { kind: 'error' });
        }
      },
    },
  });
}
