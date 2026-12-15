// Dev-only: mirrors console warnings/errors to a local log sink (adb reverse tcp:8099) so they can be read off-device.
if (__DEV__) {
  for (const level of ['warn', 'error', 'log'] as const) {
    const orig = console[level];
    console[level] = (...args: unknown[]) => {
      orig(...args);
      const msg = args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack}` : typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
      fetch('http://localhost:8099/', { method: 'POST', body: `[${level}] ${msg}` }).catch(() => {});
    };
  }
}
export {};
