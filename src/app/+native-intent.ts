/** Android share intents arrive as `<scheme>://expo-sharing`: cold start opens a new chat, otherwise stay on the current one. */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  if (/^[\w.+-]+:\/\/expo-sharing\b/.test(path)) return initial ? '/' : null;
  return path;
}
