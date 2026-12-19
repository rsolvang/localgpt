import { hostOf } from './citations';
import type { ToolCall } from './db';

export type ToolKind = 'search' | 'fetch' | 'image' | 'browse' | 'code' | 'memory' | 'pastChats' | 'newChat' | 'other';

export interface ToolLabel {
  kind: ToolKind;
  /** what it did ("Searched the web"), or is doing while it runs ("Searching the web") */
  title: string;
  /** the argument that matters: a query, a host, a prompt */
  detail?: string;
}

/** Arguments as an object, tolerating the truncated JSON local models emit. */
export function parseArgs(args: string): Record<string, unknown> {
  try {
    const j = JSON.parse(args);
    if (j && typeof j === 'object' && !Array.isArray(j)) return j;
  } catch {}
  const out: Record<string, unknown> = {};
  for (const m of args.matchAll(/"(\w+)"\s*:\s*"((?:[^"\\]|\\.)*)/g)) out[m[1]] = m[2].replace(/\\n/g, '\n').replace(/\\"/g, '"');
  return out;
}

/** Arguments pretty-printed for the inspector; raw if they aren't JSON. */
export function prettyArgs(args: string) {
  try {
    return JSON.stringify(JSON.parse(args), null, 2);
  } catch {
    return args;
  }
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

export function toolLabel(call: Pick<ToolCall, 'name' | 'args'>, running = false): ToolLabel {
  const a = parseArgs(call.args);
  const t = (done: string, doing: string) => (running ? doing : done);
  switch (call.name) {
    case 'web_search':
      return { kind: 'search', title: t('Searched the web', 'Searching the web'), detail: str(a.query) };
    case 'fetch_url': {
      const url = str(a.url);
      return { kind: 'fetch', title: t('Read', 'Reading'), detail: url ? hostOf(url) : undefined };
    }
    case 'generate_image':
      return { kind: 'image', title: a.edit === true ? t('Edited an image', 'Editing an image') : t('Generated an image', 'Generating an image'), detail: str(a.prompt) };
    case 'browse':
      return { kind: 'browse', title: t('Used the browser', 'Using the browser'), detail: str(a.task) };
    case 'run_code':
      return { kind: 'code', title: t(`Ran ${a.language === 'bash' ? 'a command' : 'code'}`, `Running ${a.language === 'bash' ? 'a command' : 'code'}`), detail: str(a.code)?.split('\n')[0] };
    case 'remember':
      return { kind: 'memory', title: t('Saved to memory', 'Saving to memory'), detail: str(a.fact) };
    case 'search_past_chats':
      return { kind: 'pastChats', title: t('Searched past chats', 'Searching past chats'), detail: str(a.query) };
    case 'read_chat':
      return { kind: 'pastChats', title: t('Read a past chat', 'Reading a past chat') };
    case 'list_chats':
      return { kind: 'pastChats', title: t('Listed recent chats', 'Listing recent chats'), detail: str(a.query) };
    case 'start_chat':
      return { kind: 'newChat', title: t('Started a new chat', 'Starting a new chat'), detail: str(a.title) ?? str(a.message) };
    default:
      return { kind: 'other', title: t(`Used ${call.name}`, `Using ${call.name}`) };
  }
}

/** Header line for a finished set of calls: "Searched the web, read 2 pages". */
export function toolSummary(calls: Pick<ToolCall, 'name' | 'args'>[]) {
  if (calls.length === 1) {
    const l = toolLabel(calls[0]);
    return l.kind === 'fetch' && l.detail ? `${l.title} ${l.detail}` : l.title;
  }
  return `Used ${calls.length} tools`;
}
