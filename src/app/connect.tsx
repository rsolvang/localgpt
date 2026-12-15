import { type BarcodeScanningResult, CameraView, useCameraPermissions } from 'expo-camera';
import * as Clipboard from 'expo-clipboard';
import { router, useLocalSearchParams } from 'expo-router';
import { Check, ChevronLeft, ClipboardPaste, QrCode, ShieldAlert } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Field, Status, Toggle } from '@/components/ui/Form';
import { IconButton } from '@/components/ui/IconButton';
import { PressableScale } from '@/components/ui/PressableScale';
import { withBackgroundWork } from '@/lib/chatBackground';
import { type ConnectionProfile, detectKind, needsTrust, normalizeServerUrl, pairDevice, parsePairLink, SERVICES, testConnection, type TestResult } from '@/lib/connection';
import { hx } from '@/lib/haptics';
import { prettyModel } from '@/lib/llm';
import { useApp } from '@/store/app';
import { useTheme } from '@/theme/useTheme';

/** Tested and ready to save; the secret lives only in memory until the user saves. */
type Ready = { profile: ConnectionProfile; secret: string; result: TestResult };
type Phase = { kind: 'form' } | { kind: 'scan' } | { kind: 'busy'; text: string } | { kind: 'ready'; ready: Ready };

const deviceName = () => String((Platform.constants as { Model?: string }).Model ?? 'Android phone');

function Button({ label, onPress, primary, disabled, icon: Icon }: { label: string; onPress: () => void; primary?: boolean; disabled?: boolean; icon?: typeof QrCode }) {
  const { c, t } = useTheme();
  return (
    <PressableScale
      haptic="tick"
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      style={{
        height: 52,
        borderRadius: 26,
        flexDirection: 'row',
        gap: 10,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: primary ? c.text : c.surface2,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      {Icon && <Icon size={20} color={primary ? c.bg : c.text} />}
      <Text style={[t.bodyMedium, { color: primary ? c.bg : c.text }]}>{label}</Text>
    </PressableScale>
  );
}

export default function ConnectScreen() {
  const { c, t } = useTheme();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ url?: string; code?: string }>();
  const current = useApp((s) => s.settings);
  const [url, setUrl] = useState(current.serverUrl);
  const [secret, setSecret] = useState('');
  const [trustedBase, setTrustedBase] = useState('');
  const [phase, setPhase] = useState<Phase>({ kind: 'form' });
  const [error, setError] = useState('');
  const [model, setModel] = useState<string | null>(current.model);
  const [permission, requestPermission] = useCameraPermissions();
  const scanned = useRef(false);
  /** pairing tokens are single use: keep one we got so a retry after a failed test doesn't need a new code */
  const paired = useRef<{ baseUrl: string; code: string; deviceId: string; token: string } | null>(null);

  const base = normalizeServerUrl(url);
  const trusted = !!base && trustedBase === base;
  const insecure = !!base && needsTrust(base);

  const connect = async (rawUrl: string, value: string, trust: boolean) => {
    const baseUrl = normalizeServerUrl(rawUrl);
    setError('');
    if (!baseUrl) return setError('Enter your server’s address.');
    if (!/^https?:\/\/[^/?#@\s\\]+(?:\/[^?#\s\\]*)?$/i.test(baseUrl)) return setError('Use an HTTP or HTTPS server address without credentials or query parameters.');
    if (needsTrust(baseUrl) && !trust) return setError('This address uses plain HTTP outside Tailscale. Confirm that you trust this network first.');
    try {
      await withBackgroundWork('Connecting to server', async () => {
        setPhase({ kind: 'busy', text: `Looking for ${baseUrl.replace(/^https?:\/\//, '')}…` });
        const kind = await detectKind(baseUrl);
        let profile: ConnectionProfile = { kind, baseUrl, trustedHttp: needsTrust(baseUrl) && trust, services: [] };
        let credential = value.trim();
        if (kind === 'gateway') {
          if (!credential) throw new Error('This is a localGPT gateway. Enter the pairing code from `./install.sh pair`, or scan its QR code.');
          const p = paired.current;
          if (!(p && p.baseUrl === baseUrl && p.code === credential)) {
            setPhase({ kind: 'busy', text: 'Pairing this phone…' });
            const got = await pairDevice(baseUrl, credential, deviceName());
            paired.current = { baseUrl, code: credential, deviceId: got.deviceId, token: got.token };
          }
          profile = { ...profile, deviceId: paired.current!.deviceId };
          credential = paired.current!.token;
        }
        setPhase({ kind: 'busy', text: 'Testing the connection and finding models…' });
        const result = await testConnection(profile, credential);
        profile = { ...profile, services: result.services };
        setModel((m) => (m && result.models.includes(m) ? m : (result.models[0] ?? null)));
        setPhase({ kind: 'ready', ready: { profile, secret: credential, result } });
        hx.success();
      });
    } catch (e: any) {
      hx.error();
      setError(e?.message ?? 'Connection failed');
      setPhase({ kind: 'form' });
    }
  };

  const applyLink = (text: string) => {
    const link = parsePairLink(text);
    if (!link) {
      setError('That isn’t a localGPT pairing code. Run ./install.sh pair on your computer for a new one.');
      setPhase({ kind: 'form' });
      return;
    }
    setUrl(link.url);
    setSecret(link.code);
    if (needsTrust(link.url) && trustedBase !== link.url) {
      setPhase({ kind: 'form' }); // the trust switch is now on screen; Connect continues
      setError('');
      return;
    }
    connect(link.url, link.code, trusted);
  };

  // Opened from the QR code by the phone's own camera app (localgpt://connect?url=…&code=…): fill the form and let
  // the user confirm with Connect. Adjusting state during render, so a link arriving while this screen is open works too.
  const linkKey = params.url && params.code ? `${params.url}|${params.code}` : '';
  const [seenLink, setSeenLink] = useState('');
  if (linkKey && linkKey !== seenLink) {
    setSeenLink(linkKey);
    setUrl(normalizeServerUrl(params.url!));
    setSecret(params.code!);
  }

  const pasteLink = async () => {
    try {
      applyLink(await Clipboard.getStringAsync());
    } catch {
      setError('Could not read your clipboard. Enter the address and pairing code below.');
    }
  };

  const startScan = async () => {
    setError('');
    const p = permission?.granted ? permission : await requestPermission();
    if (!p.granted) return setError('Camera access is off. Allow it in Android settings, or paste the link from your computer below.');
    scanned.current = false;
    setPhase({ kind: 'scan' });
  };

  const onScan = (r: BarcodeScanningResult) => {
    if (scanned.current) return;
    scanned.current = true;
    hx.tick();
    applyLink(r.data);
  };

  const save = async (ready: Ready) => {
    setPhase({ kind: 'busy', text: 'Saving connection…' });
    try {
      await useApp.getState().connect(ready.profile, ready.secret, model);
    } catch {
      setError('Could not save this connection. Check device storage and try again.');
      setPhase({ kind: 'form' });
      return;
    }
    paired.current = null;
    router.replace('/');
  };

  const onSecretChange = (v: string) => {
    if (v.trim().toLowerCase().startsWith('localgpt://')) return applyLink(v); // pasted pairing link
    setSecret(v);
  };

  const ready = phase.kind === 'ready' ? phase.ready : null;
  const busy = phase.kind === 'busy';
  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <View style={{ paddingTop: insets.top, height: insets.top + 56, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6 }}>
        {(router.canGoBack() || ready) && (
          <IconButton icon={ChevronLeft} label="Back" size={26} onPress={() => (ready ? setPhase({ kind: 'form' }) : router.back())} />
        )}
      </View>
      <KeyboardAwareScrollView bottomOffset={24} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: insets.bottom + 32, gap: 16 }}>
        <Text style={[t.display, { color: c.text }]} accessibilityRole="header">
          {ready ? 'Choose a model' : 'Connect your server'}
        </Text>

        {ready ? (
          <>
            <Text style={[t.body, { color: c.textMuted }]}>
              {ready.profile.kind === 'gateway' ? 'Paired with your localGPT gateway' : 'Connected directly'} at {ready.profile.baseUrl.replace(/^https?:\/\//, '')}.
              {ready.profile.services.length ? ` Also available: ${ready.profile.services.map((s) => SERVICES[s].label.toLowerCase()).join(', ')}.` : ''}
              {ready.result.vision ? ' This model can see images.' : ''}
            </Text>
            <View style={{ backgroundColor: c.surface, borderRadius: 16, overflow: 'hidden' }}>
              {ready.result.models.map((m) => (
                <PressableScale
                  key={m}
                  to={0.99}
                  haptic="tick"
                  onPress={() => setModel(m)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: model === m }}
                  style={{ minHeight: 52, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 12 }}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={[t.body, { color: c.text }]}>{prettyModel(m)}</Text>
                    {prettyModel(m) !== m && <Text style={[t.caption, { color: c.textFaint }]} numberOfLines={1}>{m}</Text>}
                  </View>
                  {model === m && <Check size={20} color={c.accent} />}
                </PressableScale>
              ))}
            </View>
            <Button label="Save and start chatting" primary onPress={() => save(ready)} />
          </>
        ) : phase.kind === 'scan' ? (
          <>
            <View style={{ aspectRatio: 1, borderRadius: 24, overflow: 'hidden', backgroundColor: '#000' }}>
              <CameraView style={{ flex: 1 }} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={onScan} />
            </View>
            <Text style={[t.small, { color: c.textMuted, textAlign: 'center' }]}>Point the camera at the QR code in your computer’s terminal.</Text>
            <Button label="Cancel" onPress={() => setPhase({ kind: 'form' })} />
          </>
        ) : (
          <>
            <Text style={[t.body, { color: c.textMuted }]}>
              localGPT chats with a model running on your own computer. On that computer, run{' '}
              <Text style={{ fontFamily: 'JetBrainsMono_400Regular', color: c.text }}>./install.sh</Text> from the localGPT folder and scan the QR code it shows.
            </Text>
            <Button label="Scan QR code" icon={QrCode} primary disabled={busy} onPress={startScan} />
            <Button label="Paste pairing link" icon={ClipboardPaste} disabled={busy} onPress={pasteLink} />
            <Text style={[t.caption, { color: c.textFaint, textAlign: 'center' }]}>or enter it yourself</Text>
            <View style={{ backgroundColor: c.surface, borderRadius: 16, overflow: 'hidden' }}>
              <Field label="Server address" value={url} onChangeText={(v) => { setUrl(v); setTrustedBase(''); setSecret(''); }} keyboardType="url" autoCapitalize="none" autoCorrect={false} placeholder="http://100.x.y.z:8765 or http://192.168.1.5:11434" editable={!busy} />
              <Field
                label="Pairing code or API key"
                value={secret}
                onChangeText={onSecretChange}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                placeholder="ABCD-EFGH-JKMN, or empty for no key"
                editable={!busy}
              />
              {insecure && (
                <View style={{ paddingTop: 8 }}>
                  <View style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 16, alignItems: 'flex-start' }}>
                    <ShieldAlert size={18} color={c.danger} style={{ marginTop: 2 }} />
                    <Text style={[t.small, { color: c.textMuted, flex: 1 }]}>
                      Plain HTTP: anyone on this Wi-Fi can read your chats and this phone’s key. Use Tailscale or HTTPS unless this is your own network.
                    </Text>
                  </View>
                  <Toggle label="I trust this network" value={trusted} onChange={(allow) => setTrustedBase(allow ? base : '')} />
                </View>
              )}
            </View>
            {busy && <Status state="busy" text={phase.text} />}
            {!!error && <Status state="fail" text={error} />}
            <Button label="Connect" primary disabled={busy || !base} onPress={() => connect(url, secret, trusted)} />
            <Text style={[t.caption, { color: c.textFaint }]}>
              Works with the localGPT gateway, or directly with any OpenAI-compatible server such as Ollama, llama.cpp, LM Studio or vLLM. A /v1 at the end of the address is fine.
            </Text>
          </>
        )}
      </KeyboardAwareScrollView>
    </View>
  );
}
