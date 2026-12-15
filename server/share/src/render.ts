import hljs from 'highlight.js/lib/common';
import { Marked, type Tokens } from 'marked';
import { markedHighlight } from 'marked-highlight';
import markedKatex from 'marked-katex-extension';

import type { Stored, StoredImage, StoredMessage } from './types';

const KATEX_CSS = 'https://cdn.jsdelivr.net/npm/katex@0.18.11/dist/katex.min.css';
const HLJS_CSS = 'https://cdn.jsdelivr.net/npm/highlight.js@11.12.0/styles';

export const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

const safeHref = (href: string) => (/^(https?:|mailto:)/i.test(href.trim()) ? href.trim() : null);
/** the app turns `[n]` citations into links whose text is superscript digits */
const CITE = /^[\s\u2009\u200A⁰¹²³⁴⁵⁶⁷⁸⁹]+$/;

const md = new Marked(
  markedHighlight({
    emptyLangClass: 'hljs',
    langPrefix: 'hljs language-',
    highlight(code, lang) {
      const language = hljs.getLanguage(lang) ? lang : 'plaintext';
      return hljs.highlight(code, { language }).value;
    },
  }),
  markedKatex({ throwOnError: false, nonStandard: true }),
  {
    gfm: true,
    renderer: {
      // model output is untrusted: raw HTML shows as text
      html: ({ text }: Tokens.HTML | Tokens.Tag) => esc(text),
      link(this: { parser: { parseInline(t: Tokens.Generic[]): string } }, { href, title, tokens }: Tokens.Link) {
        const text = this.parser.parseInline(tokens);
        const url = safeHref(href);
        if (!url) return text;
        const cite = CITE.test(text) ? ' class="cite"' : '';
        return `<a href="${esc(url)}"${title ? ` title="${esc(title)}"` : ''}${cite} target="_blank" rel="noopener nofollow ugc">${text}</a>`;
      },
      image: ({ href, title, text }: Tokens.Image) => {
        const url = safeHref(href);
        return url && /^https?:/i.test(url) ? `<img src="${esc(url)}" alt="${esc(text)}"${title ? ` title="${esc(title)}"` : ''} loading="lazy">` : esc(text);
      },
    },
  },
);

/** `\[…\]` and `\(…\)` math → `$$…$$` / `$…$`, outside code. */
function normalizeMath(s: string) {
  return s
    .split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/)
    .map((part, i) =>
      i % 2
        ? part
        : part.replace(/\\\[([\s\S]+?)\\\]/g, (_, m) => `$$${m}$$`).replace(/\\\((.+?)\\\)/g, (_, m) => `$${m}$`),
    )
    .join('');
}

function markdown(s: string) {
  const html = md.parse(normalizeMath(s), { async: false }) as string;
  // code blocks get a header with the language and a copy button (app.js)
  return html
    .replace(/<pre><code class="([^"]*)">/g, (_, cls: string) => {
      const lang = /language-(\S+)/.exec(cls)?.[1];
      return `<div class="code"><div class="code-h"><span>${lang && lang !== 'plaintext' ? esc(lang) : 'code'}</span><button type="button" class="copy">Copy</button></div><pre><code class="${cls}">`;
    })
    .replace(/<\/code><\/pre>/g, '</code></pre></div>');
}

const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+[^\s<>"'`.,:;!?)\]]/gi;
const linkify = (s: string) => esc(s).replace(URL_RE, (u) => `<a href="${u}" target="_blank" rel="noopener nofollow ugc">${u}</a>`);

const host = (u: string) => /^[a-z]+:\/\/([^/?#:]+)/i.exec(u)?.[1].replace(/^www\./, '') ?? u;
const kb = (n?: number) => (n == null ? '' : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

function images(list: StoredImage[] | undefined, base: string) {
  if (!list?.length) return '';
  return `<div class="imgs${list.length === 1 ? ' one' : ''}">${list
    .map((im) => {
      const src = esc(base + im.src);
      const size = im.width && im.height ? ` width="${im.width}" height="${im.height}"` : '';
      return `<a href="${src}" target="_blank"><img src="${src}"${size} alt="${esc(im.name ?? '')}" loading="lazy"></a>`;
    })
    .join('')}</div>`;
}

function message(m: StoredMessage, base: string) {
  if (m.role === 'user') {
    const files = (m.files ?? []).map((f) => `<span class="file">${esc(f.name)}${f.size ? ` <small>${kb(f.size)}</small>` : ''}</span>`).join('');
    return `<section class="msg user">${images(m.images, base)}${files ? `<div class="files">${files}</div>` : ''}${m.content.trim() ? `<div class="bubble">${linkify(m.content)}</div>` : ''}</section>`;
  }
  const at = Math.min(m.images?.length ? (m.at ?? m.content.length) : m.content.length, m.content.length);
  const [before, after] = [m.content.slice(0, at).trim(), m.content.slice(at).trim()];
  const sources = m.sources?.length
    ? `<div class="sources">${m.sources.map((s, i) => `<a href="${esc(safeHref(s.url) ?? '#')}" title="${esc(s.title)}" target="_blank" rel="noopener nofollow ugc"><b>${i + 1}</b>${esc(host(s.url))}</a>`).join('')}</div>`
    : '';
  return `<section class="msg bot">${before ? `<div class="md">${markdown(before)}</div>` : ''}${images(m.images, base)}${after ? `<div class="md">${markdown(after)}</div>` : ''}${sources}</section>`;
}

const date = (ms: number) => new Date(ms).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

const head = (title: string, extra = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#FFFFFF" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0D0D0D" media="(prefers-color-scheme: dark)">
<title>${esc(title)}</title>${extra}
<link rel="preconnect" href="https://rsms.me"><link rel="stylesheet" href="https://rsms.me/inter/inter.css">
<style>${CSS}</style></head>`;

export function renderPage(chat: Stored, pageUrl: string, imageBase: string) {
  const firstUser = chat.messages.find((m) => m.role === 'user')?.content.replace(/\s+/g, ' ').trim() ?? '';
  const firstImage = chat.messages.flatMap((m) => m.images ?? [])[0];
  const origin = new URL(pageUrl).origin;
  const og = [
    `<meta property="og:type" content="article">`,
    `<meta property="og:title" content="${esc(chat.title)}">`,
    `<meta property="og:url" content="${esc(pageUrl)}">`,
    firstUser && `<meta property="og:description" content="${esc(firstUser.slice(0, 200))}">`,
    firstUser && `<meta name="description" content="${esc(firstUser.slice(0, 200))}">`,
    firstImage && `<meta property="og:image" content="${esc(origin + imageBase + firstImage.src)}">`,
    `<meta name="twitter:card" content="${firstImage ? 'summary_large_image' : 'summary'}">`,
    `<link rel="stylesheet" href="${KATEX_CSS}">`,
    `<link rel="stylesheet" href="${HLJS_CSS}/github.min.css" media="(prefers-color-scheme: light)">`,
    `<link rel="stylesheet" href="${HLJS_CSS}/github-dark.min.css" media="(prefers-color-scheme: dark)">`,
    `<script src="/app.js" defer></script>`,
  ]
    .filter(Boolean)
    .join('\n');
  const meta = [chat.model, date(chat.updatedAt)].filter(Boolean).map((s) => esc(s!)).join(' · ');
  return `${head(chat.title, og)}<body>
<header><h1>${esc(chat.title)}</h1><p>${meta}</p></header>
<main>${chat.messages.map((m) => message(m, imageBase)).join('\n')}</main>
<footer>Shared chat · ${chat.messages.length} message${chat.messages.length === 1 ? '' : 's'} · read only</footer>
</body></html>`;
}

export const notFoundPage = () =>
  `${head('Link not found')}<body class="empty"><main><h1>This link isn’t available</h1><p>It may have been deleted by the person who shared it.</p></main></body></html>`;

/** Copy buttons for code blocks. Served from /app.js so the CSP can stay script-src 'self'. */
export const APP_JS = `document.addEventListener('click',async e=>{
const b=e.target.closest('.copy');if(!b)return;
const code=b.closest('.code').querySelector('code').innerText;
try{await navigator.clipboard.writeText(code);b.textContent='Copied';setTimeout(()=>{b.textContent='Copy'},1500)}catch{b.textContent='Select and copy'}
});`;

const CSS = `
:root{--bg:#fff;--surface:#F7F7F8;--surface2:#EFEFF1;--border:#E5E5E7;--text:#0D0D0D;--muted:#5D5D63;--faint:#9A9AA1;--accent:#2F6BFF;--bubble:#F1F1F3}
@media (prefers-color-scheme:dark){:root{--bg:#0D0D0D;--surface:#171717;--surface2:#212121;--border:#2A2A2A;--text:#ECECEC;--muted:#A3A3A3;--faint:#6B6B6B;--accent:#7AA2FF;--bubble:#2A2A2A}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.65 Inter,InterVariable,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;font-feature-settings:"cv11","ss01";-webkit-font-smoothing:antialiased}
header,main,footer{max-width:760px;margin:0 auto;padding:0 20px}
header{padding-top:48px;padding-bottom:24px;border-bottom:1px solid var(--border);margin-bottom:28px}
h1{font-size:28px;line-height:1.2;letter-spacing:-.02em;font-weight:600;margin:0 0 6px}
header p{margin:0;color:var(--muted);font-size:14px}
footer{color:var(--faint);font-size:13px;padding-top:32px;padding-bottom:48px;text-align:center}
.msg{margin:0 0 28px}
.msg.user{display:flex;flex-direction:column;align-items:flex-end;gap:8px}
.bubble{background:var(--bubble);border-radius:20px;padding:10px 16px;max-width:85%;white-space:pre-wrap;overflow-wrap:anywhere}
.bubble a{color:var(--accent)}
.files{display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end}
.file{font-size:13px;border:1px solid var(--border);border-radius:10px;padding:6px 10px;color:var(--muted)}
.file small{color:var(--faint)}
.imgs{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px;width:100%;margin:4px 0 14px}
.msg.user .imgs{max-width:420px;margin:0}
.imgs.one{grid-template-columns:minmax(0,520px)}
.msg.user .imgs.one{grid-template-columns:minmax(0,320px);justify-content:end}
.imgs img{width:100%;height:auto;display:block;border-radius:14px;background:var(--surface)}
.imgs.one img{width:auto;max-width:100%}
.msg.user .imgs.one a{justify-self:end}
.md{overflow-wrap:break-word}
.md>:first-child{margin-top:0}.md>:last-child{margin-bottom:0}
.md p,.md ul,.md ol,.md blockquote,.md table,.md .code{margin:0 0 14px}
.md h1,.md h2,.md h3,.md h4{font-weight:600;line-height:1.3;margin:22px 0 8px}
.md h1{font-size:22px}.md h2{font-size:20px}.md h3{font-size:18px}.md h4{font-size:16px}
.md ul,.md ol{padding-left:24px}.md li{margin:4px 0}.md li::marker{color:var(--muted)}
.md a{color:var(--accent);text-decoration:none}.md a:hover{text-decoration:underline}
.md a.cite{font-size:12px;font-weight:500;background:var(--surface2);border-radius:6px;padding:1px 4px;vertical-align:2px;line-height:1}
.md blockquote{border-left:3px solid var(--border);padding-left:12px;color:var(--muted)}
.md hr{border:0;border-top:1px solid var(--border);margin:20px 0}
.md img{max-width:100%;border-radius:12px}
.md table{border-collapse:separate;border-spacing:0;border:1px solid var(--border);border-radius:10px;display:block;overflow-x:auto;max-width:100%;font-size:14.5px;line-height:1.45}
.md th,.md td{padding:8px 12px;border-bottom:1px solid var(--border);text-align:left;vertical-align:top}
.md th{background:var(--surface);font-weight:600}.md tr:last-child td{border-bottom:0}
code{font-family:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.875em}
.md :not(pre)>code{background:var(--surface2);border-radius:6px;padding:2px 5px}
.code{border:1px solid var(--border);border-radius:12px;overflow:hidden;background:var(--surface)}
.code-h{display:flex;justify-content:space-between;align-items:center;padding:6px 8px 6px 14px;font-size:12px;color:var(--muted);border-bottom:1px solid var(--border)}
.copy{font:inherit;color:var(--muted);background:none;border:0;border-radius:6px;padding:4px 8px;cursor:pointer}
.copy:hover{background:var(--surface2);color:var(--text)}
.code pre{margin:0;padding:14px;overflow-x:auto;font-size:13.5px;line-height:1.55}
.code pre code.hljs{background:none;padding:0}
.katex-display{overflow-x:auto;overflow-y:hidden;padding:4px 0}
.sources{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px}
.sources a{display:inline-flex;gap:6px;align-items:center;font-size:12.5px;color:var(--muted);text-decoration:none;border:1px solid var(--border);border-radius:999px;padding:4px 10px 4px 6px;max-width:220px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sources a:hover{color:var(--text);background:var(--surface)}
.sources b{font-weight:600;font-size:11px;background:var(--surface2);border-radius:999px;min-width:18px;height:18px;display:inline-flex;align-items:center;justify-content:center}
body.empty main{padding-top:20vh;text-align:center}
body.empty p{color:var(--muted)}
`;
