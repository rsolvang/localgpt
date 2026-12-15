import { newId } from './ids';
import type { Message } from './db';

export type PrivateReference = { kind: 'private' | 'chat' | 'memory'; id: string };
export type PrivateEntry = {
  id: string;
  /** 'thought' is accepted only for reading records from early builds. */
  kind: 'thought' | 'chat';
  title: string;
  text: string;
  messages: (Pick<Message, 'role' | 'content'> & Partial<Omit<Message, 'role' | 'content'>>)[];
  model?: string;
  references: PrivateReference[];
  updatedAt: number;
};
export type PrivateVault = { entries: PrivateEntry[] };
/** Compatibility for encrypted notes from early builds: keep their content as a private chat. */
export function asPrivateChat(entry: PrivateEntry): PrivateEntry {
  const source = entry.kind === 'thought' && entry.text ? [{ role: 'user' as const, content: entry.text }, ...entry.messages] : entry.messages;
  const messages = source.map((m, i) => ({ ...m, id: m.id ?? `${entry.id}:legacy-${i}`, createdAt: m.createdAt ?? entry.updatedAt, status: m.status === 'streaming' ? 'stopped' as const : m.status ?? 'done' as const }));
  return { ...entry, kind: 'chat', text: '', references: entry.references.filter((r) => r.kind === 'private'), messages };
}
export const touchPrivateEntry = (entry: PrivateEntry): PrivateEntry => ({ ...entry, updatedAt: Date.now() });
export const makePrivateEntry = (kind: 'chat' = 'chat'): PrivateEntry => touchPrivateEntry({
  id: newId(), kind, title: 'New private chat', text: '', messages: [], references: [], updatedAt: 0,
});

/** Only ciphertext reaches the bulk store. Key replacement MUST be synchronous and durable. */
export type VaultStorage = {
  getKey(): string | null;
  setKey(value: string): void;
  generateKey(): Promise<string>;
  encrypt(text: string, secret: string): Promise<string>;
  decrypt(ciphertext: string, secret: string): Promise<string>;
  list(generation: string): Promise<{ id: string; ciphertext: string }[]>;
  put(generation: string, id: string, ciphertext: string): Promise<void>;
  removeGeneration(generation: string): Promise<void>;
  remove(generation: string, id: string): Promise<void>;
  legacy?: { read(): Promise<PrivateEntry[]>; clear(): Promise<void> };
};
type KeyRecord = { generation: string; secret: string; legacyPending?: boolean };
const CLEARED = 'cleared';

/** Each save encrypts one entry. Clearing replaces the sole key before returning, even
 * during encryption/database writes; late writes can only leave undecryptable ciphertext.
 */
export function createPrivateVault(storage: VaultStorage) {
  let revision = 0;
  let pending: Promise<unknown> = Promise.resolve();
  const assertCurrent = (lease: number) => {
    if (lease !== revision) throw new Error('Private storage was cleared.');
  };
  const serial = <T>(fn: (lease: number) => Promise<T>): Promise<T> => {
    const lease = revision;
    const next = pending.then(() => { assertCurrent(lease); return fn(lease); });
    pending = next.catch(() => undefined);
    return next;
  };
  const write = async (entry: PrivateEntry, key: KeyRecord, lease: number) => {
    const ciphertext = await storage.encrypt(JSON.stringify(entry), key.secret);
    assertCurrent(lease);
    await storage.put(key.generation, entry.id, ciphertext);
    assertCurrent(lease);
  };
  const initialize = async (lease: number, create: boolean, importLegacy = true): Promise<KeyRecord | null> => {
    const raw = storage.getKey();
    let key: KeyRecord | null = raw && raw !== CLEARED ? JSON.parse(raw) : null;
    // Migrate the unreleased chunked format without losing notes on an interrupted import.
    const legacy = importLegacy && (raw === null || key?.legacyPending) && storage.legacy ? await storage.legacy.read() : [];
    assertCurrent(lease);
    if (!key && (create || legacy.length)) {
      const secret = await storage.generateKey();
      assertCurrent(lease);
      key = { generation: newId(), secret, legacyPending: legacy.length > 0 || (!importLegacy && raw === null && !!storage.legacy) };
      storage.setKey(JSON.stringify(key));
    }
    if (importLegacy && key?.legacyPending) {
      for (const entry of legacy) await write(entry, key, lease);
      assertCurrent(lease);
      key = { ...key, legacyPending: false };
      storage.setKey(JSON.stringify(key));
      void storage.legacy?.clear().catch(() => {});
    }
    return key;
  };
  return {
    read: () => serial(async (lease): Promise<PrivateVault> => {
      const key = await initialize(lease, false);
      if (!key) return { entries: [] };
      const rows = await storage.list(key.generation);
      const entries: PrivateEntry[] = [];
      for (const row of rows) {
        assertCurrent(lease);
        const entry = JSON.parse(await storage.decrypt(row.ciphertext, key.secret)) as PrivateEntry;
        if (entry.id !== row.id) throw new Error('Private entry does not match its record.');
        entries.push(entry);
      }
      assertCurrent(lease);
      return { entries: entries.sort((a, b) => b.updatedAt - a.updatedAt) };
    }),
    saveEntry: (entry: PrivateEntry) => serial(async (lease) => {
      const key = await initialize(lease, true);
      await write(entry, key!, lease);
    }),
    // Fresh captures write only their own session's entry. Never enumerate/decrypt old records,
    // including legacy content; its migration is deferred until an authenticated read.
    appendEntry: (entry: PrivateEntry) => serial(async (lease) => {
      const key = await initialize(lease, true, false);
      await write(entry, key!, lease);
    }),
    removeEntry: (id: string) => serial(async (lease) => {
      const key = await initialize(lease, false);
      if (key) { await storage.remove(key.generation, id); assertCurrent(lease); }
    }),
    clear: () => {
      revision++;
      // Never queue this behind a save. The marker also permanently disables legacy import.
      const raw = storage.getKey();
      storage.setKey(CLEARED);
      pending = Promise.resolve();
      if (raw && raw !== CLEARED) {
        try {
          const key: KeyRecord = JSON.parse(raw);
          void storage.removeGeneration(key.generation).catch(() => {});
        } catch { /* A malformed key must not prevent a wipe. */ }
      }
      void storage.legacy?.clear().catch(() => {});
    },
  };
}
