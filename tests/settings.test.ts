import { migrate } from '../src/lib/db';
import { DEFAULT_SETTINGS, loadSettings, saveSetting } from '../src/lib/settings';
import { memoryDb } from './fakes/sqlite';

jest.mock('expo-secure-store', () => ({}));

test('defaults then persisted overrides with types preserved', async () => {
  const db = memoryDb();
  await migrate(db);
  expect(await loadSettings(db)).toEqual(DEFAULT_SETTINGS);
  await saveSetting(db, 'temperature', 0.2);
  await saveSetting(db, 'haptics', false);
  await saveSetting(db, 'model', 'm1');
  expect(await loadSettings(db)).toMatchObject({ temperature: 0.2, haptics: false, model: 'm1', serverUrl: '', connection: null });
});

test('fresh installs have no server, no personal hosts, and history features off', () => {
  expect(DEFAULT_SETTINGS).toMatchObject({
    connection: null,
    serverUrl: '',
    ttsEngine: 'device',
    sttEngine: 'android',
    voiceEngine: 'pipeline',
    pastChats: false,
    memory: false,
  });
  for (const k of ['ttsUrl', 'whisperUrl', 'speechToSpeechUrl', 'imageUrl', 'browserUrl', 'codeUrl', 'shareUrl', 'embeddingUrl'] as const) expect(DEFAULT_SETTINGS[k]).toBe('');
  expect(JSON.stringify(DEFAULT_SETTINGS)).not.toMatch(/https?:\/\/|wss?:\/\//);
});

test('corrupt stored value falls back to default', async () => {
  const db = memoryDb();
  await migrate(db);
  await db.runAsync("INSERT INTO settings(key,value) VALUES ('speed','{oops')");
  expect((await loadSettings(db)).speed).toBe(1);
});
