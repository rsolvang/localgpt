const OPEN = '<think>';
const CLOSE = '</think>';

type Out = { content: string; reasoning: string };

/**
 * Splits a streamed reply into reasoning and content when the model emits inline `<think>…</think>`.
 * Only a `<think>` at the very start (after whitespace) counts; tags may be split across chunks.
 */
export function createThinkSplitter() {
  let mode: 'start' | 'think' | 'content' = 'start';
  let pending = '';

  const step = (): Out => {
    const out = { content: '', reasoning: '' };
    for (;;) {
      if (mode === 'start') {
        const t = pending.trimStart();
        if (!t) return out;
        if (t.startsWith(OPEN)) {
          pending = t.slice(OPEN.length);
          mode = 'think';
          continue;
        }
        if (OPEN.startsWith(t)) return out; // may still become <think>
        mode = 'content';
        continue;
      }
      if (mode === 'think') {
        const i = pending.indexOf(CLOSE);
        if (i >= 0) {
          out.reasoning += pending.slice(0, i);
          pending = pending.slice(i + CLOSE.length).replace(/^\s+/, '');
          mode = 'content';
          continue;
        }
        // hold back a possible partial "</think" suffix
        let keep = 0;
        for (let k = Math.min(CLOSE.length - 1, pending.length); k > 0; k--) {
          if (CLOSE.startsWith(pending.slice(-k))) {
            keep = k;
            break;
          }
        }
        out.reasoning += pending.slice(0, pending.length - keep);
        pending = pending.slice(pending.length - keep);
        return out;
      }
      out.content += pending;
      pending = '';
      return out;
    }
  };

  return {
    push(text: string): Out {
      pending += text;
      return step();
    },
    end(): Out {
      const o = step();
      if (mode === 'think') o.reasoning += pending;
      else o.content += pending;
      pending = '';
      return o;
    },
  };
}
