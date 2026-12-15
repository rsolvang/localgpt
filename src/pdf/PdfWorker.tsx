import { File } from 'expo-file-system';
import { useEffect, useMemo, useReducer, useRef } from 'react';
import { View } from 'react-native';
import WebView from 'react-native-webview';

import { bytesToB64 } from '@/lib/extract';

export interface PdfImage {
  page: number;
  /** JPEG, base64 without the data: prefix */
  b64: string;
  width: number;
  height: number;
}
export interface PdfDoc {
  numPages: number;
  /** Page texts from page 1, stopping once maxChars is passed or the first `emptyStop` pages have no text (scanned). */
  text(maxChars: number, onPage?: (n: number) => void): Promise<string[]>;
  /** Renders the given pages (long edge 1568px), one callback per page as it finishes. */
  render(pages: number[], onImage: (img: PdfImage) => void): Promise<void>;
}
export interface PdfApi {
  /** Loads the file into pdf.js, runs `fn`, then frees it. Documents are handled one at a time. */
  withDoc<T>(uri: string, fn: (doc: PdfDoc) => Promise<T>, onLoad?: (fraction: number) => void): Promise<T>;
}

// postMessage runs evaluateJavascript on the Android UI thread: one multi-MB message freezes the whole app
const CHUNK = 1 << 19;
const IDLE_MS = 30000;
const EMPTY_STOP = 8;

type Msg = { id: number; ok?: boolean; result?: unknown; error?: string; event?: unknown };
const pending = new Map<number, { settle: (m: Msg) => void; fail: (e: Error) => void }>();
let queue: string[] = [];
let nextId = 1;
let send: ((s: string) => void) | null = null;
let wake: (() => void) | null = null;

const readable = (e = '') => (/password/i.test(e) ? 'This PDF is password-protected' : /Invalid PDF|corrupt/i.test(e) ? 'This PDF is damaged' : "Can't read this PDF");

function call<T>(op: string, args: object, slow: string, onEvent?: (e: any) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = nextId++;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (err: Error | null, v?: unknown) => {
      clearTimeout(timer);
      pending.delete(id);
      if (err) reject(err);
      else resolve(v as T);
    };
    // idle timeout: any progress from the page restarts it, so big files don't trip it but a wedged page does
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(new Error(slow)), IDLE_MS);
    };
    pending.set(id, {
      settle: (m) => {
        if ('event' in m) {
          arm();
          onEvent?.(m.event);
        } else if (m.ok) finish(null, m.result);
        else {
          if (__DEV__) console.warn('[pdf]', op, m.error);
          finish(new Error(readable(m.error)));
        }
      },
      fail: (e) => finish(e),
    });
    arm();
    const s = JSON.stringify({ id, op, ...args });
    if (send) send(s);
    else {
      queue.push(s);
      wake?.();
    }
  });
}

let nextKey = 1;
async function withDoc<T>(uri: string, fn: (doc: PdfDoc) => Promise<T>, onLoad?: (f: number) => void): Promise<T> {
  const key = String(nextKey++);
  try {
    const f = new File(uri);
    const size = f.size ?? 0;
    await call('open', { key, size }, "The PDF reader didn't start");
    const h = f.open();
    try {
      for (let at = 0; at < size; at += CHUNK) {
        await call('chunk', { key, at, b64: bytesToB64(h.readBytes(Math.min(CHUNK, size - at))) }, 'PDF took too long to load');
        onLoad?.(Math.min(1, (at + CHUNK) / size));
      }
    } finally {
      h.close();
    }
    const { numPages } = await call<{ numPages: number }>('load', { key }, 'PDF took too long to open');
    return await fn({
      numPages,
      text: (maxChars, onPage) => call('text', { key, maxChars, emptyStop: EMPTY_STOP }, 'PDF took too long to read', onPage),
      render: (pages, onImage) => call('render', { key, pages, edge: 1568 }, 'Scanned PDF took too long to render', onImage),
    });
  } finally {
    call('close', { key }, '').catch(() => {});
  }
}

let lock: Promise<unknown> = Promise.resolve();
export const pdfApi: PdfApi = {
  withDoc(uri, fn, onLoad) {
    const run = lock.then(() => withDoc(uri, fn, onLoad));
    lock = run.catch(() => {});
    return run;
  },
};

const HTML = `<!doctype html><html><body><script>
let lib;
const bufs = {}, docs = {};
function load() {
  lib = lib || (async () => {
    const l = await import(URL.createObjectURL(new Blob([window.__PDFJS], { type: 'text/javascript' })));
    l.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([window.__PDFJS_WORKER], { type: 'text/javascript' }));
    return l;
  })().catch((e) => { lib = null; throw e; });
  return lib;
}
const reply = (m) => window.ReactNativeWebView.postMessage(JSON.stringify(m));
let last = 0;
const due = () => { const n = Date.now(); if (n - last < 120) return false; last = n; return true; };
const ops = {
  open({ key, size }) { bufs[key] = new Uint8Array(size); load().catch(() => {}); },
  chunk({ key, at, b64 }) { const s = atob(b64), a = bufs[key]; for (let i = 0; i < s.length; i++) a[at + i] = s.charCodeAt(i); },
  async load({ key }) {
    const pdfjs = await load();
    const data = bufs[key];
    delete bufs[key];
    const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
    docs[key] = doc;
    return { numPages: doc.numPages };
  },
  async text({ id, key, maxChars, emptyStop }) {
    const doc = docs[key], pages = [];
    let chars = 0, full = 0;
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      page.cleanup();
      const t = tc.items.map((it) => (it.str || '') + (it.hasEOL ? '\\n' : ' ')).join('').replace(/[ \\t]+\\n/g, '\\n').trim();
      pages.push(t);
      chars += t.length + 2;
      if (t.replace(/\\s/g, '').length >= 20) full++;
      if (chars > maxChars + 2 || (i >= emptyStop && !full)) break;
      if (due()) reply({ id, event: i });
    }
    return pages;
  },
  async render({ id, key, pages, edge }) {
    const doc = docs[key];
    for (const n of pages) {
      const page = await doc.getPage(n);
      const v0 = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(2, edge / Math.max(v0.width, v0.height)) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      const url = canvas.toDataURL('image/jpeg', 0.8);
      reply({ id, event: { page: n, b64: url.slice(url.indexOf(',') + 1), width: canvas.width, height: canvas.height } });
      page.cleanup();
      canvas.width = canvas.height = 0;
    }
  },
  close({ key }) { delete bufs[key]; docs[key]?.destroy(); delete docs[key]; },
};
document.addEventListener('message', async (e) => {
  const m = JSON.parse(e.data);
  try { reply({ id: m.id, ok: true, result: (await ops[m.op](m)) ?? null }); }
  catch (err) { reply({ id: m.id, ok: false, error: String((err && err.message) || err) }); }
});
reply({ ready: true });
</script></body></html>`;

/** Mount once near the root. Renders nothing until the first PDF request, then a hidden pdf.js WebView. */
export function PdfWorkerHost() {
  const [active, activate] = useReducer(() => true, false);
  const [gen, restart] = useReducer((n: number) => n + 1, 0);
  const ref = useRef<WebView>(null);
  const inject = useMemo(() => {
    if (!active) return null;
    // loaded lazily: ~1.8 MB of pdf.js only once a PDF is actually attached
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { PDFJS_SRC, PDFJS_WORKER_SRC } = require('./vendor/pdfjs') as typeof import('./vendor/pdfjs');
    return `window.__PDFJS=${JSON.stringify(PDFJS_SRC)};window.__PDFJS_WORKER=${JSON.stringify(PDFJS_WORKER_SRC)};true;`;
  }, [active]);

  useEffect(() => {
    wake = activate;
    if (queue.length) activate();
    return () => {
      wake = null;
      send = null;
    };
  }, []);

  if (!active || !inject) return null;
  return (
    <View style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }} pointerEvents="none">
      <WebView
        key={gen}
        ref={ref}
        originWhitelist={['*']}
        source={{ html: HTML, baseUrl: 'https://localhost/' }}
        injectedJavaScriptBeforeContentLoaded={inject}
        javaScriptEnabled
        onRenderProcessGone={() => {
          // usually out of memory on a huge PDF: fail what's in flight and start a fresh page
          send = null;
          const err = new Error('PDF reader ran out of memory');
          [...pending.values()].forEach((p) => p.fail(err));
          restart();
        }}
        onMessage={(e) => {
          const m = JSON.parse(e.nativeEvent.data);
          if (m.ready) {
            send = (s) => ref.current?.postMessage(s);
            const q = queue;
            queue = [];
            q.forEach((s) => send!(s));
            return;
          }
          pending.get(m.id)?.settle(m);
        }}
      />
    </View>
  );
}
