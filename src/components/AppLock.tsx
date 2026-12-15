import * as LocalAuthentication from 'expo-local-authentication';
import { usePathname } from 'expo-router';
import { FingerprintPattern, Lock } from 'lucide-react-native';
import { useEffect, useRef } from 'react';
import { AppState, BackHandler, Keyboard, Modal, Text, View } from 'react-native';
import { create } from 'zustand';

import { PressableScale } from '@/components/ui/PressableScale';
import { type SharedItem, useSharedInbox } from '@/components/useShareIntake';
import { hx } from '@/lib/haptics';
import { biometric, biometricLock, phoneSettings } from '@/lib/platform';
import { duressEnabled, privateStorage } from '@/lib/privateStorage';
import { useApp } from '@/store/app';
import { toast } from '@/store/ui';
import { useTheme } from '@/theme/useTheme';

/** cover = blanked while in the background, decided on return; locked = needs authentication */
type LockState = 'open' | 'cover' | 'locked';
export const useLock = create<{ state: LockState; error: string }>(() => ({ state: 'open', error: '' }));

/** A background that starts this soon after a tap in the app is our own picker, camera, share sheet or browser tab… */
const OWN_UI_MS = 1500;
/** …which only relocks after a long absence. */
const OWN_UI_MAX_MS = 10 * 60_000;
/** The prompt's return to 'active' can land just after authenticateAsync settles. */
const AUTH_SETTLE_MS = 1000;

let lastTouch = 0;
let authing = false;
let authEnded = 0;
let hiddenAt: number | null = null;
let hiddenByOwnUi = false;
let held: SharedItem[] | null = null;

/** Root touch capture; also call it right before opening system UI without a tap. */
export const noteTouch = () => {
  lastTouch = Date.now();
};

export async function authenticate(promptMessage: string, biometricOnly = false): Promise<LocalAuthentication.LocalAuthenticationResult> {
  if (authing) return { success: false, error: 'app_cancel' };
  authing = true;
  try {
    return await LocalAuthentication.authenticateAsync({ promptMessage, disableDeviceFallback: biometricOnly, ...(biometricOnly ? { fallbackLabel: '', biometricsSecurityLevel: 'strong' as const } : {}) });
  } catch {
    return { success: false, error: 'unknown' };
  } finally {
    authing = false;
    authEnded = Date.now();
  }
}

const quiet = (e: LocalAuthentication.LocalAuthenticationError) => e === 'user_cancel' || e === 'system_cancel' || e === 'app_cancel';

/** Shares that arrive while locked wait here, then reach the composer after unlock. */
function hold() {
  const { pending } = useSharedInbox.getState();
  if (!pending) return;
  held = [...(held ?? []), ...pending];
  useSharedInbox.setState({ pending: null });
}

function lock() {
  Keyboard.dismiss();
  useLock.setState({ state: 'locked', error: '' });
  hold();
}

function open() {
  useLock.setState({ state: 'open', error: '' });
  if (!held) return;
  const pending = held;
  held = null;
  useSharedInbox.setState({ pending });
}

export async function unlock() {
  const r = await authenticate('Unlock localGPT');
  if (r.success) {
    hx.success();
    return open();
  }
  if (r.error === 'app_cancel') return;
  // the screen lock was removed from the phone: nothing left to authenticate with
  if (
    (r.error === 'not_enrolled' || r.error === 'not_available' || r.error === 'passcode_not_set') &&
    (await LocalAuthentication.getEnrolledLevelAsync().catch(() => null)) === LocalAuthentication.SecurityLevel.NONE
  ) {
    useApp.getState().set('biometricLock', false);
    open();
    return toast(`${biometricLock} turned off: this phone has no screen lock`);
  }
  hx.error();
  useLock.setState({ error: quiet(r.error) ? '' : r.error === 'lockout' ? 'Too many attempts. Try again in a moment.' : 'Couldn’t verify it’s you. Try again.' });
}

/** Settings toggle: turning on needs an enrolled fingerprint and one successful prompt. */
export async function setBiometricLock(on: boolean) {
  const { set } = useApp.getState();
  if (!on) return set('biometricLock', false);
  const [hardware, enrolled] = await Promise.all([
    LocalAuthentication.hasHardwareAsync().catch(() => false),
    LocalAuthentication.isEnrolledAsync().catch(() => false),
  ]);
  if (!hardware) return toast(`This phone has no ${biometric} sensor`, { kind: 'error' });
  if (!enrolled) return toast(`Set up ${biometric} in ${phoneSettings} first`, { kind: 'error' });
  const r = await authenticate(`Turn on ${biometric} lock`);
  if (!r.success) {
    if (!quiet(r.error)) toast(r.error === 'lockout' ? 'Too many attempts. Try again in a moment.' : 'Couldn’t verify it’s you', { kind: 'error' });
    return;
  }
  hx.success();
  set('biometricLock', true);
}

// cold start: lock in the same tick the app becomes ready, before the composer can take a share
useApp.subscribe((s, prev) => {
  if (s.ready && !prev.ready && s.settings.biometricLock) lock();
});
useSharedInbox.subscribe(({ pending }) => {
  if (pending && useLock.getState().state !== 'open') hold();
});

function hide(ownUi: boolean) {
  if (hiddenAt !== null) return;
  hiddenAt = Date.now();
  hiddenByOwnUi = ownUi;
  if (!ownUi && useLock.getState().state === 'open') useLock.setState({ state: 'cover' });
}

/** Full-screen lock above everything (a Modal, so it also covers the image viewer and artifact modals). */
export function AppLock() {
  const { c, t, r } = useTheme();
  const state = useLock((s) => s.state);
  const error = useLock((s) => s.error);
  const enabled = useApp((s) => s.settings.biometricLock);
  const inCall = usePathname().startsWith('/call/');
  const inCallRef = useRef(inCall);

  useEffect(() => {
    const was = inCallRef.current;
    inCallRef.current = inCall;
    // a call ended from its notification while we're in the background: start the clock now
    if (was && !inCall && enabled && AppState.currentState === 'background') hide(false);
  }, [inCall, enabled]);

  useEffect(() => {
    if (!enabled) {
      hiddenAt = null;
      open();
    }
  }, [enabled]);

  useEffect(() => {
    if (state === 'locked' && AppState.currentState === 'active') unlock();
  }, [state]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => {
      const { settings } = useApp.getState();
      if (!settings.biometricLock || authing) return; // the prompt / PIN screen backgrounds us too
      if (st === 'background') {
        if (!inCallRef.current) hide(Date.now() - lastTouch < OWN_UI_MS);
        return;
      }
      if (st !== 'active' || Date.now() - authEnded < AUTH_SETTLE_MS) return;
      const now = useLock.getState().state;
      const away = hiddenAt === null ? null : Date.now() - hiddenAt;
      hiddenAt = null;
      if (now === 'locked') return unlock();
      if (away === null || inCallRef.current) return open();
      const limit = hiddenByOwnUi ? Math.max(OWN_UI_MAX_MS, settings.lockAfter * 1000) : settings.lockAfter * 1000;
      if (away >= limit) lock();
      else open();
    });
    return () => sub.remove();
  }, []);

  return (
    <Modal visible={state !== 'open'} animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={() => BackHandler.exitApp()}>
      <View style={{ flex: 1, backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, gap: 8 }}>
        {state === 'locked' && (
          <>
            <PressableScale accessibilityRole="button" accessibilityLabel="Lock" delayLongPress={2000} onLongPress={async () => {
              try { if (await duressEnabled()) await privateStorage.clear(); }
              catch { useLock.setState({ error: 'Couldn’t finish. Try again.' }); }
            }} style={{ width: 64, height: 64, borderRadius: r.pill, backgroundColor: c.surface2, alignItems: 'center', justifyContent: 'center', marginBottom: 12 }}>
              <Lock size={28} color={c.text} />
            </PressableScale>
            <Text style={[t.title, { color: c.text }]} accessibilityRole="header">
              localGPT is locked
            </Text>
            <Text style={[t.small, { color: error ? c.danger : c.textMuted, textAlign: 'center' }]} accessibilityLiveRegion="polite">
              {error || `Use your ${biometric} or screen lock to continue.`}
            </Text>
            <PressableScale
              haptic="tick"
              onPress={unlock}
              accessibilityRole="button"
              style={{ marginTop: 20, height: 48, paddingHorizontal: 24, borderRadius: r.pill, backgroundColor: c.accent, flexDirection: 'row', alignItems: 'center', gap: 8 }}
            >
              <FingerprintPattern size={20} color={c.accentText} />
              <Text style={[t.bodyMedium, { color: c.accentText }]}>Unlock</Text>
            </PressableScale>
          </>
        )}
      </View>
    </Modal>
  );
}
