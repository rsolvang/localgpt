import type { Attachment, Message } from './db';
import type { ApiMessage, ContentPart } from './llm';
import { MANAGE_CHATS_PROMPT, PAST_CHATS_PROMPT, START_CHAT_PROMPT } from './pastChats';

export const estimateTokens = (s: string) => Math.ceil(s.length / 4);

const fmtDate = (d: Date) => d.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

export function systemPrompt(o: { custom: string; date: Date; searchEnabled: boolean; fetchEnabled?: boolean; imageEnabled?: boolean; browseEnabled?: boolean; codeEnabled?: boolean; pastChats?: boolean; manageChats?: boolean; startChat?: boolean; call: boolean }) {
  const parts = [o.custom.trim() || 'You are a helpful, precise assistant. Use Markdown when it helps readability.', `Today is ${fmtDate(o.date)}.`];
  if (o.searchEnabled)
    parts.push(
      `You have a web_search tool. Use it whenever the question involves current events, ${o.browseEnabled ? '' : 'prices, '}weather, recent releases, specific facts you are not certain about, or anything after your training data. After searching, answer directly and cite sources inline as [n].`,
    );
  if (o.fetchEnabled)
    parts.push(
      'You have a fetch_url tool. When the user gives or pastes a URL and wants to know what is on it (summarize, explain, answer questions, extract), call it with that URL instead of guessing from the address. Then answer from the page and cite it inline as [n]. If it fails, say so briefly.',
    );
  if (o.imageEnabled)
    parts.push(
      'You have a generate_image tool. Call it whenever the user wants a picture: to draw, paint, illustrate, design, imagine, visualize or show something, a logo, a wallpaper, a photo of something. Do not call it to explain things that words answer better. Write the prompt yourself: rich, specific English, even if the user wrote another language. To edit the user\'s attached photo or your last image, call it with edit: true and a prompt saying what to change and what must stay the same (face, pose, background…); otherwise, to change an earlier image, call it again with a complete new prompt that keeps what the user liked. After the image appears, reply in one short sentence in the user\'s language; do not describe the image or repeat the prompt.',
    );
  if (o.browseEnabled)
    parts.push(
      'You have a browse tool that operates a real web browser while the user watches. Use it on your own, without being asked, whenever the answer depends on the user\'s specifics on a live site: prices, availability or quotes for their dates, places, number of people or options (flights, hotels, car rentals, tickets, restaurant tables, deliveries); booking or reserving; checking the status of an order, shipment, application or account; comparing options that only show after entering details; filling in any form; anything behind a site\'s search, filters or menus. For these, browse instead of web_search: a search is one pass over generic pages and can\'t enter the user\'s details. Use web_search or fetch_url for general facts and for reading a page. Give browse one complete task with every detail you know, from this conversation and from what you know about the user (dates, cities, number of travelers and their ages, budget, preferences such as direct flights or a room type), and what to report back, e.g. "On booking.com find hotels in Lisbon for 2 adults, 12-15 March 2027, under 150 EUR a night, rated 8+; report the 3 cheapest with price, rating and area". Fill in sensible defaults yourself (one adult, economy, the user\'s home city as the origin) and mention them in your answer; ask the user first only for a required detail that can\'t reasonably be defaulted, such as travel dates when none were given. The browser stops before logins, payments and sending anything. When the user has to do part of it themselves (log in, enter details, choose something), keep that inside the task, e.g. "sign the user in to GitHub (they type their own credentials), then open their notifications": the browser hands them control at that point and carries on afterwards. Never end a task at a page the user still has to act on. Afterwards answer from its result in a few sentences.',
    );
  if (o.codeEnabled)
    parts.push(
      "You have a run_code tool: a sandbox on the user's server that runs Python (a persistent session per chat, so variables, imports and files carry over between calls; numpy, pandas, scipy, sympy, scikit-learn, matplotlib and file libraries are installed, pip works) or bash, with internet access. Call it on your own, without being asked, whenever running code gives a more reliable answer than reasoning in your head: any arithmetic beyond a step or two, percentages, compound interest, loans, statistics, counting things in text, date and time calculations, unit and currency math, solving equations, probabilities and simulations; analyzing, cleaning, summarizing or converting files the user attached (CSV, Excel, JSON, PDF, Word, images; they are in the working directory under their names, complete, even when the copy in this chat is cut short); charts and plots of data (plt.show() displays them); making files the user asks for (spreadsheets, Word or PDF documents, CSV, converted or resized images, zip archives: save them in the working directory and they appear in the chat as downloads); and checking that a script or algorithm you wrote actually works. Don't use it for facts you know, for opinions or writing, or for code the user only wants to read. Run complete code and print what you need. If it fails, read the error, fix it and run again (a few tries at most). Afterwards explain the result in plain words; the user already sees the code, its output, charts and files, so don't repeat them or link the files.",
    );
  if (o.pastChats) parts.push(PAST_CHATS_PROMPT);
  if (o.pastChats && o.manageChats) parts.push(MANAGE_CHATS_PROMPT);
  if (o.pastChats && o.startChat) parts.push(START_CHAT_PROMPT);
  if (!o.call)
    parts.push(
      'When the user wants something runnable or visual (a web page, game, tool, chart, diagram, UI mockup), write it as ONE complete code block and the app shows it as a live preview: ```html for a self-contained page (inline CSS and JS), or ```jsx for a single React component with `export default` (only React is importable; style with inline styles or a <style> element). Add a title after the language when useful, like ```html title="Snake game".' +
        (o.codeEnabled ? ' That preview is for showing an interactive page to the user; to compute something, analyze data or make a file, use run_code instead.' : ''),
    );
  if (o.call)
    parts.push(
      'You are in a live voice conversation. Reply in short, natural spoken sentences. No Markdown, lists, tables, code, or URLs. Keep answers under 80 words unless asked for more.',
    );
  return parts.join('\n\n');
}

/**
 * Instructions for the speech-to-speech model. It is small and treats anything in its context as something to talk
 * about, so memories and earlier turns come first as fenced notes and the rules come last, where it weighs them most.
 * A turn with no words (a VAD false start) gets a fixed reply; without that rule it recites the notes or describes the noise.
 */
export function voiceSystemPrompt(o: { custom: string; date: Date; memories: string[]; history: string }) {
  const notes = [o.memories.length ? `About the user:\n${o.memories.map((m) => `- ${m}`).join('\n')}` : '', o.history ? `Earlier text chat:\n${o.history}` : '']
    .filter(Boolean)
    .join('\n\n');
  return [
    // kept when empty: without the block, a turn with no words gets the noise described instead of the fixed reply
    `<notes>\n${notes || '(nothing yet)'}\n</notes>\n\nThe notes above are private reference. Use one only when the user's question needs it; never bring them up yourself.`,
    o.custom.trim(),
    `You are a helpful voice assistant talking with the user out loud. Today is ${fmtDate(o.date)}.`,
    'Reply only to the words the user just spoke, in short, natural spoken sentences. No Markdown, lists, or URLs. Keep answers under 60 words unless asked for more.',
    `If the user's audio has no clear words (silence, noise, music, a cough), reply with exactly: "Sorry, I didn't catch that." Never describe the audio and never mention the notes.`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** System-prompt section for the Memory setting: the saved memories (compact bullets) and how to add one. */
export function memoryPrompt(memories: string[]) {
  const head =
    'You have a remember tool. Call it when the user asks you to remember something or states a lasting preference about themselves; then confirm briefly.';
  // ponytail: every memory goes in; trim to a token budget if lists grow past a few hundred lines
  if (!memories.length) return head;
  return `${head}\n\nWhat you know about the user from earlier conversations (use it when relevant, without announcing it):\n${memories.map((m) => `- ${m}`).join('\n')}`;
}

/** Cuts document text to `budgetTokens`, preferring whole pages, with an explicit truncation marker. */
export function fitDocument(text: string, pages: string[] | null, budgetTokens: number): { text: string; truncated: boolean; includedPages?: number } {
  const maxChars = budgetTokens * 4;
  if (text.length <= maxChars) return { text, truncated: false };
  if (pages?.length) {
    let used = 0;
    let n = 0;
    while (n < pages.length && used + pages[n].length + 2 <= maxChars) used += pages[n++].length + 2;
    n = Math.max(1, n);
    return {
      text: pages.slice(0, n).join('\n\n').slice(0, maxChars) + `\n[truncated: showed pages 1–${n} of ${pages.length}]`,
      truncated: true,
      includedPages: n,
    };
  }
  return { text: text.slice(0, maxChars) + '\n[truncated]', truncated: true };
}

export const documentBlock = (a: Attachment) =>
  `<document name="${a.name.replace(/"/g, "'")}"${a.meta?.pages ? ` pages="${a.meta.pages}"` : ''}>\n${a.text ?? ''}\n</document>`;

/** Rough token cost of one image for vision models (varies by resolution; this errs on the safe side). */
const IMAGE_TOKENS = 1000;
/** Share of the context window that history may fill; the rest is left for the reply. */
const HISTORY_SHARE = 0.8;

type Plan = { m: Message; mode: 'full' | 'light' };

const userText = (m: Message, light: boolean) => {
  const atts = m.attachments ?? [];
  const docs = atts.filter((a) => a.kind === 'document').map((a) => (light ? `[document omitted: ${a.name}]` : documentBlock(a)));
  const imgs = light ? atts.filter((a) => a.kind === 'image').map(() => '[image omitted]') : [];
  return [...docs, ...imgs, m.content].filter(Boolean).join('\n\n');
};
const roundsText = (m: Message) => (m.rounds ?? []).flatMap((r) => r.calls.map((c) => c.args + c.result)).join('');

function cost(m: Message, light: boolean) {
  if (m.role === 'user') {
    const images = light ? 0 : (m.attachments ?? []).filter((a) => a.kind === 'image').length;
    return estimateTokens(userText(m, light)) + images * IMAGE_TOKENS;
  }
  return estimateTokens(m.content + (light ? '' : roundsText(m)));
}

/**
 * Chooses what history fits in the context window, newest first: recent turns go in whole; once the budget
 * runs short, older turns lose their document text, images and search results (placeholders remain); if even
 * that doesn't fit, the oldest turns are left out. The newest message is always sent whole.
 */
function planHistory(history: Message[], budget: number): Plan[] {
  const msgs = history.filter((m) => !(m.status === 'error' && !m.content));
  const out: Plan[] = [];
  let left = budget;
  let degraded = false;
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    const full = cost(m, false);
    if (i === msgs.length - 1 || (!degraded && full <= left)) {
      out.push({ m, mode: 'full' });
      left -= full;
      continue;
    }
    const light = cost(m, true);
    if (light > left) break;
    degraded = true;
    out.push({ m, mode: 'light' });
    left -= light;
  }
  out.reverse();
  while (out.length > 1 && out[0].m.role !== 'user') out.shift(); // templates expect a user turn first
  return out;
}

export async function buildApiMessages({
  system,
  history,
  readImage,
  nCtx = 1_000_000,
}: {
  system: string;
  history: Message[];
  readImage: (a: Attachment) => Promise<string>;
  /** context window of the server; history is fitted into it */
  nCtx?: number;
}): Promise<ApiMessage[]> {
  const out: ApiMessage[] = [{ role: 'system', content: system }];
  // Stored transcripts remain complete for future search. Fit copies for this request so
  // a long walk/document cannot overflow the model just because it was saved as context.
  const fitted = history.map((m) => {
    const count = m.attachments?.filter((a) => a.kind === 'document').length ?? 0;
    if (!count) return m;
    const budget = Math.max(1, Math.floor(nCtx * 0.5 / count));
    return { ...m, attachments: m.attachments!.map((a) => a.kind === 'document' && a.text ? { ...a, text: fitDocument(a.text, null, budget).text } : a) };
  });
  const plan = planHistory(fitted, Math.floor(nCtx * HISTORY_SHARE) - estimateTokens(system));
  for (const { m, mode } of plan) {
    const light = mode === 'light';
    if (m.role === 'user') {
      const text = userText(m, light);
      const imgs = light ? [] : (m.attachments ?? []).filter((a) => a.kind === 'image');
      if (!imgs.length) {
        out.push({ role: 'user', content: text });
        continue;
      }
      const parts: ContentPart[] = [{ type: 'text', text }];
      for (const a of imgs) parts.push({ type: 'image_url', image_url: { url: await readImage(a) } });
      out.push({ role: 'user', content: parts });
    } else {
      if (!light) {
        for (const r of m.rounds ?? []) {
          out.push({
            role: 'assistant',
            content: null,
            tool_calls: r.calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args } })),
          });
          for (const c of r.calls) out.push({ role: 'tool', tool_call_id: c.id, content: c.result });
        }
      }
      if (m.content) out.push({ role: 'assistant', content: m.content });
    }
  }
  return out;
}
