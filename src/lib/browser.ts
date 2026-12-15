import { retryRead, waitForRetry } from './networkWork';
import { File } from 'expo-file-system';

import { attachmentDir } from './attachments';
import type { Attachment } from './db';
import { newId } from './ids';
import { timeoutSignal, trimUrl, type ToolDef } from './llm';
import { createSSEParser } from './sse';
import { authFetch, authStreamFetch } from './auth';

export const BROWSE_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'browse',
    description:
      "Operate a real web browser on a live site while the user watches (they can take over). Use it, even when the user doesn't mention a browser, for anything that depends on their details: prices, availability and quotes for given dates, places and numbers of people (flights, hotels, rentals, tickets, tables, deliveries), bookings and reservations, checking an order, shipment, application or account status, comparing options that only show after entering details, filling in forms, and anything behind a site's search, filters or menus. Prefer it over web_search for these: search returns generic pages in one pass and can't enter anything. It stops before logins, payments and sending anything, and hands those to the user. Slow (several seconds per step): use web_search or fetch_url for general facts and for reading a page.",
    parameters: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description:
            "Complete, self-contained instructions in English: the goal, every detail to enter (dates, places, number of people and their ages, budget, preferences such as direct flights or a room type: from the conversation and from what you know about the user, plus any defaults you picked), the site if known, and what to report back (e.g. the 3 cheapest options with price and times). Describe what to achieve, not how the page looks or where things sit on it: you haven't seen the page, and guessed details send the browser hunting for things that aren't there",
        },
        url: { type: 'string', description: 'Page to start on, if known' },
      },
      required: ['task'],
    },
  },
};

export type BrowseArgs = { task: string; url?: string };
export type BrowseStatus = 'starting' | 'running' | 'needs_user' | 'done' | 'stopped' | 'error';
export interface BrowseStep {
  n: number;
  action: string;
  text: string;
}
export interface BrowseJob {
  /** browser agent base URL */
  base: string;
  /** run id; empty until the agent accepts the task */
  id: string;
  task: string;
  status: BrowseStatus;
  /** the user alone on a finished run's page (no model) */
  manual?: boolean;
  /** what the user needs to do, while status is needs_user */
  reason?: string;
  url?: string;
  steps: BrowseStep[];
  answer?: string;
  error?: string;
  /** the page's size in CSS pixels (the stream keeps its shape) */
  width?: number;
  height?: number;
}

export const isOver = (s: BrowseStatus) => s === 'done' || s === 'stopped' || s === 'error';

export const parseBrowseArgs = (args: string): BrowseArgs => {
  try {
    const j = JSON.parse(args);
    if (typeof j.task === 'string') return { task: j.task, url: typeof j.url === 'string' && j.url ? j.url : undefined };
  } catch {}
  return {
    task: args.match(/"task"\s*:\s*"((?:[^"\\]|\\.)*)/)?.[1] ?? args,
    url: args.match(/"url"\s*:\s*"([^"]+)/)?.[1],
  };
};

/** What the chat model is told once the browser is done. */
export function browseResult(j: BrowseJob) {
  const n = j.steps.length;
  const page = j.url ? `\nLast page: ${j.url}` : '';
  const log = n ? `\nSteps: ${j.steps.map((s) => s.text).join(' → ')}` : '';
  if (j.status === 'done')
    return `Browser task finished after ${n} step${n === 1 ? '' : 's'}.${page}\nResult: ${j.answer ?? ''}\n\nThe user watched the browser and sees a screenshot of the final page. Answer from the result; don't list the steps.`;
  if (j.status === 'stopped') return `The user stopped the browser after ${n} steps.${page}${log}\n\nReply briefly. Don't start the browser again unless asked.`;
  return `The browser task failed: ${j.error ?? 'unknown error'}.${page}${log}\n\nTell the user briefly; don't retry.`;
}

const post = (base: string, path: string, body?: object) =>
  authFetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: timeoutSignal(8000) });

/** Live-view controls: the Stop / Continue buttons and the keyboard bar. */
export const stopBrowse = (j: BrowseJob) => post(j.base, `/run/${j.id}/stop`).catch(() => {});
export const resumeBrowse = (j: BrowseJob) => post(j.base, `/run/${j.id}/resume`).catch(() => {});
export const sendBrowserInput = (j: BrowseJob, i: { type: 'edit'; backspaces: number; text: string } | { type: 'key'; key: string } | { type: 'back' }) =>
  post(j.base, `/run/${j.id}/input`, i).catch(() => {});
/** `preview`: a cropped, view-only frame for the chat; otherwise the full page, which takes taps and drags. */
export const viewUrl = (j: BrowseJob, preview = false) => `${j.base}/run/${j.id}/view${preview ? '?fit=cover' : ''}`;

/** The keystrokes that turn a field's `prev` text into `next`, with the caret at the end: backspaces, then typing. */
export function editFor(prev: string, next: string) {
  let i = 0;
  while (i < prev.length && i < next.length && prev[i] === next[i]) i++;
  return { backspaces: prev.length - i, text: next.slice(i) };
}

/** A text field the user tapped on the page. */
export interface PageField {
  value: string;
  password: boolean;
  multiline: boolean;
  hint: string;
  kind: string;
  /** the field's top edge, as a fraction of the page's height */
  top: number;
  /** its left and right edges, as fractions of the page's width (the view zooms to the field) */
  left?: number;
  right?: number;
}

const abortError = () => Object.assign(new Error('Aborted'), { name: 'AbortError' });
const IDLE_MS = 45_000; // the agent pings every 15 s
const MAX_RETRIES = 60;

/** Reads the run's state stream until it ends. Every event is the whole state, so a reconnect loses nothing. */
async function follow(f: typeof fetch, base: string, id: string, signal: AbortSignal, onState: (s: any) => void) {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ctl.abort(), IDLE_MS);
  };
  const onAbort = () => ctl.abort();
  if (signal.aborted) throw abortError();
  signal.addEventListener('abort', onAbort);
  arm();
  try {
    const res: any = await f(`${base}/run/${id}/events`, { signal: ctl.signal, headers: { Accept: 'text/event-stream' } });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    const parser = createSSEParser((d) => {
      try {
        onState(JSON.parse(d));
      } catch {}
    });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    // a cancelled reader ends a pending read, so abort and the idle timeout can't hang on a silent stream
    ctl.signal.addEventListener('abort', () => reader.cancel?.().catch(() => {}), { once: true });
    try {
      for (;;) {
        const r = await reader.read();
        if (r.done) break;
        arm();
        parser.push(dec.decode(r.value, { stream: true }));
      }
      parser.end();
    } finally {
      reader.cancel?.().catch(() => {});
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Runs a task on the browser agent and follows it to the end, reconnecting when the phone drops off the network
 * (Android does that to a backgrounded app). Resolves with the text for the model and the final page as an image
 * attachment of `messageId`. Aborting `signal` stops the run on the agent too.
 */
export async function browse(
  baseUrl: string,
  args: BrowseArgs,
  messageId: string,
  signal: AbortSignal,
  onProgress: (j: BrowseJob) => void,
  o: { fetchImpl?: typeof fetch; retryMs?: number; save?: typeof saveShot } = {},
): Promise<{ result: string; shot?: Attachment }> {
  const f = o.fetchImpl ?? authStreamFetch;
  const base = trimUrl(baseUrl);
  let job: BrowseJob = { base, id: '', task: args.task, status: 'starting', steps: [] };
  onProgress(job);
  let r: Response;
  try {
    r = await (o.fetchImpl ?? authFetch)(`${base}/run`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args), signal });
  } catch {
    if (signal.aborted) throw abortError();
    throw new Error("Can't reach the browser agent");
  }
  if (!r.ok) throw new Error(`The browser agent rejected the task (HTTP ${r.status})`);
  job = { ...job, id: (await r.json()).id, status: 'running' };
  onProgress(job);
  job = await track(job, signal, onProgress, { fetchImpl: f, retryMs: o.retryMs });
  const shot = await retryRead(() => (o.save ?? saveShot)(job, messageId, signal), signal, o.retryMs).catch((e) => { if (signal.aborted) throw e; return undefined; });
  return { result: browseResult(job), shot };
}

/** Follows a run until it ends, reconnecting as needed. Aborting `signal` stops the run on the agent too. */
export async function track(job: BrowseJob, signal: AbortSignal, onProgress: (j: BrowseJob) => void, o: { fetchImpl?: typeof fetch; retryMs?: number } = {}) {
  const f = o.fetchImpl ?? authStreamFetch;
  if (signal.aborted) throw abortError();
  const onAbort = () => void stopBrowse(job);
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    let failures = 0;
    while (!isOver(job.status)) {
      try {
        await follow(f, job.base, job.id, signal, (s) => {
          failures = 0;
          job = { ...job, status: s.status, reason: s.reason ?? undefined, url: s.url || job.url, steps: s.steps ?? job.steps, answer: s.answer ?? undefined, error: s.error ?? undefined, width: s.width, height: s.height };
          onProgress(job);
        });
        if (isOver(job.status)) break;
        failures++;
      } catch (e: any) {
        if (signal.aborted) throw abortError();
        if (e?.status === 404) throw new Error('The browser agent lost the task. Was it restarted?');
        failures++;
      }
      if (failures > MAX_RETRIES) throw new Error('Lost the connection to the browser agent');
      await waitForRetry(o.retryMs ?? 2000, signal);
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  return job;
}

/** Reopens the page a finished run left behind, for the user alone. Fails if the browser has moved on since. */
export async function takeOver(base: string, runId: string, task: string): Promise<BrowseJob> {
  const r = await post(base, `/run/${runId}/takeover`);
  if (r.status === 410) throw new Error('The browser has moved on to another task since.');
  if (r.status === 409) throw new Error('The browser is busy with another task.');
  if (r.status === 404) throw new Error('The browser agent no longer has this page.');
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return { base, id: (await r.json()).id, task, status: 'needs_user', manual: true, steps: [] };
}

/** Downloads the run's last screenshot into the attachments folder. */
export async function saveShot(j: BrowseJob, messageId: string, signal: AbortSignal): Promise<Attachment> {
  const r = await authFetch(`${j.base}/run/${j.id}/screenshot.jpg`, { signal: timeoutSignal(30000, signal) });
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
  const bytes = new Uint8Array(await r.arrayBuffer());
  const id = newId();
  const file = new File(attachmentDir(), `${id}.jpg`);
  file.create({ overwrite: true });
  file.write(bytes);
  return {
    id,
    messageId,
    kind: 'image',
    name: `${id}.jpg`,
    mime: 'image/jpeg',
    size: file.size ?? 0,
    uri: file.uri,
    width: j.width,
    height: j.height,
    meta: { browse: { task: j.task, url: j.url, status: j.status, answer: j.answer, steps: j.steps.map((s) => s.text), base: j.base, id: j.id } },
  };
}

/** Settings test: the agent is up and its model server can see images. */
export async function checkBrowser(baseUrl: string) {
  const r = await authFetch(`${trimUrl(baseUrl)}/health`, { signal: timeoutSignal(8000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j: { model: string | null; vision: boolean } = await r.json();
  if (!j.model) throw new Error('The browser agent can’t reach llama-server');
  if (!j.vision) throw new Error('The model on llama-server has no vision (start it with --mmproj)');
  return j.model;
}
