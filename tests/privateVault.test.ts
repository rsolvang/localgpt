import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

import { asPrivateChat, createPrivateVault, type PrivateEntry } from '../src/lib/privateVault';

function fixture() {
  let key: string | null = null;
  const data = new Map<string, { id: string; ciphertext: string }>();
  const storage = {
    getKey: jest.fn(() => key),
    setKey: jest.fn((value: string) => { key = value; }),
    generateKey: jest.fn(async () => randomBytes(32).toString('hex')),
    encrypt: jest.fn(async (text: string, secret: string) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', Buffer.from(secret, 'hex'), iv);
      const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64');
    }),
    decrypt: jest.fn(async (ciphertext: string, secret: string) => {
      const bytes = Buffer.from(ciphertext, 'base64');
      const cipher = createDecipheriv('aes-256-gcm', Buffer.from(secret, 'hex'), bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(-16));
      return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString('utf8');
    }),
    list: jest.fn(async (generation: string) => [...data.entries()].filter(([k]) => k.startsWith(generation + ':')).map(([, v]) => v)),
    put: jest.fn(async (generation: string, id: string, ciphertext: string) => { data.set(`${generation}:${id}`, { id, ciphertext }); }),
    removeGeneration: jest.fn(async (generation: string) => { for (const k of data.keys()) if (k.startsWith(generation + ':')) data.delete(k); }),
    remove: jest.fn(async (generation: string, id: string) => { data.delete(`${generation}:${id}`); }),
    legacy: { read: jest.fn(async (): Promise<PrivateEntry[]> => []), clear: jest.fn(async () => {}) },
  };
  return { data, storage, vault: createPrivateVault(storage) };
}
const value = (text: string, id = 'secret'): PrivateEntry => ({ id, kind: 'thought', title: 'Private', text, messages: [], references: [{ kind: 'memory', id: 'public-memory' }], updatedAt: 1 });
test('legacy note content remains readable as a private chat while public links are removed', () => {
  const chat = asPrivateChat(value('Existing private note'));
  expect(chat.kind).toBe('chat');
  expect(chat.messages).toEqual([expect.objectContaining({ role: 'user', content: 'Existing private note' })]);
  expect(chat.references).toEqual([]);
  expect(asPrivateChat(chat)).toEqual(chat);
});
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

test('round trips large Unicode notes with ciphertext-only bulk storage and one small key', async () => {
  const { data, storage, vault } = fixture();
  const entry = value('秘密🔒'.repeat(3000));
  await vault.saveEntry(entry);
  expect(await vault.read()).toEqual({ entries: [entry] });
  expect(storage.getKey()!.length).toBeLessThan(512);
  expect(JSON.stringify([...data.values()])).not.toContain('Private');
  expect(storage.put).toHaveBeenCalledTimes(1);
});

test('write-only capture never enumerates or decrypts history and defers legacy import until read', async () => {
  const { vault, storage } = fixture();
  storage.legacy.read.mockResolvedValue([value('old legacy note', 'old')]);
  await vault.appendEntry(value('new private log', 'fresh'));
  expect(storage.legacy.read).not.toHaveBeenCalled();
  expect(storage.list).not.toHaveBeenCalled();
  expect(storage.decrypt).not.toHaveBeenCalled();
  expect(await vault.read()).toEqual({ entries: expect.arrayContaining([value('old legacy note', 'old'), value('new private log', 'fresh')]) });
});

test('editing one entry never rewrites other entries; a failed write retains the last value', async () => {
  const { vault, storage } = fixture();
  await vault.saveEntry(value('one', 'a'));
  await vault.saveEntry(value('two', 'b'));
  storage.put.mockClear();
  await vault.saveEntry(value('changed', 'a'));
  expect(storage.put).toHaveBeenCalledTimes(1);
  storage.put.mockRejectedValueOnce(new Error('disk full'));
  await expect(vault.saveEntry(value('lost', 'a'))).rejects.toThrow('disk full');
  expect((await vault.read()).entries).toEqual(expect.arrayContaining([value('changed', 'a'), value('two', 'b')]));
});

test('deleting one private chat retains other encrypted chats and its deletion survives reopening', async () => {
  const { vault, storage } = fixture();
  await vault.saveEntry(value('delete this', 'a')); await vault.saveEntry(value('keep this', 'b'));
  await vault.removeEntry('a');
  expect((await createPrivateVault(storage).read()).entries).toEqual([value('keep this', 'b')]);
  expect(storage.remove).toHaveBeenCalledWith(expect.any(String), 'a');
});

test('wipe invalidates persisted data immediately while encryption is paused, even across restart', async () => {
  const { vault, storage } = fixture();
  await vault.saveEntry(value('original'));
  const encrypt = storage.encrypt.getMockImplementation()!;
  const started = deferred();
  const pause = deferred();
  storage.encrypt.mockImplementationOnce(async (text, key) => { started.resolve(); await pause.promise; return encrypt(text, key); });
  const saving = vault.saveEntry(value('replacement'));
  const rejected = expect(saving).rejects.toThrow('cleared');
  await started.promise;
  storage.removeGeneration.mockRejectedValueOnce(new Error('cleanup failed'));
  vault.clear();
  expect(storage.getKey()).toBe('cleared');
  expect((await createPrivateVault(storage).read()).entries).toEqual([]);
  // The new section remains usable even if an old encryption call never finishes.
  await vault.saveEntry(value('fresh', 'new'));
  pause.resolve();
  await rejected;
  expect((await vault.read()).entries).toEqual([value('fresh', 'new')]);
});

test('late database writes cannot resurrect cleared data or erase new entries', async () => {
  const { vault, storage } = fixture();
  await vault.saveEntry(value('original'));
  const put = storage.put.getMockImplementation()!;
  const started = deferred();
  const pause = deferred();
  storage.put.mockImplementationOnce(async (...args) => { started.resolve(); await pause.promise; await put(...args); });
  const saving = vault.saveEntry(value('replacement'));
  const rejected = expect(saving).rejects.toThrow('cleared');
  await started.promise;
  vault.clear();
  await vault.saveEntry(value('fresh', 'new'));
  pause.resolve();
  await rejected;
  expect((await createPrivateVault(storage).read()).entries).toEqual([value('fresh', 'new')]);
});

test('clearing during initial key generation prevents the old key from being installed', async () => {
  const { vault, storage } = fixture();
  const started = deferred();
  const pause = deferred();
  storage.generateKey.mockImplementationOnce(async () => { started.resolve(); await pause.promise; return randomBytes(32).toString('hex'); });
  const saving = vault.saveEntry(value('secret'));
  const rejected = expect(saving).rejects.toThrow('cleared');
  await started.promise;
  vault.clear();
  pause.resolve();
  await rejected;
  expect(storage.getKey()).toBe('cleared');
  expect(storage.put).not.toHaveBeenCalled();
});

test('a failed key replacement reports failure instead of claiming a successful wipe', async () => {
  const { vault, storage } = fixture();
  await vault.saveEntry(value('original'));
  storage.setKey.mockImplementationOnce(() => { throw new Error('keychain unavailable'); });
  expect(() => vault.clear()).toThrow('keychain unavailable');
  vault.clear();
  expect((await vault.read()).entries).toEqual([]);
});

test('legacy import retries after partial failure and clears the old format only after success', async () => {
  const { vault, storage } = fixture();
  storage.legacy.read.mockResolvedValue([value('one', 'a'), value('two', 'b')]);
  storage.put.mockRejectedValueOnce(new Error('disk full'));
  await expect(vault.read()).rejects.toThrow('disk full');
  expect(storage.legacy.clear).not.toHaveBeenCalled();
  expect((await createPrivateVault(storage).read()).entries).toHaveLength(2);
  expect(storage.legacy.clear).toHaveBeenCalledTimes(1);
});

test('clearing before legacy import never restores old chunks, even if cleanup fails', async () => {
  const { vault, storage } = fixture();
  storage.legacy.read.mockResolvedValue([value('old secret')]);
  storage.legacy.clear.mockRejectedValue(new Error('cleanup interrupted'));
  vault.clear();
  expect((await createPrivateVault(storage).read()).entries).toEqual([]);
  expect(storage.legacy.read).not.toHaveBeenCalled();
});
