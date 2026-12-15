import type { Embeddings } from './chatEmbeddings';
import { cosine } from './chatEmbeddings';
import { chunkText, rankRecall, recallKeywords, type RecallHit } from './chatRecall';
import type { ResolvedReference } from './privateContext';
import type { PrivateEntry } from './privateVault';

/** Session-only vectors: never write private text or embeddings into the public index. */
export class PrivateRecall {
  private cache = new Map<string, { text: string; vector: number[]; key: string }>();
  clear() { this.cache.clear(); }

  async retrieve(entries: PrivateEntry[], exclude: string, query: string, embeddings: Embeddings, signal: AbortSignal, valid: () => boolean): Promise<ResolvedReference[]> {
    if (!valid()) return [];
    const keywords = recallKeywords(query);
    if (!keywords.length) return [];
    const rows: RecallHit[] = [];
    for (const entry of entries) {
      if (entry.id === exclude || entry.kind !== 'chat') continue;
      const parts = entry.messages.filter((m) => !m.status || m.status === 'done');
      parts.forEach((part, m) => chunkText([part.content, ...(part.attachments ?? []).filter((a) => a.text).map((a) => `${a.name}: ${a.text}`)].filter(Boolean).join('\n')).forEach((snippet, i) => rows.push({
        id: `${entry.id}:${m}:${i}`, sourceKey: `${entry.id}:${m}`, chatId: entry.id, chatTitle: entry.title,
        snippet, position: i, createdAt: part.createdAt ?? entry.updatedAt, role: part.role, score: 0,
      })));
    }
    const ids = new Set(rows.map((r) => r.id));
    for (const id of this.cache.keys()) if (!ids.has(id)) this.cache.delete(id);
    const lexical = rows.map((r) => ({ ...r, score: keywords.filter((k) => r.snippet.toLowerCase().includes(k)).length }))
      .filter((r) => r.score > 0).sort((a, b) => b.score - a.score).slice(0, 24);
    let semantic: RecallHit[] = [];
    let queryVector: number[] | undefined;
    const ctl = new AbortController();
    const abort = () => ctl.abort();
    signal.addEventListener('abort', abort);
    if (signal.aborted) ctl.abort();
    const timer = setTimeout(abort, 1000);
    try {
      const [q] = await embeddings.encode([query], 'query', ctl.signal);
      queryVector = q;
      for (let i = 0; i < rows.length && valid() && !ctl.signal.aborted; i += 4) {
        const missing = rows.slice(i, i + 4).filter((r) => {
          const cached = this.cache.get(r.id);
          return cached?.text !== r.snippet || cached.key !== embeddings.key;
        });
        if (missing.length) {
          const vectors = await embeddings.encode(missing.map((r) => r.snippet), 'document', ctl.signal);
          if (!valid() || ctl.signal.aborted) break;
          missing.forEach((r, n) => this.cache.set(r.id, { text: r.snippet, vector: vectors[n], key: embeddings.key }));
        }
      }
    } catch { /* Keyword selection remains available offline or at the deadline. */ }
    finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
    if (queryVector && valid() && !signal.aborted) {
      semantic = rows.flatMap((r) => {
        const cached = this.cache.get(r.id);
        if (!cached || cached.text !== r.snippet || cached.key !== embeddings.key) return [];
        const score = cosine(queryVector!, cached.vector);
        return score >= 0.42 ? [{ ...r, score, vector: cached.vector }] : [];
      }).sort((a, b) => b.score - a.score).slice(0, 24);
      const best = semantic[0]?.score ?? 0;
      semantic = semantic.filter((r) => r.score >= best - 0.07);
    }
    if (!valid() || signal.aborted) return [];
    return rankRecall(lexical, semantic, 4).map((r) => ({ kind: 'private', id: r.chatId, title: r.chatTitle, text: `${r.role} said (${new Date(r.createdAt).toISOString()}): ${r.snippet}` }));
  }
}
