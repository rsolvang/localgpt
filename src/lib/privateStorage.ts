import { AESEncryptionKey, AESSealedData, aesDecryptAsync, aesEncryptAsync } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { openDatabaseAsync } from 'expo-sqlite';

import { createPrivateVault, type PrivateEntry } from './privateVault';
import { clearPrivateFiles } from './privateFiles';

const options = { keychainService: 'localgpt.private.v1', keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const KEY = 'private.v2.key';
const HEADER = 'private.v1.header';
const DURESS = 'private.v1.duress';
let database: ReturnType<typeof openDatabaseAsync> | undefined;

// A separate database contains encrypted blobs only. It is never passed to public search,
// sharing, backups, or memory extraction. SQLite makes each entry replacement atomic.
const db = () => database ??= openDatabaseAsync('private-v2.db').then(async (value) => {
  await value.execAsync('CREATE TABLE IF NOT EXISTS entries(generation TEXT NOT NULL, id TEXT NOT NULL, ciphertext TEXT NOT NULL, PRIMARY KEY(generation, id))');
  return value;
}).catch((error) => { database = undefined; throw error; });

const legacy = {
  async read(): Promise<PrivateEntry[]> {
    const raw = await SecureStore.getItemAsync(HEADER, options);
    if (!raw) return [];
    const h = JSON.parse(raw);
    if (h.cleared || !h.counts[h.active]) return [];
    let text = '';
    for (let i = 0; i < h.counts[h.active]; i++) {
      const chunk = await SecureStore.getItemAsync(`private.v1.${h.active}.${i}`, options);
      if (chunk === null) throw new Error('Private storage is incomplete.');
      text += chunk;
    }
    return JSON.parse(text).entries;
  },
  async clear() {
    const raw = await SecureStore.getItemAsync(HEADER, options);
    if (!raw) return;
    const h = JSON.parse(raw);
    await SecureStore.setItemAsync(HEADER, JSON.stringify({ ...h, cleared: true }), options);
    for (let slot = 0; slot < 2; slot++) {
      for (let i = 0; i < h.counts[slot]; i++) await SecureStore.deleteItemAsync(`private.v1.${slot}.${i}`, options);
    }
    await SecureStore.deleteItemAsync(HEADER, options);
  },
};

const vault = createPrivateVault({
  getKey: () => SecureStore.getItem(KEY, options),
  setKey: (value) => SecureStore.setItem(KEY, value, options),
  generateKey: async () => (await AESEncryptionKey.generate()).encoded('hex'),
  encrypt: async (text, secret) => {
    const key = await AESEncryptionKey.import(secret, 'hex');
    return (await aesEncryptAsync(new TextEncoder().encode(text), key)).combined('base64');
  },
  decrypt: async (ciphertext, secret) => {
    const key = await AESEncryptionKey.import(secret, 'hex');
    const combined = Uint8Array.from(atob(ciphertext), (ch) => ch.charCodeAt(0));
    const bytes = await aesDecryptAsync(AESSealedData.fromCombined(combined), key);
    return new TextDecoder().decode(bytes);
  },
  list: async (generation) => (await db()).getAllAsync<{ id: string; ciphertext: string }>('SELECT id, ciphertext FROM entries WHERE generation = ?', generation),
  put: async (generation, id, ciphertext) => {
    await (await db()).runAsync('INSERT INTO entries(generation,id,ciphertext) VALUES(?,?,?) ON CONFLICT(generation,id) DO UPDATE SET ciphertext=excluded.ciphertext', generation, id, ciphertext);
  },
  removeGeneration: async (generation) => { await (await db()).runAsync('DELETE FROM entries WHERE generation = ?', generation); },
  remove: async (generation, id) => { await (await db()).runAsync('DELETE FROM entries WHERE generation = ? AND id = ?', generation, id); },
  legacy,
});
export const privateStorage = { ...vault, clear: () => { vault.clear(); clearPrivateFiles(); }, removeEntry: async (id: string) => { await vault.removeEntry(id); clearPrivateFiles(id); } };

// Non-content preference is readable while locked; wiping retains the configured gesture.
export const duressEnabled = async () => (await SecureStore.getItemAsync(DURESS, options)) === 'true';
export const setDuressEnabled = (on: boolean) => SecureStore.setItemAsync(DURESS, String(on), options);
