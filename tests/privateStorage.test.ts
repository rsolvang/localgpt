import { createCipheriv, randomBytes } from 'node:crypto';
import { memoryDb } from './fakes/sqlite';

const mockDb = memoryDb();
const mockKeys = new Map<string, string>();
jest.mock('expo-sqlite', () => ({ openDatabaseAsync: async () => mockDb }));
jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItem: (key: string) => mockKeys.get(key) ?? null,
  setItem: (key: string, value: string) => mockKeys.set(key, value),
  getItemAsync: async (key: string) => mockKeys.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => mockKeys.set(key, value),
  deleteItemAsync: async (key: string) => mockKeys.delete(key),
}));
jest.mock('expo-crypto', () => {
  const crypto = require('node:crypto');
  return {
    AESEncryptionKey: {
      generate: async () => ({ encoded: async () => crypto.randomBytes(32).toString('hex') }),
      import: async (key: string) => Buffer.from(key, 'hex'),
    },
    AESSealedData: {
      fromCombined: (bytes: Uint8Array) => {
        // The SDK 57 Android StaticFunction takes ByteArray, not its documented string union.
        if (!(bytes instanceof Uint8Array)) throw new Error('Cannot convert string to ByteArray');
        return Buffer.from(bytes);
      },
    },
    aesEncryptAsync: async (text: Uint8Array, key: Buffer) => {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const bytes = Buffer.concat([iv, cipher.update(text), cipher.final(), cipher.getAuthTag()]);
      return { combined: async () => bytes.toString('base64') };
    },
    aesDecryptAsync: async (bytes: Buffer, key: Buffer) => {
      const cipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(-16));
      return new Uint8Array(Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]));
    },
  };
});

// eslint-disable-next-line import/first
import { privateStorage } from '../src/lib/privateStorage';

test('the production adapter reads existing base64 AES-GCM records using Android byte input', async () => {
  const secret = randomBytes(32);
  const entry = { id: 'existing', kind: 'chat', title: 'Private', text: '', messages: [{ role: 'user', content: '秘密 🔒 مرحبا' }], references: [], updatedAt: 1 };
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secret, iv);
  const ciphertext = Buffer.concat([iv, cipher.update(JSON.stringify(entry)), cipher.final(), cipher.getAuthTag()]).toString('base64');
  mockKeys.set('private.v2.key', JSON.stringify({ generation: 'original', secret: secret.toString('hex') }));
  await mockDb.execAsync('CREATE TABLE entries(generation TEXT, id TEXT, ciphertext TEXT, PRIMARY KEY(generation,id))');
  await mockDb.runAsync('INSERT INTO entries VALUES (?, ?, ?)', 'original', entry.id, ciphertext);
  expect(await privateStorage.read()).toEqual({ entries: [entry] });
  expect(JSON.parse(mockKeys.get('private.v2.key')!).generation).toBe('original');
});
