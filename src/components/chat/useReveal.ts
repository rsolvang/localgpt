import { useEffect, useRef, useState } from 'react';

import { nextReveal } from '@/lib/reveal';

/** Frame-paced reveal of streamed text. Returns how many chars to show. Static text shows in full immediately. */
export function useReveal(text: string, streaming: boolean) {
  const [shown, setShown] = useState(streaming ? 0 : text.length);
  const r = useRef({ shown, text, streaming });
  useEffect(() => {
    r.current.text = text;
    r.current.streaming = streaming;
  });

  const behind = shown < text.length;
  useEffect(() => {
    if (!streaming && !behind) return;
    let raf = 0;
    let last = performance.now();
    let lastSet = 0;
    const tick = (now: number) => {
      const s = r.current;
      const next = nextReveal(s.shown, s.text.length, now - last, s.streaming);
      last = now;
      if (next !== s.shown) {
        s.shown = next;
        // ~30 fps React updates are plenty; the native text view animates the tail itself
        if (now - lastSet > 32 || next === s.text.length) {
          lastSet = now;
          setShown(next);
        }
      }
      if (s.streaming || s.shown < s.text.length) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [streaming, behind]);

  return Math.min(shown, text.length);
}
