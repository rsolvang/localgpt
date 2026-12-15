import { fetch as expoFetch } from 'expo/fetch';

/**
 * Authenticated transport. The gateway device token (or a direct server's API key) is attached only to requests
 * for the connected server itself: same scheme, host and port, under its base path. Every other URL (search
 * providers, the share server, pages the model fetches) gets no credential.
 */
let scope: { base: string; secret: string } | null = null;

export function setAuth(baseUrl: string, secret: string) {
  scope = baseUrl && secret ? { base: baseUrl.trim().replace(/\/+$/, ''), secret } : null;
}

const parts = (url: string) => {
  if (/[\\\s]/.test(url) || /^https?:\/\/[^/?#]*@/i.test(url)) return null;
  const m = /^(https?):\/\/([^/?#@]+)(\/[^?#]*)?/i.exec(url.trim());
  return m ? { origin: `${m[1]}://${m[2]}`.toLowerCase(), path: m[3] ?? '/' } : null;
};

export function inScope(url: string, base: string) {
  const u = parts(url);
  const b = parts(base);
  if (!u || !b || u.origin !== b.origin) return false;
  const prefix = b.path.replace(/\/+$/, '');
  return !prefix || u.path === prefix || u.path.startsWith(`${prefix}/`);
}

export function authHeaders(url: string): Record<string, string> {
  return scope && inScope(url, scope.base) ? { Authorization: `Bearer ${scope.secret}` } : {};
}

function withAuth(url: string, init?: RequestInit): RequestInit | undefined {
  const h = authHeaders(url);
  if (!h.Authorization) return init;
  return { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), ...h } };
}

export const authFetch = ((input: string, init?: RequestInit) => fetch(input, withAuth(String(input), init))) as typeof fetch;
/** expo/fetch streams response bodies on Android; same credential scoping. */
export const authStreamFetch = ((input: string, init?: RequestInit) =>
  (expoFetch as unknown as typeof fetch)(input, withAuth(String(input), init))) as typeof fetch;
