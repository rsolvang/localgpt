const GROUPS: Record<string, string> = {
  af: 'American · female',
  am: 'American · male',
  bf: 'British · female',
  bm: 'British · male',
  ef: 'Spanish',
  em: 'Spanish',
  ff: 'French',
  hf: 'Hindi',
  hm: 'Hindi',
  if: 'Italian',
  im: 'Italian',
  jf: 'Japanese',
  jm: 'Japanese',
  pf: 'Portuguese',
  pm: 'Portuguese',
  zf: 'Chinese',
  zm: 'Chinese',
};

/** "af_heart" → "Heart" */
export const voiceName = (v: string) => {
  const n = v.includes('_') ? v.slice(v.indexOf('_') + 1) : v;
  return n.charAt(0).toUpperCase() + n.slice(1);
};

export function groupVoices(voices: string[]) {
  const out = new Map<string, string[]>();
  for (const v of voices) {
    const g = GROUPS[v.slice(0, 2)] ?? 'Other';
    out.set(g, [...(out.get(g) ?? []), v]);
  }
  return [...out.entries()];
}
