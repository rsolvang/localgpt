import { withBackgroundWork } from './chatBackground';
import { retryRead, waitForRetry, withRequestDeadline } from './networkWork';
import { File } from 'expo-file-system';

import { attachmentDir } from './attachments';
import type { Attachment } from './db';
import { newId } from './ids';
import { timeoutSignal, trimUrl, type ToolDef } from './llm';
import { authFetch } from './auth';

export const CODE_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'run_code',
    description:
      "Run code in a sandbox on the user's server and get its output. Python runs in a persistent Jupyter-style session for this chat: variables, imports and files carry over between calls. Installed: numpy, pandas, scipy, sympy, statsmodels, scikit-learn, matplotlib, seaborn, networkx, openpyxl, python-docx, python-pptx, pypdf, pdfplumber, reportlab, Pillow, duckdb, requests, beautifulsoup4; it has internet access and pip install works. bash runs a shell command in the same working directory (node, ffmpeg, sqlite3, curl, git, zip, pdftotext available). The user's attached files are in the working directory under their names, complete. Charts shown with plt.show() and files saved in the working directory appear in the chat for the user automatically. Use it for exact arithmetic, statistics, dates, unit conversions, equations, simulations, data analysis, charts, reading or converting files, making files (xlsx, docx, pdf, csv, zip, images), and testing code before you give it.",
    parameters: {
      type: 'object',
      properties: {
        language: { type: 'string', enum: ['python', 'bash'], description: 'python (default) or bash' },
        code: { type: 'string', description: 'The complete code to run. print() what you need to see; the last expression of a Python cell is shown too.' },
        timeout: { type: 'number', description: 'Seconds before the run is stopped (default 120, max 600). Raise it only for long jobs.' },
      },
      required: ['code'],
    },
  },
};

export type CodeLanguage = 'python' | 'bash';
export type CodeArgs = { code: string; language: CodeLanguage; timeout?: number };
export type CodeStatus = 'starting' | 'queued' | 'running' | 'done' | 'error' | 'timeout' | 'stopped';
export interface CodeOutput {
  type: 'stdout' | 'stderr' | 'result' | 'error';
  text: string;
}
export interface CodeFile {
  /** path inside the working directory */
  name: string;
  size: number;
  mime: string;
  /** the attachment it was downloaded to, if it was */
  attachmentId?: string;
}
/** One run_code call as the chat shows it: the code, what it printed, and what it made. Stored on its tool call. */
export interface CodeRun {
  language: CodeLanguage;
  code: string;
  status: CodeStatus;
  output: CodeOutput[];
  files: CodeFile[];
  notes: string[];
  /** the user's files copied into the sandbox for this run */
  uploaded: string[];
  /** attachment ids of the charts it displayed */
  charts?: string[];
  ms?: number;
  /** where in the reply text the run happened */
  at?: number;
}

export const isFinished = (s: CodeStatus) => s === 'done' || s === 'error' || s === 'timeout' || s === 'stopped';

const LANGS: Record<string, CodeLanguage> = { python: 'python', python3: 'python', py: 'python', bash: 'bash', sh: 'bash', shell: 'bash' };

/** Arguments from the model, tolerating the truncated or loose JSON local models sometimes emit. */
export function parseCodeArgs(args: string): CodeArgs {
  const lang = (v: unknown): CodeLanguage => LANGS[String(v ?? '').toLowerCase()] ?? 'python';
  try {
    const j = JSON.parse(args);
    if (typeof j.code === 'string') return { code: j.code, language: lang(j.language), timeout: typeof j.timeout === 'number' ? j.timeout : undefined };
  } catch {}
  const m = args.match(/"code"\s*:\s*"((?:[^"\\]|\\.)*)/);
  if (m) {
    let code = m[1];
    try {
      code = JSON.parse(`"${code.replace(/\\$/, '')}"`);
    } catch {}
    return { code, language: lang(args.match(/"language"\s*:\s*"(\w+)/)?.[1]) };
  }
  return { code: args, language: 'python' };
}

const kb = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const HEAD = 6000;
const TAIL = 2500;
/** Long output keeps its start and its end (where errors and results are) for the model. */
export function clip(s: string) {
  if (s.length <= HEAD + TAIL) return s;
  return `${s.slice(0, HEAD)}\n[… ${s.length - HEAD - TAIL} characters cut …]\n${s.slice(-TAIL)}`;
}

export const outputText = (r: Pick<CodeRun, 'output'>) => r.output.map((o) => o.text).join('');

/** What the chat model is told about a finished run. */
export function codeResult(r: CodeRun, images: number) {
  const secs = r.ms !== undefined ? ` in ${(r.ms / 1000).toFixed(1)} s` : '';
  const head =
    r.status === 'done'
      ? `Ran successfully${secs}.`
      : r.status === 'error'
        ? `Failed${secs}.`
        : r.status === 'timeout'
          ? `Stopped: timed out${secs}. Make it faster, work on less data, or pass a larger timeout.`
          : 'The user stopped the run.';
  const parts = [head, ...r.notes];
  if (r.uploaded.length) parts.push(`The user's files are in the working directory: ${r.uploaded.join(', ')}.`);
  const out = outputText(r).trim();
  parts.push(out ? `Output:\n${clip(out)}` : 'No output.');
  if (images) parts.push(`${images} chart${images === 1 ? '' : 's'}/image${images === 1 ? '' : 's'} shown to the user.`);
  if (r.files.length) parts.push(`Files created or changed, offered to the user as downloads: ${r.files.map((f) => `${f.name} (${kb(f.size)})`).join(', ')}.`);
  parts.push(
    r.status === 'error'
      ? 'Fix the problem and run again if that makes sense; otherwise tell the user briefly what went wrong.'
      : r.status === 'stopped'
        ? "Reply briefly. Don't run it again unless asked."
        : 'The user sees the code, its output, charts and files in the chat: explain the result, without repeating the code or the full output or linking the files.',
  );
  return parts.join('\n\n');
}

/** The file name a chat attachment gets in the sandbox. */
export const sandboxName = (a: Pick<Attachment, 'name'>) => a.name.replace(/[/\\]/g, '_').trim() || 'file';

const abortError = () => Object.assign(new Error('Aborted'), { name: 'AbortError' });
const MAX_RETRIES = 40;
const MAX_DOWNLOADS = 12;
const MAX_DOWNLOAD_BYTES = 30 * 1024 * 1024;

export interface CodeDeps {
  fetchImpl?: typeof fetch;
  retryMs?: number;
  /** copies a chat attachment into the sandbox */
  upload?: (url: string, a: Attachment, name: string, signal: AbortSignal) => Promise<void>;
  /** downloads a file the run made into the attachments folder */
  save?: (url: string, name: string, mime: string, signal: AbortSignal) => Promise<{ uri: string; size: number }>;
}

/**
 * Runs code in the sandbox session `sessionId` (one per chat): copies the chat's attachments in first, then follows
 * the run to the end by long-polling (a dropped connection just polls again). Aborting `signal` stops the run.
 * Resolves with the text for the model, the run for the chat, and the charts and files it made as attachments.
 */
export async function runCode(
  baseUrl: string,
  sessionId: string,
  args: CodeArgs,
  messageId: string,
  files: Attachment[],
  signal: AbortSignal,
  onProgress: (r: CodeRun) => void,
  o: CodeDeps = {},
): Promise<{ result: string; run: CodeRun; attachments: Attachment[] }> {
  const f = o.fetchImpl ?? authFetch;
  const base = `${trimUrl(baseUrl)}/sessions/${encodeURIComponent(sessionId)}`;
  let run: CodeRun = { language: args.language, code: args.code, status: 'starting', output: [], files: [], notes: [], uploaded: [] };
  onProgress(run);

  // the user's files, once per session (a file with the same name and size is already there)
  if (files.length) {
    let have: { name: string; size: number }[] = [];
    try {
      have = await withRequestDeadline(10000, signal, async (s) => {
        const r = await f(`${base}/files`, { signal: s });
        return r.ok ? r.json() : [];
      });
    } catch {
      if (signal.aborted) throw abortError();
      throw new Error("Can't reach the code sandbox");
    }
    const failed: string[] = [];
    const used = new Map<string, number>();
    for (const a of files) {
      // two "photo.jpg"s become photo.jpg and photo-2.jpg
      const fileBase = sandboxName(a);
      const n = (used.get(fileBase) ?? 0) + 1;
      used.set(fileBase, n);
      const name = n === 1 ? fileBase : fileBase.replace(/(\.[^.]*)?$/, (ext) => `-${n}${ext}`);
      if (have.some((h) => h.name === name && h.size === a.size)) continue;
      try {
        await (o.upload ?? uploadFile)(`${base}/files`, a, name, signal);
        run.uploaded.push(name);
      } catch {
        if (signal.aborted) throw abortError();
        failed.push(name);
      }
    }
    if (failed.length) run.notes.push(`Couldn't copy these files into the sandbox: ${failed.join(', ')}.`);
  }

  let id: string;
  try {
    id = await withRequestDeadline(15000, signal, async (s) => {
    const r = await f(`${base}/exec`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: args.code, language: args.language, timeout: args.timeout }),
      signal: s,
    });
    if (!r.ok) throw Object.assign(new Error(`The code sandbox rejected the run (HTTP ${r.status})`), { http: true });
    return (await r.json()).id;
    });
  } catch (e: any) {
    if (signal.aborted) throw abortError();
    throw e?.http ? e : new Error("Can't reach the code sandbox");
  }
  run = { ...run, status: 'queued' };
  onProgress(run);

  const root = trimUrl(baseUrl);
  const onAbort = () => void f(`${root}/exec/${id}/stop`, { method: 'POST', signal: timeoutSignal(8000) }).catch(() => {});
  signal.addEventListener('abort', onAbort, { once: true });
  let images: { name: string; width?: number; height?: number }[] = [];
  try {
    let version = -1;
    let failures = 0;
    let ended = false;
    while (!ended) {
      try {
        const s = await withRequestDeadline(35000, signal, async (requestSignal) => {
          const r = await f(`${root}/exec/${id}?since=${version}&wait=20`, { signal: requestSignal });
          if (r.status === 404) throw Object.assign(new Error('The code sandbox lost the run. Was it restarted?'), { fatal: true });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.json();
        });
        failures = 0;
        ended = !!s.ended;
        version = s.version;
        images = s.images ?? [];
        run = { ...run, status: s.status, output: s.output ?? [], files: s.files ?? [], notes: [...new Set([...run.notes, ...(s.notes ?? [])])], ms: s.ms ?? undefined };
        onProgress(run);
      } catch (e: any) {
        if (signal.aborted) throw abortError();
        if (e?.fatal) throw e;
        if (++failures > MAX_RETRIES) throw new Error('Lost the connection to the code sandbox');
        await waitForRetry(o.retryMs ?? 1500, signal);
      }
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
  }

  // the charts, then the files (small enough to keep), as attachments of the reply
  const save = o.save ?? saveFile;
  const attachments: Attachment[] = [];
  const charts: string[] = [];
  for (const img of images) {
    try {
      const saved = await retryRead(() => save(`${base}/files/${img.name.split('/').map(encodeURIComponent).join('/')}`, img.name, 'image/png', signal), signal, o.retryMs);
      const aid = newId();
      attachments.push({ id: aid, messageId, kind: 'image', name: img.name.split('/').pop()!, mime: img.name.endsWith('.jpg') ? 'image/jpeg' : 'image/png', size: saved.size, uri: saved.uri, width: img.width, height: img.height, meta: { code: { chart: true } } });
      charts.push(aid);
    } catch {
      if (signal.aborted) throw abortError();
    }
  }
  const made: CodeFile[] = [];
  for (const [i, file] of run.files.entries()) {
    if (i >= MAX_DOWNLOADS || file.size > MAX_DOWNLOAD_BYTES) {
      made.push(file);
      continue;
    }
    try {
      const saved = await retryRead(() => save(`${base}/files/${file.name.split('/').map(encodeURIComponent).join('/')}`, file.name, file.mime, signal), signal, o.retryMs);
      const aid = newId();
      const isImage = /^image\/(png|jpeg|gif|webp)$/.test(file.mime);
      attachments.push({ id: aid, messageId, kind: isImage ? 'image' : 'document', name: file.name.split('/').pop()!, mime: file.mime, size: saved.size, uri: saved.uri, meta: { code: { file: file.name } } });
      made.push({ ...file, attachmentId: aid });
    } catch {
      if (signal.aborted) throw abortError();
      made.push(file);
    }
  }
  run = { ...run, files: made, charts };
  return { result: codeResult(run, images.length), run, attachments };
}

async function uploadFile(url: string, a: Attachment, name: string, signal: AbortSignal) {
  const form = new FormData();
  // global fetch is expo/fetch: it takes expo-file-system Files (Blobs), not RN's {uri,name,type} parts
  form.append('file', new File(a.uri) as unknown as Blob, name);
  await withRequestDeadline(120000, signal, async (s) => {
    const r = await authFetch(url, { method: 'POST', body: form, signal: s });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  });
}

async function saveFile(url: string, name: string, _mime: string, signal: AbortSignal) {
  return withRequestDeadline(120000, signal, (s) => saveFileImpl(url, name, s));
}

async function saveFileImpl(url: string, name: string, signal: AbortSignal) {
  const r = await authFetch(url, { signal });
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
  const bytes = new Uint8Array(await r.arrayBuffer());
  const ext = name.match(/\.[A-Za-z0-9]{1,8}$/)?.[0] ?? '';
  const file = new File(attachmentDir(), `${newId()}${ext}`);
  file.create({ overwrite: true });
  file.write(bytes);
  return { uri: file.uri, size: file.size ?? 0 };
}

/** Settings test: the sandbox answers, and with which Python. */
export async function checkCode(baseUrl: string) {
  const r = await authFetch(`${trimUrl(baseUrl)}/health`, { signal: timeoutSignal(8000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j: { python?: string } = await r.json();
  return j.python ?? '?';
}

/** Deletes a chat's sandbox files when the chat is deleted. Best effort. */
export const deleteCodeSession = (baseUrl: string, sessionId: string) =>
  withBackgroundWork('Cleaning sandbox files', () => authFetch(`${trimUrl(baseUrl)}/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE', signal: timeoutSignal(8000) })).catch(() => {});
