import { authStreamFetch } from './auth';

export interface Embeddings {
  key: string;
  encode(texts: string[], kind: 'query' | 'document', signal?: AbortSignal): Promise<number[][]>;
}
const unavailableUntil = new Map<string, number>();

export function normalizeVector(value: unknown): number[] {
  if (!Array.isArray(value) || !value.length || value.length > 4096 || value.some((n) => typeof n !== 'number' || !Number.isFinite(n))) throw new Error('Invalid embedding');
  const norm = Math.hypot(...value);
  if (!norm) throw new Error('Empty embedding');
  return value.map((n) => n / norm);
}

export function cosine(a: number[], b: number[]) {
  return a.length === b.length ? a.reduce((s, v, i) => s + v * b[i], 0) : -1;
}

/** EmbeddingGemma service (server/embeddings), through the gateway or set in Settings. Empty: keyword recall only. */
export function chatEmbeddings(embeddingUrl: string, fetchImpl = authStreamFetch): Embeddings {
  const base = embeddingUrl.trim().replace(/\/+$/, '');
  // Versioned service identity: changing model/prefix/dimensions requires a new key and reindex.
  const model = 'embeddinggemma-300M';
  return {
    key: `${base}|${model}|b5ce9d77|256|retrieval-v1`,
    async encode(texts, kind, signal) {
      if (!texts.length) return [];
      if (!base) throw new Error('Embedding service is off');
      if (Date.now() < (unavailableUntil.get(base) ?? 0)) throw new Error('Embedding service is offline');
      const ctl = new AbortController();
      const abort = () => ctl.abort();
      signal?.addEventListener('abort', abort);
      if (signal?.aborted) ctl.abort();
      const timer = setTimeout(abort, kind === 'query' ? 900 : 15000);
      try {
        const res = await fetchImpl(`${base}/v1/embeddings`, {
          method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, input: texts.map((t) => kind === 'query' ? `task: search result | query: ${t}` : `title: none | text: ${t}`) }),
        });
        if (!res.ok) throw new Error(`Embedding service: ${res.status}`);
        const json = await res.json();
        if (!Array.isArray(json.data) || json.data.length !== texts.length) throw new Error('Missing embeddings');
        const data = [...json.data].sort((a, b) => a.index - b.index);
        if (data.some((row, i) => row.index !== i)) throw new Error('Invalid embedding order');
        const vectors = data.map((row) => normalizeVector(row.embedding));
        if (vectors.some((v) => v.length !== 768)) throw new Error('Embedding model changed');
        return vectors.map((v) => normalizeVector(v.slice(0, 256)));
      } catch (e) {
        if (!signal?.aborted) unavailableUntil.set(base, Date.now() + 30000);
        throw e;
      } finally {
        clearTimeout(timer); signal?.removeEventListener('abort', abort);
      }
    },
  };
}
