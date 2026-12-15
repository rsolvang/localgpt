import { create } from 'zustand';

import { keepWorkRunning } from '@/lib/chatBackground';
import { type Chat, type DB, type Folder, listChats, listFolders } from '@/lib/db';
import { newId } from '@/lib/ids';
import { openDb } from '@/lib/dbOpen';
import { chatEmbeddings, warmChatRecall } from '@/lib/chatRecall';
import { setAuth } from '@/lib/auth';
import { type ConnectionProfile, connectionSettings } from '@/lib/connection';
import { getServerProps, listModels, LlmError, timeoutSignal, trimUrl } from '@/lib/llm';
import { onServerReachable } from '@/lib/reachability';
import { DEFAULT_SETTINGS, getSecret, loadSettings, saveSetting, setSecret, type Settings } from '@/lib/settings';

interface AppState {
  db: DB | null;
  settings: Settings;
  ready: boolean;
  chats: Chat[];
  folders: Folder[];
  /** null while unknown; `reachable:false` when the last probe failed */
  server: { reachable: boolean; authFailed?: boolean; nCtx: number; vision?: boolean; model?: string } | null;
  init(): Promise<void>;
  set<K extends keyof Settings>(k: K, v: Settings[K]): void;
  refreshChats(): Promise<void>;
  probeServer(): Promise<void>;
  /** save a tested connection: its secret goes to SecureStore, the rest to settings */
  connect(profile: ConnectionProfile, secret: string, model: string | null): Promise<void>;
  /** forget the server (and unpair from a gateway) */
  disconnect(): Promise<void>;
}

export const useApp = create<AppState>((set, get) => ({
  db: null,
  settings: DEFAULT_SETTINGS,
  ready: false,
  chats: [],
  folders: [],
  server: null,
  async init() {
    if (get().ready) return; // the root layout mounts again when the activity is recreated in a live runtime
    const db = await openDb();
    const settings = await loadSettings(db);
    const id = settings.connection?.credentialId;
    setAuth(settings.serverUrl, id ? await getSecret(`connectionSecret.${id}`).catch(() => '') : '');
    set({ db, settings });
    await get().refreshChats();
    set({ ready: true });
    get().probeServer();
  },
  set(k, v) {
    set((s) => ({ settings: { ...s.settings, [k]: v } }));
    const db = get().db;
    if (db) saveSetting(db, k, v);
    if (k === 'serverUrl') get().probeServer();
    if (k === 'serverUrl' || k === 'pastChats' || k === 'embeddingUrl') get().refreshChats();
  },
  async refreshChats() {
    const db = get().db!;
    const [chats, folders] = await Promise.all([listChats(db), listFolders(db)]);
    set({ chats, folders });
    const s = get().settings;
    if (s.pastChats && s.embeddingUrl) warmChatRecall(db, chatEmbeddings(s.embeddingUrl), () => get().settings.pastChats && get().settings.embeddingUrl === s.embeddingUrl);
  },
  async probeServer() {
    const profile = get().settings.connection;
    const url = get().settings.serverUrl;
    if (!url) return set({ server: null }); // not set up yet: the Connect screen handles it
    const release = keepWorkRunning('Checking chat server');
    try {
      const models = await listModels(url);
      const p = await getServerProps(url).catch(() => ({ nCtx: 8192 }));
      if (get().settings.connection === profile) set({ server: { reachable: true, ...p, model: models[0] } });
    } catch (error) {
      if (get().settings.connection !== profile) return;
      const authFailed = error instanceof LlmError && (error.status === 401 || error.status === 403);
      set((s) => ({ server: { reachable: false, authFailed, nCtx: s.server?.nCtx ?? 8192, vision: s.server?.vision } }));
    } finally { release(); }
  },
  async connect(profile, secret, model) {
    const credentialId = newId();
    if (secret) await setSecret(`connectionSecret.${credentialId}`, secret);
    try {
      await applyConnection({ ...profile, credentialId }, secret, model);
    } catch (e) {
      await setSecret(`connectionSecret.${credentialId}`, '').catch(() => {});
      throw e;
    }
  },
  async disconnect() {
    const { connection, serverUrl } = get().settings;
    if (connection?.kind === 'gateway' && connection.credentialId) {
      const token = await getSecret(`connectionSecret.${connection.credentialId}`).catch(() => '');
      if (token) await fetch(`${trimUrl(serverUrl)}/localgpt/device`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` }, signal: timeoutSignal(5000) }).catch(() => {});
    }
    await applyConnection(null, '', null);
  },
}));

// the banner is driven by probeServer (startup / URL change); any later success against the server clears it too
onServerReachable((url) => {
  const { settings, server } = useApp.getState();
  if (trimUrl(url) !== trimUrl(settings.serverUrl) || server?.reachable) return;
  useApp.setState({ server: { nCtx: 8192, ...server, reachable: true } });
});

export const db = () => useApp.getState().db!;
export const settings = () => useApp.getState().settings;

// Switch the profile and all derived settings in one SQLite statement. If interrupted,
// the saved profile still points at its own key, never a key for the next host.
async function applyConnection(profile: ConnectionProfile | null, secret: string, model: string | null) {
  const current = settings();
  const patch = { ...connectionSettings(profile, current), model };
  const entries = Object.entries(patch);
  const values = entries.map(() => '(?, ?)').join(', ');
  await db().runAsync(`INSERT OR REPLACE INTO settings(key,value) VALUES ${values}`,
    ...entries.flatMap(([k, v]) => [k, JSON.stringify(v)]));
  setAuth(profile?.baseUrl ?? '', secret);
  useApp.setState({ settings: { ...settings(), ...patch }, server: null });
  void useApp.getState().probeServer();
  const old = current.connection?.credentialId;
  if (old) await setSecret(`connectionSecret.${old}`, '').catch(() => {});
}
