const ABBR = /\b(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|e\.g|i\.e|approx|no|fig|inc|ltd|co)\.$/i;
const MIN = 20; // sentences shorter than this merge with the next for natural TTS pacing

function cut(buf: string, final: boolean): { out: string[]; rest: string } {
  const out: string[] = [];
  let start = 0;
  let acc = '';
  const re = /([.!?…]+["')\]]*)(\s+)|\n+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(buf))) {
    const end = m.index + (m[1]?.length ?? 0);
    const piece = buf.slice(start, end).trim();
    start = m.index + m[0].length;
    if (!piece) continue;
    acc += (acc ? ' ' : '') + piece;
    if (m[1] && ABBR.test(piece)) continue;
    if (acc.length >= MIN || m[0].includes('\n')) {
      out.push(acc);
      acc = '';
    }
  }
  const tail = buf.slice(start);
  let rest = acc ? acc + (tail ? ' ' + tail : ' ') : tail;
  if (final) {
    if (rest.trim()) out.push(rest.trim());
    rest = '';
  }
  return { out, rest };
}

export const splitSentences = (t: string) => cut(t, true).out;

/** Feed streamed text; get back complete sentences as soon as they end. */
export function createSentenceStream() {
  let buf = '';
  return {
    push(t: string) {
      buf += t;
      const r = cut(buf, false);
      buf = r.rest;
      return r.out;
    },
    flush() {
      const r = cut(buf, true);
      buf = '';
      return r.out;
    },
  };
}
