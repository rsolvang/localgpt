import type { TurnDeps } from './agent';
import { browse } from './browser';
import { runCode } from './code';
import { generateImage } from './comfy';
import type { Attachment } from './db';
import { streamChat } from './llm';
import { fetchUrl, webSearch } from './search';
import type { Settings } from './settings';
import { privateFile } from './privateFiles';

export function chatToolFlags(s: Settings, apiKey: string, call = false) {
  return { searchEnabled: s.searchProvider !== 'off' && !!apiKey, fetchEnabled: s.searchProvider !== 'off', imageEnabled: !!s.imageUrl.trim() && !call, browseEnabled: !!s.browserUrl?.trim() && !call, codeEnabled: !!s.codeUrl?.trim() && !call };
}

/** Both storage adapters use these identical browser, Python, web, image and transport implementations. */
export function createChatTools(o: {
  settings: Settings; apiKey: string; chatId: string; messageId: string; model?: string | null;
  files: Attachment[]; private: boolean; call?: boolean; forceImage?: boolean;
  remember?: TurnDeps['remember']; pastChats?: TurnDeps['pastChats'];
  imageSources?: (args: Parameters<NonNullable<TurnDeps['image']>>[0]) => string[] | undefined;
  valid?: () => boolean;
}): TurnDeps {
  const s = o.settings;
  const flags = chatToolFlags(s, o.apiKey, o.call);
  return {
    stream: (messages, tools, signal, opts) => streamChat({ baseUrl: s.serverUrl, model: o.model ?? s.model, messages, tools, temperature: s.temperature, signal, toolChoice: opts?.toolChoice, thinking: o.call || o.forceImage ? false : undefined }),
    search: flags.searchEnabled ? (q, signal) => webSearch(q, { provider: s.searchProvider, apiKey: o.apiKey, fast: o.call, signal }) : null,
    fetchUrl: flags.fetchEnabled ? (url, signal) => fetchUrl(url, { provider: s.searchProvider, apiKey: o.apiKey, signal }) : null,
    image: flags.imageEnabled ? async (args, signal, progress) => {
      const result = await generateImage(s.imageUrl, { ...args, sources: o.imageSources?.(args) }, o.messageId, signal, progress);
      return o.private ? privateFile(o.chatId, result, o.valid ?? (() => !signal.aborted)) : result;
    } : null,
    browse: flags.browseEnabled ? async (args, signal, progress) => {
      const result = await browse(s.browserUrl, args, o.messageId, signal, progress);
      return o.private && result.shot ? { ...result, shot: privateFile(o.chatId, result.shot, o.valid ?? (() => !signal.aborted)) } : result;
    } : null,
    code: flags.codeEnabled ? async (args, signal, progress) => {
      const result = await runCode(s.codeUrl, o.private ? `private-${o.chatId}` : o.chatId, args, o.messageId, o.files, signal, progress);
      return o.private ? { ...result, attachments: result.attachments.map((a) => privateFile(o.chatId, a, o.valid ?? (() => !signal.aborted))) } : result;
    } : null,
    remember: !o.private && s.memory ? o.remember : null,
    pastChats: o.pastChats ?? null,
  };
}
