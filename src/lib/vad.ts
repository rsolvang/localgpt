export interface VadOpts {
  /** absolute floor for what counts as speech */
  thresholdDb: number;
  /** speech must also be this far above the room's noise floor */
  marginDb: number;
  /** once speaking, trailing words only need this margin (hysteresis: soft word endings aren't "silence") */
  holdMarginDb: number;
  /** window for the noise floor (minimum level seen) */
  floorWindowMs: number;
  silenceMs: number;
  maxMs: number;
  minSpeechMs: number;
}
export const VAD_DEFAULTS: VadOpts = { thresholdDb: -45, marginDb: 12, holdMarginDb: 6, floorWindowMs: 3000, silenceMs: 1900, maxMs: 60000, minSpeechMs: 250 };

/**
 * Metering-based end-of-speech detector: speech is confirmed after minSpeechMs and ends after silenceMs of quiet.
 * "Loud" is relative to the room: the noise floor is the quietest level of the last few seconds (speech has
 * micro-pauses, so the minimum tracks the ambient level), which keeps it working next to a fan or in a car.
 */
export function createVad(opts: Partial<VadOpts> = {}) {
  const o = { ...VAD_DEFAULTS, ...opts };
  const recent: { db: number; t: number }[] = [];
  let firstLoud: number | null = null;
  let speaking = false;
  let lastLoud = 0;
  let start: number | null = null;
  return {
    heardSpeech: () => speaking,
    feed(db: number, t: number): 'idle' | 'speaking' | 'end' | 'timeout' {
      start ??= t;
      recent.push({ db, t });
      while (recent.length && t - recent[0].t > o.floorWindowMs) recent.shift();
      const floor = Math.min(...recent.map((r) => r.db));
      const loud = db > Math.max(o.thresholdDb, floor + (speaking ? o.holdMarginDb : o.marginDb));
      if (loud) {
        lastLoud = t;
        firstLoud ??= t;
        if (!speaking && t - firstLoud >= o.minSpeechMs) speaking = true;
      } else if (!speaking) firstLoud = null;
      if (speaking && t - start >= o.maxMs) return 'timeout';
      if (speaking && !loud && t - lastLoud >= o.silenceMs) return 'end';
      return speaking ? 'speaking' : 'idle';
    },
  };
}

/** dBFS (-60..0) → 0..1 with an easing curve so quiet speech still moves visuals. */
export const dbToLevel = (db: number) => {
  const x = Math.min(1, Math.max(0, (db + 60) / 60));
  return Math.round(Math.pow(x, 1.6) * 1000) / 1000;
};
