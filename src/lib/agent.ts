import type { Attachment, Source, ToolCall, ToolRound } from './db';
import { BROWSE_TOOL, type BrowseArgs, type BrowseJob, parseBrowseArgs } from './browser';
import { CODE_TOOL, type CodeArgs, type CodeRun, parseCodeArgs } from './code';
import { type Aspect, IMAGE_TOOL, type ImageProgress, toAspect } from './comfy';
import type { ApiMessage, ApiToolCall, StreamEvent, ToolDef } from './llm';
import { type ChatTools, LIST_CHATS_TOOL, PAST_CHATS_TOOL, parsePastChatSpeaker, READ_CHAT_TOOL, START_CHAT_TOOL } from './pastChats';
import { MEMORY_TOOL, parseRememberArgs } from './memories';
import { FETCH_URL_TOOL, formatForModel, WEB_SEARCH_TOOL } from './search';
import { parseArgs } from './toolLabels';

export type TurnPhase = 'waiting' | 'thinking' | 'searching' | 'imaging' | 'browsing' | 'coding' | 'writing';

/** Shared paint policy: phase transitions and visual previews are immediate; text is capped at 20fps. */
export function createTurnPainter() {
  let lastPaint = 0;
  let lastPhase: TurnPhase | undefined;
  return (phase: TurnPhase, now = Date.now()) => {
    if (now - lastPaint < 50 && phase === lastPhase && phase !== 'imaging' && phase !== 'browsing') return false;
    lastPaint = now; lastPhase = phase;
    return true;
  };
}

export interface TurnUpdate {
  content: string;
  reasoning: string;
  phase: TurnPhase;
  searchQuery?: string;
  sources: Source[];
  rounds: ToolRound[];
  images: Attachment[];
  /** the image being generated right now */
  imageJob?: ImageJob;
  /** the browser task running right now */
  browseJob?: BrowseJob;
  /** the code running right now */
  codeJob?: CodeRun;
  /** the tool round in progress: finished calls carry their result, the running one doesn't yet */
  liveCalls?: ToolCall[];
  thinkMs?: number;
}

export interface ImageJob extends ImageProgress {
  prompt: string;
  aspect: Aspect;
}

export interface TurnDeps {
  stream: (msgs: ApiMessage[], tools: ToolDef[] | undefined, signal: AbortSignal, opts?: { toolChoice?: 'required' }) => AsyncGenerator<StreamEvent>;
  /** null = search disabled */
  search: ((q: string, signal: AbortSignal) => Promise<Source[]>) | null;
  /** null/absent = fetch_url disabled */
  fetchUrl?: ((url: string, signal: AbortSignal) => Promise<{ title: string; url: string; text: string }>) | null;
  /** null = image generation disabled */
  image?: ((a: ImageArgs, signal: AbortSignal, onProgress: (p: ImageProgress) => void) => Promise<Attachment>) | null;
  /** null/absent = browser agent off; resolves with the text for the model and the final page's screenshot */
  browse?: ((a: BrowseArgs, signal: AbortSignal, onProgress: (j: BrowseJob) => void) => Promise<{ result: string; shot?: Attachment }>) | null;
  /** null/absent = code sandbox off; resolves with the text for the model, the run to show, and its charts and files */
  code?: ((a: CodeArgs, signal: AbortSignal, onProgress: (r: CodeRun) => void) => Promise<{ result: string; run: CodeRun; attachments: Attachment[] }>) | null;
  /** null/absent = memory off; saves a fact and returns the tool result for the model */
  remember?: ((fact: string) => Promise<string>) | null;
  /** null/absent = no chat tools; otherwise search_past_chats plus a tool per method present. Each returns the text the model sees. */
  chats?: ChatTools | null;
  now?: () => number;
}

export interface TurnResult extends TurnUpdate {
  status: 'done' | 'stopped' | 'error';
  error?: string;
  errorKind?: 'network' | 'http' | 'search';
  tps?: number;
}

const MAX_ROUNDS = 6;
/** writing code, running it and fixing it takes more rounds than searching */
const MAX_ROUNDS_CODE = 10;
const LIMIT_MSG = 'Search limit reached — answer now using the results above.';
const normQ = (q: string) => q.trim().toLowerCase().replace(/\s+/g, ' ');

/** Best-effort query from tool arguments; local models often emit truncated JSON. */
const parseQuery = (args: string) => {
  try {
    const j = JSON.parse(args);
    if (typeof j.query === 'string') return j.query;
  } catch {}
  const m = args.match(/"query"\s*:\s*"([^"]*)/);
  if (m) return m[1];
  return args
    .replace(/[{}"]/g, '')
    .replace(/^\s*query\s*:\s*/, '')
    .trim();
};

/** The URL from fetch_url arguments, tolerating truncated JSON. */
const parseUrl = (args: string) => {
  try {
    const j = JSON.parse(args);
    if (typeof j.url === 'string') return j.url;
  } catch {}
  return args.match(/https?:\/\/[^\s"'\\}]+/)?.[0] ?? '';
};

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** The chat tools `c` offers, each with how it runs from raw (possibly truncated) JSON arguments. */
const chatTools = (c: ChatTools) => {
  const { search, read, list, start } = c;
  return [
    { def: PAST_CHATS_TOOL, run: (args: string) => search(parseQuery(args), parsePastChatSpeaker(args)) },
    read && { def: READ_CHAT_TOOL, run: (args: string) => read(str(parseArgs(args).id)) },
    list && {
      def: LIST_CHATS_TOOL,
      run: (args: string) => {
        const a = parseArgs(args);
        const limit = Number(a.limit ?? args.match(/"limit"\s*:\s*(\d+)/)?.[1]);
        return list({ limit: limit > 0 ? limit : undefined, query: str(a.query) || undefined });
      },
    },
    start && {
      def: START_CHAT_TOOL,
      run: (args: string) => {
        const a = parseArgs(args);
        const message = str(a.message);
        return message ? start({ message, title: str(a.title) || undefined }) : Promise.resolve('No message given, so no chat was started.');
      },
    },
  ].filter((t) => !!t);
};

export type ImageArgs = { prompt: string; aspect?: string; edit?: boolean; change?: string };

const parseImageArgs = (args: string): ImageArgs => {
  try {
    const j = JSON.parse(args);
    if (typeof j.prompt === 'string') return { prompt: j.prompt, aspect: j.aspect, edit: j.edit === true || undefined, change: j.change };
  } catch {}
  return {
    prompt: args.match(/"prompt"\s*:\s*"([^"]*)/)?.[1] ?? args,
    aspect: args.match(/"aspect"\s*:\s*"(\w+)/)?.[1],
    edit: /"edit"\s*:\s*true/.test(args) || undefined,
    change: args.match(/"change"\s*:\s*"(\w+)/)?.[1],
  };
};

/** Runs one assistant turn: stream → optional tool rounds (web_search, fetch_url, generate_image, browse…) → stream again, until a final answer. */
export async function runTurn({
  messages,
  forceSearchQuery,
  forceImage,
  deps,
  signal,
  onUpdate,
}: {
  messages: ApiMessage[];
  forceSearchQuery?: string;
  /** the user asked for an image: the first round must call generate_image (the model still writes the prompt) */
  forceImage?: boolean;
  deps: TurnDeps;
  signal: AbortSignal;
  onUpdate: (u: TurnUpdate) => void;
}): Promise<TurnResult> {
  const now = deps.now ?? Date.now;
  const msgs = [...messages];
  const st: TurnUpdate = { content: '', reasoning: '', phase: 'waiting', sources: [], rounds: [], images: [] };
  let thinkStart: number | undefined;
  let tps: number | undefined;
  const seenQueries = new Set<string>();
  const push = () => onUpdate({ ...st, sources: [...st.sources], rounds: [...st.rounds], images: [...st.images], liveCalls: st.liveCalls && [...st.liveCalls] });

  const runTools = async (calls: { id: string; name: string; args: string }[]) => {
    const round: ToolRound = { calls: [] };
    for (const c of calls) {
      const t0 = now();
      const n = round.calls.length;
      st.liveCalls = [...round.calls, { ...c }];
      push();
      try {
      if (c.name === 'remember' && deps.remember) {
        const fact = parseRememberArgs(c.args);
        let failed = !fact;
        const result = fact ? await deps.remember(fact).catch((e: any) => { failed = true; return `Couldn't save: ${e?.message ?? 'unknown error'}`; }) : 'No fact given.';
        round.calls.push({ ...c, result, ...(failed ? { error: true } : {}) });
        continue;
      }
      if (c.name === 'generate_image' && deps.image) {
        const a = parseImageArgs(c.args);
        st.phase = 'imaging';
        st.imageJob = { prompt: a.prompt, aspect: toAspect(a.aspect), stage: 'queued', step: 0, steps: 0 };
        push();
        try {
          const img = await deps.image(a, signal, (p) => {
            st.imageJob = { ...st.imageJob!, ...p };
            push();
          });
          st.imageJob = undefined;
          st.images.push({ ...img, meta: { ...img.meta, at: st.content.length } });
          round.calls.push({ ...c, result: 'Image generated and shown to the user above your reply. Do not repeat the prompt or add image links.' });
        } catch (e: any) {
          st.imageJob = undefined;
          if (e?.name === 'AbortError' || signal.aborted) throw e;
          round.calls.push({ ...c, result: `${e?.message ?? 'Image generation failed'}. Tell the user briefly; don't retry.`, error: true });
        }
        continue;
      }
      if (c.name === BROWSE_TOOL.function.name && deps.browse) {
        const a = parseBrowseArgs(c.args);
        st.phase = 'browsing';
        st.browseJob = { base: '', id: '', task: a.task, status: 'starting', steps: [] };
        push();
        try {
          const r = await deps.browse(a, signal, (j) => {
            st.browseJob = j;
            push();
          });
          if (r.shot) st.images.push({ ...r.shot, meta: { ...r.shot.meta, at: st.content.length } });
          round.calls.push({ ...c, result: r.result });
        } catch (e: any) {
          if (e?.name === 'AbortError' || signal.aborted) throw e;
          round.calls.push({ ...c, result: `${e?.message ?? 'The browser failed'}. Tell the user briefly; don't retry.`, error: true });
        } finally {
          st.browseJob = undefined;
        }
        continue;
      }
      if (c.name === CODE_TOOL.function.name && deps.code) {
        const a = parseCodeArgs(c.args);
        const at = st.content.length;
        st.phase = 'coding';
        st.codeJob = { language: a.language, code: a.code, status: 'starting', output: [], files: [], notes: [], uploaded: [], at };
        push();
        try {
          const r = await deps.code(a, signal, (run) => {
            st.codeJob = { ...run, at };
            push();
          });
          st.images.push(...r.attachments.map((x) => ({ ...x, meta: { ...x.meta, at } })));
          round.calls.push({ ...c, result: r.result, code: { ...r.run, at } });
        } catch (e: any) {
          if (e?.name === 'AbortError' || signal.aborted) {
            // keep what ran so far on screen
            if (st.codeJob) st.rounds.push({ calls: [...round.calls, { ...c, result: 'Stopped by the user.', code: { ...st.codeJob, status: 'stopped' } }] });
            round.calls.length = 0;
            st.codeJob = undefined;
            throw e;
          }
          const msg = e?.message ?? 'The code sandbox failed';
          round.calls.push({ ...c, result: `${msg}. Tell the user briefly; don't retry.`, error: true, code: { ...st.codeJob!, status: 'error', output: [{ type: 'error', text: msg }] } });
        } finally {
          st.codeJob = undefined;
        }
        continue;
      }
      if (c.name === 'fetch_url' && deps.fetchUrl) {
        const url = parseUrl(c.args);
        const known = st.sources.findIndex((s) => s.url === url);
        if (known >= 0) {
          round.calls.push({ ...c, result: `Already fetched [${known + 1}] — use the content above.` });
          continue;
        }
        st.phase = 'searching';
        st.searchQuery = url;
        push();
        try {
          const p = await deps.fetchUrl(url, signal);
          st.sources.push({ title: p.title, url: p.url, snippet: p.text.slice(0, 200) });
          round.calls.push({ ...c, result: `[${st.sources.length}] ${p.title}\nURL: ${p.url}\n${p.text}\n\nCite as [${st.sources.length}] if you use it.` });
        } catch (e: any) {
          if (e?.name === 'AbortError' || signal.aborted) throw e;
          round.calls.push({ ...c, result: `Could not fetch ${url}: ${e?.message ?? 'unknown error'}. Tell the user briefly.`, error: true });
        }
        continue;
      }
      const chatTool = deps.chats && chatTools(deps.chats).find((t) => t.def.function.name === c.name);
      if (chatTool) {
        let failed = false;
        const result = await chatTool.run(c.args).catch((e: any) => { failed = true; return `${c.name} failed: ${e?.message ?? 'unknown error'}`; });
        round.calls.push({ ...c, result, ...(failed ? { error: true } : {}) });
        continue;
      }
      if (c.name !== 'web_search' || !deps.search) {
        round.calls.push({ ...c, result: 'Unknown tool', error: true });
        continue;
      }
      const q = parseQuery(c.args);
      if (seenQueries.has(normQ(q))) {
        round.calls.push({ ...c, result: `Already searched "${q}" — use the results above.` });
        continue;
      }
      seenQueries.add(normQ(q));
      st.phase = 'searching';
      st.searchQuery = q;
      push();
      let found: Source[];
      try {
        found = await deps.search(q, signal);
      } catch (e: any) {
        if (e?.name === 'AbortError' || signal.aborted) throw e;
        round.calls.push({ ...c, result: `Search failed: ${e?.message ?? 'unknown error'}`, error: true });
        continue;
      }
      const fresh = found.filter((f) => !st.sources.some((s) => s.url === f.url));
      const offset = st.sources.length;
      st.sources.push(...fresh);
      const numbered = formatForModel(q, fresh).replace(/^\[(\d+)\]/gm, (_, n) => `[${+n + offset}]`);
      round.calls.push({ ...c, result: numbered });
      } finally {
        const done = round.calls[n];
        if (done) done.ms = now() - t0;
        st.liveCalls = [...round.calls];
      }
    }
    st.rounds.push(round);
    st.liveCalls = undefined;
    msgs.push({
      role: 'assistant',
      content: null,
      tool_calls: round.calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args } })),
    });
    for (const c of round.calls) msgs.push({ role: 'tool', tool_call_id: c.id, content: c.result });
    push();
  };

  try {
    if (forceSearchQuery && deps.search) {
      await runTools([{ id: 'forced_0', name: 'web_search', args: JSON.stringify({ query: forceSearchQuery }) }]);
    }
    for (;;) {
      const available = [...(deps.search ? [WEB_SEARCH_TOOL] : []), ...(deps.fetchUrl ? [FETCH_URL_TOOL] : []), ...(deps.image ? [IMAGE_TOOL] : []), ...(deps.browse ? [BROWSE_TOOL] : []), ...(deps.code ? [CODE_TOOL] : []), ...(deps.remember ? [MEMORY_TOOL] : []), ...(deps.chats ? chatTools(deps.chats).map((t) => t.def) : [])];
      const forcing = !!forceImage && !!deps.image && !st.rounds.length;
      const tools = forcing ? [IMAGE_TOOL] : available.length && st.rounds.length < (deps.code ? MAX_ROUNDS_CODE : MAX_ROUNDS) ? available : undefined;
      // 'user', not 'system': chat templates like Qwen's reject a system message after the first turn
      if (available.length && !tools) msgs.push({ role: 'user', content: LIMIT_MSG });
      let calls: ApiToolCall[] | null = null;
      let firstContent = true;
      st.phase = 'waiting';
      push();
      for await (const e of deps.stream(msgs, tools, signal, forcing ? { toolChoice: 'required' } : undefined)) {
        if (e.type === 'reasoning') {
          thinkStart ??= now();
          st.reasoning += e.text;
          st.phase = 'thinking';
        } else if (e.type === 'content') {
          if (thinkStart !== undefined && st.thinkMs === undefined) st.thinkMs = now() - thinkStart;
          if (firstContent && st.content && !st.content.endsWith('\n\n')) st.content += '\n\n';
          firstContent = false;
          st.content += e.text;
          st.phase = 'writing';
        } else if (e.type === 'tool_calls') calls = e.calls;
        else if (e.type === 'done') tps = e.tokensPerSec;
        push();
      }
      if (thinkStart !== undefined && st.thinkMs === undefined) st.thinkMs = now() - thinkStart;
      if (!calls?.length || !tools) break;
      await runTools(calls.map((c) => ({ id: c.id, name: c.function.name, args: c.function.arguments })));
    }
    if (!st.content.trim() && !st.images.length) {
      // e.g. the model kept asking for searches after the cap, or produced nothing at all
      return { ...st, status: 'error', error: "The model didn't produce an answer. Try again.", errorKind: 'http', tps };
    }
    return { ...st, status: 'done', tps };
  } catch (e: any) {
    if (e?.name === 'AbortError' || signal.aborted) return { ...st, status: 'stopped' };
    return {
      ...st,
      status: 'error',
      error: e?.message ?? 'Something went wrong',
      errorKind: e?.network ? 'network' : e?.kind ? 'search' : 'http',
    };
  }
}
