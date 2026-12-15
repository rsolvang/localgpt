const SUP = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const sup = (n: string) => n.replace(/\d/g, (d) => SUP[+d]);

const FENCE = /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/;
const LINK = /!?\[(?:[^[\]\n]|\[[^[\]\n]*\])*\]\((?:[^()\n]|\([^()\n]*\))*\)/;
const CODE_SPAN = /``[^\n]*?``|`[^`\n]*`/;
const AUTOLINK = /<[a-z][\w+.-]*:[^\s<>]*>|<[^\s<>@]+@[^\s<>]+>/;
const REF_DEF = /(?:^|\n) {0,3}\[[^\]\n]+\]:[^\n]*/;
/** Code, links, autolinks and reference definitions: regions whose text must not be rewritten. Odd indexes after split. */
const PROTECTED = new RegExp(`(${[FENCE, LINK, CODE_SPAN, AUTOLINK, REF_DEF].map((r) => r.source).join('|')})`, 'i');

/**
 * Turns bare `[n]` citations into small superscript pill links `[ ⁿ ](cite:n)`, skipping code spans/blocks and existing links.
 * A `[n]` directly followed by another `[m]` (run of citations) must still link, so only `[n][word]` reference links are skipped.
 */
export function linkCitations(md: string, count: number) {
  if (!count) return md;
  return md
    .split(PROTECTED)
    .map((part, i) =>
      i % 2
        ? part
        : part.replace(/\[(\d{1,2})\](?!\(|:|\[(?!\d{1,2}\]))/g, (m, n) => (+n >= 1 && +n <= count ? `\u200A[\u2009${sup(n)}\u2009](cite:${n})` : m)),
    )
    .join('');
}

// stops at whitespace, markdown/HTML delimiters, quotes, and CJK/fullwidth punctuation
const BARE_URL = /(?:https?:\/\/|www\.)[^\s<>`"'[\]{}|\\^\u2018\u2019\u201C\u201D\u00AB\u00BB\u2026\u3000-\u303F\uFF01-\uFF0F\uFF1A-\uFF20]+/gi;
const VALID_URL = /^(?:https?:\/\/[a-z0-9\u00C0-\uFFFF]|www\.[a-z0-9\u00C0-\uFFFF-]+\.[a-z0-9\u00C0-\uFFFF])/i;
const count = (s: string, ch: string) => s.split(ch).length - 1;

/** GFM-style: trailing sentence punctuation / emphasis markers and unbalanced `)` are not part of the URL. */
function trimUrl(u: string) {
  for (;;) {
    const ch = u[u.length - 1];
    if ('.,:;!?*_~'.includes(ch) || (ch === ')' && count(u, '(') < count(u, ')'))) u = u.slice(0, -1);
    else return u;
  }
}

const escapeMd = (s: string) => s.replace(/[\\`*_~[\]]/g, '\\$&');

/**
 * Makes every bare URL an explicit link. md4c's permissive autolinks reject URLs with ports, `@`/`(`/`:` in the path,
 * `%`/`/` in the query, or a quote/colon right before/after, so they rendered as dead text. Scheme URLs become `<url>`
 * autolinks (exact href, no emphasis parsing); `www.` ones get an https href. An inline code span holding just a URL
 * is wrapped in a link. Code blocks, existing links/autolinks and reference definitions are left alone.
 */
export function linkifyMarkdown(md: string) {
  if (!/https?:\/\/|www\./i.test(md)) return md;
  return md
    .split(PROTECTED)
    .map((part, i) => {
      if (i % 2) {
        const code = part.match(/^`([^`\s]+)`$/)?.[1];
        return code && trimUrl(code) === code && VALID_URL.test(code) ? `[${part}](<${/^www\./i.test(code) ? 'https://' + code : code}>)` : part;
      }
      return part.replace(BARE_URL, (m: string, off: number, s: string) => {
        // mid-word, or the start of a link/autolink still streaming in
        if (/[a-z0-9@./:\\<-]/i.test(s[off - 1] ?? ' ') || s.slice(off - 2, off) === '](') return m;
        const url = trimUrl(m);
        if (!VALID_URL.test(url)) return m;
        return (/^www\./i.test(url) ? `[${escapeMd(url)}](<https://${url}>)` : `<${url}>`) + m.slice(url.length);
      });
    })
    .join('');
}

/** Plain text → alternating text / URL segments (odd indexes are URLs), with the same boundary rules as linkifyMarkdown. */
export function splitUrls(text: string): string[] {
  const out = [''];
  let last = 0;
  for (const m of text.matchAll(BARE_URL)) {
    const off = m.index!;
    const url = trimUrl(m[0]);
    if (/[a-z0-9@./:\\-]/i.test(text[off - 1] ?? ' ') || !VALID_URL.test(url)) continue;
    out[out.length - 1] += text.slice(last, off);
    out.push(url, '');
    last = off + url.length;
  }
  out[out.length - 1] += text.slice(last);
  return out;
}

/** remend escapes `a~b` against false strikethrough even inside `<url>` autolinks, where the backslash is literal. */
export const unescapeAutolinks = (md: string) => md.replace(/<[a-z][\w+.-]*:[^\s<>]*>/gi, (m) => m.replace(/\\~/g, '~'));

/**
 * Href from a markdown link → something Linking/WebBrowser can open, or null. Lowercases the scheme, adds one to
 * scheme-less hosts (`example.com/x` → https, `localhost:3000` / LAN IPs → http), bare emails → mailto.
 * Relative paths and in-page anchors have nothing to open.
 */
export function normalizeHref(url: string): string | null {
  const u = url.trim();
  if (!u || u.startsWith('#') || (u.startsWith('/') && !u.startsWith('//'))) return null;
  if (u.startsWith('//')) return 'https:' + u;
  const scheme = u.match(/^([a-z][a-z0-9+.-]*):(?!\d)/i);
  if (scheme) return scheme[1].toLowerCase() + u.slice(scheme[1].length);
  if (/^[^\s/?#@:]+@[^\s/?#@]+\.[a-z]{2,}$/i.test(u)) return 'mailto:' + u;
  const host = u.match(/^(?:[a-z0-9-]+\.)*[a-z0-9-]+(?=(?::\d+)?(?:[/?#]|$))/i)?.[0];
  if (!host) return null;
  if (/^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|.+\.local)$/i.test(host)) return 'http://' + u;
  return host.includes('.') ? 'https://' + u : null;
}

export const hostOf = (url: string) => {
  const m = url.match(/^[a-z]+:\/\/([^/?#:]+)/i);
  return m ? m[1].replace(/^www\./, '') : url;
};

export const faviconFor = (url: string) => `https://www.google.com/s2/favicons?domain=${hostOf(url)}&sz=64`;
