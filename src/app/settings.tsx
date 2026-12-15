import Constants from 'expo-constants';
import { Directory, Paths } from 'expo-file-system';
import { router } from 'expo-router';
import { ChevronLeft, Trash } from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { setBiometricLock } from '@/components/AppLock';
import { PickerSheet } from '@/components/settings/PickerSheet';
import { VoiceSheet } from '@/components/settings/VoiceSheet';
import { voiceName } from '@/components/settings/voices';
import { Field, Group, Row, Segmented, Status, Toggle } from '@/components/ui/Form';
import { IconButton } from '@/components/ui/IconButton';
import { PressableScale } from '@/components/ui/PressableScale';
import { Sheet, SheetBackGuard, SheetItem } from '@/components/ui/Sheet';
import { withBackgroundWork } from '@/lib/chatBackground';
import { checkBrowser } from '@/lib/browser';
import { checkCode } from '@/lib/code';
import { hostOf } from '@/lib/citations';
import { checkComfy } from '@/lib/comfy';
import { hx } from '@/lib/haptics';
import { SERVICES } from '@/lib/connection';
import { getServerProps, listModels, prettyModel } from '@/lib/llm';
import { PROVIDER_LABEL, webSearch } from '@/lib/search';
import { checkShareServer } from '@/lib/share';
import { seedDemo } from '@/lib/seed';
import { biometric, biometricLock } from '@/lib/platform';
import { checkRealtime, realtimeHttpBase } from '@/lib/realtime';
import { realtimeAudio } from '@/lib/realtimeAudio';
import { getSecret, LOCK_AFTER, secretFor, setSecret } from '@/lib/settings';
import { listWhisperModels, warmWhisper } from '@/lib/stt';
import { listVoices } from '@/lib/tts';
import { db, useApp } from '@/store/app';
import { resetChatState } from '@/store/chat';
import { countLinks, revokeLinks } from '@/store/shares';
import { toast } from '@/store/ui';
import { useTheme } from '@/theme/useTheme';

type TestState = { state: 'idle' | 'busy' | 'ok' | 'fail'; text?: string };
const IDLE: TestState = { state: 'idle' };

function useTest() {
  const [s, setS] = useState<TestState>(IDLE);
  const run = async (fn: (progress: (t: string) => void) => Promise<string>) => {
    setS({ state: 'busy' });
    try {
      const text = await withBackgroundWork('Checking service', () => fn((t) => setS({ state: 'busy', text: t })));
      hx.success();
      setS({ state: 'ok', text });
    } catch (e: any) {
      hx.error();
      setS({ state: 'fail', text: e?.message ?? 'Failed' });
    }
  };
  return [s, run, () => setS(IDLE)] as const;
}

/** Text field that commits on blur/submit, so typing doesn't spam saves or re-probes. */
function CommitField({
  label,
  value,
  onCommit,
  ...rest
}: { label: string; value: string; onCommit: (v: string) => void } & Omit<React.ComponentProps<typeof Field>, 'label' | 'value' | 'onChangeText'>) {
  const [draft, setDraft] = useState<string | null>(null); // null = show the saved value
  const v = draft ?? value;
  const commit = () => {
    if (v !== value) onCommit(v.trim());
    setDraft(null);
  };
  return <Field label={label} value={v} onChangeText={setDraft} onBlur={commit} onSubmitEditing={commit} {...rest} />;
}

function TestButton({ onPress, label = 'Test' }: { onPress: () => void; label?: string }) {
  const { c, t } = useTheme();
  return (
    <PressableScale
      haptic="tick"
      onPress={onPress}
      accessibilityRole="button"
      style={{
        paddingHorizontal: 14,
        height: 40,
        borderRadius: 10,
        backgroundColor: c.surface2,
        justifyContent: 'center',
      }}
    >
      <Text style={[t.small, { color: c.text, fontFamily: 'Inter_500Medium' }]}>{label}</Text>
    </PressableScale>
  );
}

const lockAfterLabel = (sec: number) => (sec ? `After ${sec / 60} min` : 'Immediately');

const unreachable = (url: string) => `Can't reach ${hostOf(url)}. Check that the service is running and your phone can reach it.`;

export default function SettingsScreen() {
  const { c, t } = useTheme();
  const insets = useSafeAreaInsets();
  const s = useApp((x) => x.settings);
  const set = useApp((x) => x.set);
  /** speech to speech needs the full-duplex audio module, which only the Android build has */
  const realtime = !!realtimeAudio && s.voiceEngine === 'realtime';
  const [sheet, setSheet] = useState<null | 'model' | 'voice' | 'whisperModel' | 'wipe' | 'disconnect'>(null);
  /** service URLs that the paired gateway manages: shown, tested, not edited */
  const managed = s.connection?.kind === 'gateway';
  const managedNote = (url: string) => (managed ? (url ? 'Provided by your gateway.' : 'Not enabled on your gateway. Rerun ./install.sh on your computer to add it.') : undefined);
  const [key, setKey] = useState('');
  const [keySaved, setKeySaved] = useState(false);
  const [server, testServer] = useTest();
  const [search, testSearch, resetSearch] = useTest();
  const [tts, testTts] = useTest();
  const [whisper, testWhisper] = useTest();
  const [s2s, testS2s] = useTest();
  const [comfy, testComfy] = useTest();
  const [browserTest, testBrowser] = useTest();
  const [codeTest, testCode] = useTest();
  const [shareTest, testShare] = useTest();
  const [shareToken, setShareToken] = useState('');
  const [shareTokenSaved, setShareTokenSaved] = useState(false);
  const [links, setLinks] = useState(0);
  const titleOpacity = useSharedValue(0);
  const titleStyle = useAnimatedStyle(() => ({ opacity: titleOpacity.value }));

  const keyName = secretFor(s.searchProvider);
  useEffect(() => {
    resetSearch();
    if (!keyName) return;
    getSecret(keyName).then((k) => {
      setKey(k);
      setKeySaved(!!k);
    });
  }, [keyName]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    getSecret('shareToken').then((k) => {
      setShareToken(k);
      setShareTokenSaved(!!k);
    });
    countLinks().then(setLinks);
  }, []);
  const saveShareToken = async () => {
    await setSecret('shareToken', shareToken.trim());
    setShareTokenSaved(!!shareToken.trim());
  };

  const loadModels = useCallback(() => listModels(s.serverUrl), [s.serverUrl]);
  const loadWhisperModels = useCallback(() => listWhisperModels(s.whisperUrl), [s.whisperUrl]);

  const saveKey = async () => {
    if (!keyName) return;
    await setSecret(keyName, key.trim());
    setKeySaved(!!key.trim());
    if (key.trim()) hx.success();
  };

  const wipe = async () => {
    resetChatState();
    await revokeLinks();
    await db().runAsync('DELETE FROM chats');
    await db().runAsync('DELETE FROM folders');
    try {
      const d = new Directory(Paths.document, 'attachments');
      if (d.exists) d.delete();
    } catch {}
    await useApp.getState().refreshChats();
    setSheet(null);
    hx.success();
    toast('All chats deleted');
  };

  return (
    <SheetBackGuard.Provider value>
      <View style={{ flex: 1, backgroundColor: c.bg }}>
        <View
          style={{
            paddingTop: insets.top,
            height: insets.top + 56,
            flexDirection: 'row',
            alignItems: 'center',
            paddingHorizontal: 6,
          }}
        >
          <IconButton icon={ChevronLeft} label="Back" size={26} onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />
          <Animated.Text
            style={[
              t.title,
              {
                color: c.text,
                position: 'absolute',
                left: 0,
                right: 0,
                bottom: 17,
                textAlign: 'center',
                pointerEvents: 'none', // Text ignores the prop on Android; this invisible full-width title would otherwise eat taps on Back
              },
              titleStyle,
            ]}
          >
            Settings
          </Animated.Text>
        </View>
        <KeyboardAwareScrollView
          bottomOffset={24}
          keyboardShouldPersistTaps="handled"
          scrollEventThrottle={16}
          onScroll={(e) => {
            titleOpacity.set(withTiming(e.nativeEvent.contentOffset.y > 36 ? 1 : 0, { duration: 160 }));
          }}
          contentContainerStyle={{
            paddingHorizontal: 16,
            paddingBottom: insets.bottom + 40,
          }}
        >
          <Text style={[t.display, { color: c.text, marginTop: 4, marginLeft: 4 }]} accessibilityRole="header">
            Settings
          </Text>

          <Group
            title="Connection"
            defaultOpen
            summary={hostOf(s.serverUrl)}
            footer={
              s.connection?.kind === 'gateway'
                ? `Paired with your localGPT gateway${s.connection.services.length ? ` · ${s.connection.services.map((id) => SERVICES[id].label).join(', ')}` : ''}. The pairing key is kept in this phone’s secure storage.`
                : 'Connected directly to an OpenAI-compatible server. Any API key is kept in this phone’s secure storage.'
            }
          >
            <View>
              <Row
                label={s.connection?.kind === 'gateway' ? 'Gateway' : 'Server'}
                detail={hostOf(s.serverUrl)}
                right={
                  <TestButton
                    onPress={() =>
                      testServer(async () => {
                        const models = await listModels(s.serverUrl).catch((e) => {
                          throw new Error(e?.status ? e.message : unreachable(s.serverUrl));
                        });
                        const p = await getServerProps(s.serverUrl).catch(() => ({ nCtx: 8192, vision: undefined }));
                        useApp.getState().probeServer();
                        return `Connected · ${models.length} model${models.length === 1 ? '' : 's'} · ${Math.round(p.nCtx / 1024)}k context${p.vision ? ' · vision' : ''}`;
                      })
                    }
                  />
                }
              />
              <Status {...server} />
            </View>
            <Row label="Model" detail={s.model ? prettyModel(s.model) : 'Server default'} onPress={() => setSheet('model')} />
            <Row label="Reconnect or change server" onPress={() => router.push('/connect')} />
            <Row label="Disconnect" onPress={() => setSheet('disconnect')} />
          </Group>

          <Group title="Behavior" summary={s.temperature === 0.2 ? 'Precise' : s.temperature === 1 ? 'Creative' : 'Balanced'} footer="Leave the system prompt empty for the default. Today's date is always included. Reference past chats automatically finds relevant earlier conversations before replies.">
            <CommitField
              label="System prompt"
              value={s.systemPrompt}
              multiline
              autoCapitalize="sentences"
              autoCorrect
              placeholder="You are a helpful, precise assistant…"
              style={{ minHeight: 96, maxHeight: 220 }}
              onCommit={(v) => set('systemPrompt', v)}
            />
            <View>
              <Text style={[t.caption, { color: c.textMuted, paddingHorizontal: 16, paddingTop: 12 }]}>Creativity</Text>
              <Segmented
                value={s.temperature}
                onChange={(v) => set('temperature', v)}
                options={[
                  { value: 0.2, label: 'Precise' },
                  { value: 0.7, label: 'Balanced' },
                  { value: 1, label: 'Creative' },
                ]}
              />
            </View>
            <Toggle label="Reference past chats" value={s.pastChats} onChange={(v) => set('pastChats', v)} />
            {s.pastChats && (
              <CommitField
                label={managed ? `Embeddings · ${managedNote(s.embeddingUrl)}` : 'Embeddings URL (optional, server/embeddings)'}
                value={s.embeddingUrl}
                editable={!managed}
                keyboardType="url"
                placeholder="Empty: keyword search only"
                onCommit={(v) => set('embeddingUrl', v)}
              />
            )}
          </Group>

          <Group title="Web search" summary={s.searchProvider === 'off' ? 'Off' : PROVIDER_LABEL[s.searchProvider]}>
            <Segmented
              value={s.searchProvider}
              onChange={(v) => set('searchProvider', v)}
              options={[
                { value: 'linkup', label: 'Linkup' },
                { value: 'exa', label: 'Exa' },
                { value: 'firecrawl', label: 'Firecrawl' },
                { value: 'off', label: 'Off' },
              ]}
            />
            {keyName && (
              <View>
                <Field
                  label={`${PROVIDER_LABEL[s.searchProvider]} API key${keySaved ? ' · saved' : ''}`}
                  value={key}
                  onChangeText={(v) => {
                    setKey(v);
                    setKeySaved(false);
                  }}
                  onBlur={saveKey}
                  onSubmitEditing={saveKey}
                  secureTextEntry
                  placeholder="Paste your key"
                  right={
                    <TestButton
                      onPress={() =>
                        testSearch(async () => {
                          await saveKey();
                          const r = await webSearch('weather today', {
                            provider: s.searchProvider,
                            apiKey: key.trim(),
                          });
                          return `Working · ${r.length} results`;
                        })
                      }
                    />
                  }
                />
                <Status {...search} />
              </View>
            )}
          </Group>

          <Group
            title="Text to speech"
            summary={s.ttsEngine === 'device' ? 'On device' : 'Kokoro'}
            footer={s.ttsEngine === 'device' ? 'Uses your phone’s built-in voice. Works offline.' : 'Natural voices from your Kokoro server.'}
          >
            <Segmented
              value={s.ttsEngine}
              onChange={(v) => set('ttsEngine', v)}
              options={[
                { value: 'device', label: 'On device' },
                { value: 'kokoro', label: 'Kokoro' },
              ]}
            />
            {s.ttsEngine === 'kokoro' && (
              <View>
                <CommitField
                  label={managed ? `Kokoro · ${managedNote(s.ttsUrl)}` : 'Kokoro URL'}
                  editable={!managed}
                  value={s.ttsUrl}
                  keyboardType="url"
                  onCommit={(v) => set('ttsUrl', v)}
                  right={
                    <TestButton
                      onPress={() =>
                        testTts(async () => {
                          try {
                            return `Connected · ${(await listVoices(s.ttsUrl)).length} voices`;
                          } catch {
                            throw new Error(unreachable(s.ttsUrl));
                          }
                        })
                      }
                    />
                  }
                />
                <Status {...tts} />
              </View>
            )}
            {s.ttsEngine === 'kokoro' && <Row label="Voice" detail={voiceName(s.voice)} onPress={() => setSheet('voice')} />}
            <View>
              <Text style={[t.caption, { color: c.textMuted, paddingHorizontal: 16, paddingTop: 12 }]}>Speaking speed</Text>
              <Segmented
                value={s.speed}
                onChange={(v) => set('speed', v)}
                options={[
                  { value: 1, label: '1×' },
                  { value: 1.5, label: '1.5×' },
                  { value: 2, label: '2×' },
                  { value: 3, label: '3×' },
                ]}
              />
            </View>
          </Group>

          <Group
            title="Speech to text"
            summary={s.sttEngine === 'android' ? 'On device' : 'Whisper'}
            footer={
              s.sttEngine === 'android'
                ? 'Uses this phone’s speech recognition. Shows words live as you speak.'
                : 'Sends recordings to your Whisper server. More accurate, no live preview.'
            }
          >
            <Segmented
              value={s.sttEngine}
              onChange={(v) => set('sttEngine', v)}
              options={[
                { value: 'android', label: 'On device' },
                { value: 'whisper', label: 'Whisper' },
              ]}
            />
            {s.sttEngine === 'whisper' && (
              <View>
                <CommitField
                  label={managed ? `Whisper · ${managedNote(s.whisperUrl)}` : 'Whisper URL'}
                  editable={!managed}
                  value={s.whisperUrl}
                  keyboardType="url"
                  onCommit={(v) => set('whisperUrl', v)}
                  right={
                    <TestButton
                      onPress={() =>
                        testWhisper(async (progress) => {
                          try {
                            await warmWhisper(s, () => progress('Loading speech model…'));
                            return 'Connected · model loaded';
                          } catch {
                            throw new Error(unreachable(s.whisperUrl));
                          }
                        })
                      }
                    />
                  }
                />
                <Status {...whisper} />
              </View>
            )}
            {s.sttEngine === 'whisper' && <Row label="Model" detail={s.whisperModel.split('/').pop()} onPress={() => setSheet('whisperModel')} />}
          </Group>

          <Group
            title="Voice calls"
            summary={realtime ? 'Speech to speech' : 'Chat model'}
            footer={
              realtime
                ? 'One audio model hears you and talks back, so replies start almost instantly and you can talk over them. It doesn’t use your chat model, web search or the voice settings above. Calls still land in the chat.'
                : 'Your chat model answers, with web search, using the speech to text and text to speech settings above.'
            }
          >
            {!!realtimeAudio && <Segmented
              value={s.voiceEngine}
              onChange={(v) => set('voiceEngine', v)}
              options={[
                { value: 'pipeline', label: 'Chat model' },
                { value: 'realtime', label: 'Speech to speech' },
              ]}
            />}
            {realtime && (
              <View>
                <CommitField
                  label="Speech-to-speech URL"
                  value={s.speechToSpeechUrl}
                  keyboardType="url"
                  placeholder="ws://your-server:8095/v1/realtime"
                  onCommit={(v) => set('speechToSpeechUrl', v)}
                  right={
                    <TestButton
                      onPress={() =>
                        testS2s(async () => {
                          try {
                            return await checkRealtime(s.speechToSpeechUrl);
                          } catch {
                            throw new Error(unreachable(realtimeHttpBase(s.speechToSpeechUrl)));
                          }
                        })
                      }
                    />
                  }
                />
                <Status {...s2s} />
              </View>
            )}
          </Group>

          <Group title="Image generation" summary={s.imageUrl ? hostOf(s.imageUrl) : 'Off'} footer="Lets the assistant create images with Z-Image on your ComfyUI server. Leave the URL empty to turn this off.">
            <View>
              <CommitField
                label="ComfyUI URL"
                value={s.imageUrl}
                keyboardType="url"
                onCommit={(v) => set('imageUrl', v)}
                right={
                  <TestButton
                    onPress={() =>
                      testComfy(async () => {
                        try {
                          await checkComfy(s.imageUrl);
                          return 'Connected · Z-Image ready';
                        } catch (e: any) {
                          throw new Error(e?.message?.includes('z_image') ? e.message : unreachable(s.imageUrl));
                        }
                      })
                    }
                  />
                }
              />
              <Status {...comfy} />
            </View>
          </Group>

          <Group
            title="Browser"
            summary={s.browserUrl ? hostOf(s.browserUrl) : 'Off'}
            footer="Lets the assistant use a real browser on your server for tasks on websites. You watch it live, can take over at any time, and it stops for you before logins, payments or sending anything. Leave the URL empty to turn this off."
          >
            <View>
              <CommitField
                label={managed ? `Browser agent · ${managedNote(s.browserUrl)}` : 'Browser agent URL'}
                editable={!managed}
                value={s.browserUrl}
                keyboardType="url"
                onCommit={(v) => set('browserUrl', v)}
                right={
                  <TestButton
                    onPress={() =>
                      testBrowser(async () => {
                        let model: string;
                        try {
                          model = await checkBrowser(s.browserUrl);
                        } catch (e: any) {
                          throw new Error(/llama-server/.test(e?.message ?? '') ? e.message : unreachable(s.browserUrl));
                        }
                        return `Connected · ${prettyModel(model)}`;
                      })
                    }
                  />
                }
              />
              <Status {...browserTest} />
            </View>
          </Group>

          <Group
            title="Code"
            summary={s.codeUrl ? hostOf(s.codeUrl) : 'Off'}
            footer="Lets the assistant run Python and shell commands in a sandbox on your server (server/code-runner in this repo): exact math, data analysis, charts, and reading or making files. Each chat gets its own workspace with your attachments in it. Leave the URL empty to turn this off."
          >
            <View>
              <CommitField
                label={managed ? `Code sandbox · ${managedNote(s.codeUrl)}` : 'Code sandbox URL'}
                editable={!managed}
                value={s.codeUrl}
                keyboardType="url"
                onCommit={(v) => set('codeUrl', v)}
                right={
                  <TestButton
                    onPress={() =>
                      testCode(async () => {
                        let python: string;
                        try {
                          python = await checkCode(s.codeUrl);
                        } catch {
                          throw new Error(unreachable(s.codeUrl));
                        }
                        return `Connected · Python ${python}`;
                      })
                    }
                  />
                }
              />
              <Status {...codeTest} />
            </View>
          </Group>

          <Group
            title="Sharing"
            summary={s.shareUrl ? hostOf(s.shareUrl) : 'Off'}
            footer="Share chat makes a public, read-only page of a chat on your share server (server/share in this repo). Revoke the link before deleting a chat. If the server is offline, the link can stay public."
          >
            <CommitField label="Share server URL" value={s.shareUrl} keyboardType="url" placeholder="https://…workers.dev" onCommit={(v) => set('shareUrl', v)} />
            <View>
              <Field
                label={`Share token${shareTokenSaved ? ' · saved' : ''}`}
                value={shareToken}
                onChangeText={(v) => {
                  setShareToken(v);
                  setShareTokenSaved(false);
                }}
                onBlur={saveShareToken}
                onSubmitEditing={saveShareToken}
                secureTextEntry
                placeholder="SHARE_TOKEN from the server"
                right={
                  <TestButton
                    onPress={() =>
                      testShare(async () => {
                        if (!s.shareUrl) throw new Error('Set the share server URL first');
                        await saveShareToken();
                        await checkShareServer(s.shareUrl, shareToken.trim());
                        return 'Connected · token accepted';
                      })
                    }
                  />
                }
              />
              <Status {...shareTest} />
            </View>
            {links > 0 && (
              <Row
                label="Delete all links"
                detail={`${links} shared`}
                onPress={async () => {
                  const n = await revokeLinks();
                  const left = await countLinks();
                  setLinks(left);
                  if (left) toast(`Deleted ${n}, ${left} couldn't be reached`, { kind: 'error' });
                  else {
                    hx.success();
                    toast(n === 1 ? 'Link deleted' : `${n} links deleted`);
                  }
                }}
              />
            )}
          </Group>

          <Group title="Memory" summary={s.memory ? 'On' : 'Off'} footer="Remembers useful things about you across chats, like your preferences and projects. Say “remember that…” to add one.">
            <Toggle label="Memory" value={s.memory} onChange={(v) => set('memory', v)} />
            <Row label="Manage memories" onPress={() => router.push('/memories')} />
          </Group>

          <Group title="Appearance" summary={s.theme[0].toUpperCase() + s.theme.slice(1)}>
            <Segmented
              value={s.theme}
              onChange={(v) => set('theme', v)}
              options={[
                { value: 'system', label: 'System' },
                { value: 'dark', label: 'Dark' },
                { value: 'light', label: 'Light' },
              ]}
            />
            <Toggle label="Haptics" value={s.haptics} onChange={(v) => set('haptics', v)} />
          </Group>

          <Group
            title="Privacy"
            summary={s.biometricLock ? `Locked ${lockAfterLabel(s.lockAfter).toLowerCase()}` : 'Off'}
            footer={`Asks for your ${biometric} or screen lock when you open the app and after it has been in the background. Calls keep going while locked.`}
          >
            <Toggle label={biometricLock} value={s.biometricLock} onChange={setBiometricLock} />
            <Row label="Private chats" detail="Hold New chat for two seconds to start privately" onPress={() => router.push('/private')} />
            {s.biometricLock && (
              <View>
                <Text style={[t.caption, { color: c.textMuted, paddingHorizontal: 16, paddingTop: 12 }]}>Lock after leaving the app</Text>
                <Segmented value={s.lockAfter} onChange={(v) => set('lockAfter', v)} options={LOCK_AFTER.map((v) => ({ value: v, label: lockAfterLabel(v) }))} />
              </View>
            )}
          </Group>

          <Group title="Data">
            <PressableScale
              to={0.99}
              onPress={() => setSheet('wipe')}
              accessibilityRole="button"
              style={{
                minHeight: 52,
                justifyContent: 'center',
                paddingHorizontal: 16,
              }}
            >
              <Text style={[t.body, { color: c.danger }]}>Delete all chats</Text>
            </PressableScale>
            {__DEV__ && (
              <PressableScale
                to={0.99}
                onPress={async () => {
                  await seedDemo(db());
                  await useApp.getState().refreshChats();
                  toast('Demo data added');
                }}
                style={{ minHeight: 52, justifyContent: 'center', paddingHorizontal: 16 }}
              >
                <Text style={[t.body, { color: c.text }]}>Seed demo data (dev)</Text>
              </PressableScale>
            )}
          </Group>

          <Text
            style={[
              t.caption,
              {
                color: c.textFaint,
                textAlign: 'center',
                marginTop: 28,
                fontFamily: 'Inter_400Regular',
              },
            ]}
          >
            localGPT {Constants.expoConfig?.version}
          </Text>
        </KeyboardAwareScrollView>

        <PickerSheet
          open={sheet === 'model'}
          onClose={() => setSheet(null)}
          title="Default model"
          load={loadModels}
          value={s.model}
          format={prettyModel}
          extra={{ label: 'Server default', value: null }}
          onPick={(m) => set('model', m)}
        />
        <PickerSheet
          open={sheet === 'whisperModel'}
          onClose={() => setSheet(null)}
          title="Whisper model"
          load={loadWhisperModels}
          value={s.whisperModel}
          onPick={(m) => set('whisperModel', m)}
        />
        <VoiceSheet open={sheet === 'voice'} onClose={() => setSheet(null)} />
        <Sheet open={sheet === 'disconnect'} onClose={() => setSheet(null)} title="Disconnect from this server?">
          <Text style={[t.small, { color: c.textMuted, paddingHorizontal: 20, paddingBottom: 12 }]}>
            Your chats stay on this phone. {s.connection?.kind === 'gateway' ? 'This phone is unpaired from the gateway; you’ll need a new pairing code to connect again.' : 'The saved API key is removed.'}
          </Text>
          <SheetItem
            icon={Trash}
            label="Disconnect"
            destructive
            onPress={async () => {
              setSheet(null);
              await useApp.getState().disconnect();
              router.replace('/connect');
            }}
          />
        </Sheet>
        <Sheet open={sheet === 'wipe'} onClose={() => setSheet(null)} title="Delete all chats?">
          <Text style={[t.small, { color: c.textMuted, paddingHorizontal: 20, paddingBottom: 12 }]}>
            This removes every chat, folder and attachment on this phone. It can’t be undone.
          </Text>
          <SheetItem icon={Trash} label="Delete everything" destructive onPress={wipe} />
        </Sheet>
      </View>
    </SheetBackGuard.Provider>
  );
}
