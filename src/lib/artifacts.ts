/**
 * Artifacts: complete, runnable code blocks in a reply (a full HTML page, an SVG, or a React component)
 * that the chat shows as a card opening a live preview instead of a plain code block.
 */
export type Artifact = { kind: 'html' | 'react'; lang: string; title: string; code: string };
export type Segment = { md: string } | { artifact: Artifact };

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HTML_LANGS = ['html', 'svg'];
const REACT_LANGS = ['jsx', 'tsx', 'react'];

const spaced = (s: string) => s.replace(/([a-z])([A-Z])/g, '$1 $2');

function toArtifact(info: string, code: string): Artifact | null {
  const lang = (info.trim().split(/\s+/)[0] ?? '').toLowerCase();
  const tagged = /\bartifact\b/i.test(info);
  const titled = /title=["']([^"']+)["']/i.exec(info)?.[1];
  let kind: Artifact['kind'] | null = null;
  if (HTML_LANGS.includes(lang)) {
    if (tagged || /<(!doctype|html|body)\b/i.test(code) || (lang === 'svg' && /<svg\b/i.test(code))) kind = 'html';
  } else if (REACT_LANGS.includes(lang)) {
    if (tagged || /export\s+default\b/.test(code) || /createRoot|ReactDOM\.render/.test(code)) kind = 'react';
  } else if (lang === 'artifact') {
    kind = /^\s*</.test(code) ? 'html' : 'react';
  }
  if (!kind) return null;
  const named =
    kind === 'html'
      ? /<title>([^<]+)<\/title>/i.exec(code)?.[1]
      : /export\s+default\s+(?:function|class)\s+(\w+)/.exec(code)?.[1] ?? /export\s+default\s+(\w+)/.exec(code)?.[1];
  const title = (titled ?? (named && spaced(named)) ?? (kind === 'react' ? 'React app' : lang === 'svg' ? 'SVG image' : 'Web page')).trim();
  return { kind, lang: lang === 'artifact' ? (kind === 'html' ? 'html' : 'jsx') : lang, title, code };
}

/** Splits markdown into text and artifact segments. Unclosed fences (still streaming) stay as markdown. */
export function splitArtifacts(text: string): Segment[] {
  const lines = text.split('\n');
  const out: Segment[] = [];
  let md: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const open = FENCE.exec(lines[i]);
    if (!open) {
      md.push(lines[i]);
      continue;
    }
    const close = new RegExp(`^ {0,3}${open[1][0] === '`' ? '`' : '~'}{${open[1].length},}\\s*$`);
    let j = i + 1;
    while (j < lines.length && !close.test(lines[j])) j++;
    if (j === lines.length) {
      md.push(...lines.slice(i));
      break;
    }
    const artifact = toArtifact(open[2], lines.slice(i + 1, j).join('\n'));
    if (artifact) {
      if (md.join('\n').trim()) out.push({ md: md.join('\n') });
      md = [];
      out.push({ artifact });
    } else md.push(...lines.slice(i, j + 1));
    i = j;
  }
  if (md.join('\n').trim()) out.push({ md: md.join('\n') });
  return out;
}

// Only https and inline content load: blocks plain-http LAN hosts (the local LLM / ComfyUI servers) from preview code.
const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src https: data: blob: 'unsafe-inline' 'unsafe-eval'">`;
const VIEWPORT = '<meta name="viewport" content="width=device-width,initial-scale=1">';
// ponytail: React + Babel come from a CDN, so React previews need internet; vendor them like pdf.js if offline matters.
const CDN = 'https://cdn.jsdelivr.net/npm';

/** A script-safe JS string literal (no `</script>` can end the tag early). */
const jsString = (s: string) => JSON.stringify(s).replace(/</g, '\\u003c');

function htmlPage(code: string) {
  const head = CSP + (/name=["']viewport/i.test(code) ? '' : VIEWPORT);
  if (!/<(html|body|!doctype)\b/i.test(code)) return `<!doctype html><html><head><meta charset="utf-8">${head}</head><body>${code}</body></html>`;
  // after <head>, else <html>, else the doctype: never before the doctype (that would switch on quirks mode)
  const at = /<head\b[^>]*>/i.exec(code) ?? /<html\b[^>]*>/i.exec(code) ?? /<!doctype[^>]*>/i.exec(code);
  const i = at ? at.index + at[0].length : 0;
  return code.slice(0, i) + head + code.slice(i);
}

function reactPage(code: string) {
  return `<!doctype html><html><head><meta charset="utf-8">${CSP}${VIEWPORT}
<style>body{margin:0;font-family:-apple-system,system-ui,sans-serif}#__err{white-space:pre-wrap;color:#b91c1c;font:13px/1.5 ui-monospace,Menlo,monospace;padding:16px;margin:0}</style>
<script src="${CDN}/react@18.3.1/umd/react.production.min.js"></script>
<script src="${CDN}/react-dom@18.3.1/umd/react-dom.production.min.js"></script>
<script src="${CDN}/@babel/standalone@7.26.4/babel.min.js"></script>
</head><body><div id="root"></div><script>
(function () {
  function fail(m) { document.body.innerHTML = ''; var p = document.createElement('pre'); p.id = '__err'; p.textContent = m; document.body.appendChild(p); }
  window.onerror = function (m, s, l, c, e) { fail(String((e && e.stack) || m)); };
  if (!window.React || !window.ReactDOM || !window.Babel) return fail("Couldn't load React. React previews need an internet connection.");
  var mods = { react: React, 'react-dom': ReactDOM, 'react-dom/client': ReactDOM };
  function req(n) { if (mods[n]) return mods[n]; throw new Error('"' + n + '" isn\\'t available in previews (only React is).'); }
  try {
    var out = Babel.transform(${jsString(code)}, { filename: 'artifact.tsx', presets: [['typescript', { isTSX: true, allExtensions: true }], 'react'], plugins: ['transform-modules-commonjs'] }).code;
    var module = { exports: {} };
    // hooks are in scope even when the model forgot to import them; the inner function lets the code redeclare them
    new Function('require', 'module', 'exports', 'React', 'var {useState,useEffect,useRef,useMemo,useCallback,useReducer,useContext,createContext,Fragment}=React;(function(){' + out + '\\n})()')(req, module, module.exports, React);
    var C = module.exports.default;
    if (C) ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(C));
  } catch (e) { fail(String((e && e.stack) || e)); }
})();
</script></body></html>`;
}

export const artifactHtml = (a: Artifact) => (a.kind === 'react' ? reactPage(a.code) : htmlPage(a.code));
