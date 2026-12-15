/**
 * Smooth text reveal pacing: drains the backlog over ~250ms while streaming (min 45 chars/s) so text
 * flows evenly instead of jumping per network chunk; once the stream ends it catches up within ~300ms.
 */
export function nextReveal(shown: number, target: number, dtMs: number, streaming: boolean) {
  const backlog = target - shown;
  if (backlog <= 0) return target;
  const horizon = streaming ? 250 : 80;
  const minRate = streaming ? 45 : 3000; // chars per second
  const step = Math.max(1, Math.ceil(Math.max(backlog * (dtMs / horizon), (minRate * dtMs) / 1000)));
  return Math.min(target, shown + step);
}
