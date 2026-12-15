/**
 * @jest-environment node
 */
import { compileModsAsync } from '@expo/config-plugins';
import { getPrebuildConfigAsync } from '@expo/prebuild-config';
import path from 'path';

const root = path.join(__dirname, '..');

/** The native config prebuild would write, for both platforms, without touching ios/ or android/. */
async function nativeConfig() {
  const { exp } = await getPrebuildConfigAsync(root, { platforms: ['ios', 'android'] });
  const c = await compileModsAsync(exp, { projectRoot: root, introspect: true, platforms: ['ios', 'android'], assertMissingModProviders: false });
  const mods = (c as any)._internal.modResults;
  return { exp: c, plist: c.ios!.infoPlist as Record<string, any>, manifest: mods.android.manifest.manifest };
}

describe('native config', () => {
  let cfg: Awaited<ReturnType<typeof nativeConfig>>;
  beforeAll(async () => {
    cfg = await nativeConfig();
  }, 60000);

  test('iOS: own bundle id, localgpt:// links, HTTP allowed (the app asks first), and every permission explained', () => {
    const { exp, plist } = cfg;
    expect(exp.ios?.bundleIdentifier).toBe('app.localgpt.ios');
    expect(plist.CFBundleURLTypes.flatMap((t: any) => t.CFBundleURLSchemes)).toContain('localgpt');
    expect(plist.NSAppTransportSecurity).toEqual({ NSAllowsArbitraryLoads: true });
    for (const key of [
      'NSLocalNetworkUsageDescription',
      'NSCameraUsageDescription',
      'NSMicrophoneUsageDescription',
      'NSSpeechRecognitionUsageDescription',
      'NSPhotoLibraryUsageDescription',
      'NSPhotoLibraryAddUsageDescription',
      'NSFaceIDUsageDescription',
    ]) {
      expect(plist[key]).toMatch(/localGPT/);
    }
    expect(plist.NSCameraUsageDescription).toMatch(/QR code/);
    expect(plist.UIBackgroundModes).toContain('audio');
    // iOS 27 traps at launch without the scene life cycle; Expo's scene delegate starts React Native
    expect(plist.UIApplicationSceneManifest.UISceneConfigurations.UIWindowSceneSessionRoleApplication[0].UISceneDelegateClassName).toBe('EXExpoAppSceneDelegate');
  });

  test('the SDK 57 AppDelegate hands window creation to the scene delegate, and an unknown template fails the build', () => {
    const { adoptScenes } = require('../plugins/withSceneLifecycle');
    const sdk57 = [
      'class AppDelegate: ExpoAppDelegate {',
      '    reactNativeFactory = factory',
      '',
      '#if os(iOS) || os(tvOS)',
      '    window = UIWindow(frame: UIScreen.main.bounds)',
      '    factory.startReactNative(',
      '      withModuleName: "main",',
      '      in: window,',
      '      launchOptions: launchOptions)',
      '#endif',
      '',
      '    return super.application(application, didFinishLaunchingWithOptions: launchOptions)',
    ].join('\n');
    const out = adoptScenes(sdk57);
    expect(out).toContain('class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {');
    expect(out).not.toMatch(/startReactNative|UIWindow\(frame/);
    expect(adoptScenes(out)).toBe(out);
    expect(() => adoptScenes('class AppDelegate: UIResponder {}')).toThrow(/no longer matches/);
  });

  test('Android is unchanged: package, cleartext for trusted LAN servers, and its permissions', () => {
    const { exp, manifest } = cfg;
    expect(exp.android?.package).toBe('app.localgpt.android');
    expect(manifest.application[0].$['android:usesCleartextTraffic']).toBe('true');
    const perms = manifest['uses-permission'].map((p: any) => p.$['android:name']);
    for (const p of ['RECORD_AUDIO', 'CAMERA', 'USE_BIOMETRIC', 'POST_NOTIFICATIONS', 'FOREGROUND_SERVICE_MICROPHONE']) {
      expect(perms).toContain(`android.permission.${p}`);
    }
  });
});

describe('platform capabilities', () => {
  const chosen = { voiceEngine: 'realtime', speechToSpeechUrl: 'ws://box:8095/v1/realtime' };

  function load(os: 'ios' | 'android', nativeModules: Record<string, object>) {
    let mods: { realtime: typeof import('../src/lib/realtimeAudio'); platform: typeof import('../src/lib/platform') } | undefined;
    jest.isolateModules(() => {
      jest.doMock('expo', () => ({ NativeModule: class {}, requireOptionalNativeModule: (name: string) => nativeModules[name] ?? null }));
      jest.doMock('react-native', () => ({ Platform: { OS: os, constants: { Model: 'Pixel 7' } } }));
      mods = { realtime: require('../src/lib/realtimeAudio'), platform: require('../src/lib/platform') };
    });
    return mods!;
  }

  test('iOS has no full-duplex audio module, so calls use the chat-model pipeline even when speech to speech is chosen', () => {
    const { realtime, platform } = load('ios', {});
    expect(realtime.realtimeAudio).toBeNull();
    expect(realtime.realtimeCalls(chosen)).toBe(false);
    expect(platform.deviceName()).toBe('iPhone');
    expect(platform.biometricLock).toBe('Face ID lock');
    expect(platform.phoneSettings).toBe('the Settings app');
  });

  test('Android with the module keeps speech to speech and its own wording', () => {
    const { realtime, platform } = load('android', { RealtimeAudio: {} });
    expect(realtime.realtimeCalls(chosen)).toBe(true);
    expect(realtime.realtimeCalls({ ...chosen, speechToSpeechUrl: ' ' })).toBe(false);
    expect(realtime.realtimeCalls({ ...chosen, voiceEngine: 'pipeline' })).toBe(false);
    expect(platform.deviceName()).toBe('Pixel 7');
    expect(platform.biometricLock).toBe('Fingerprint lock');
    expect(platform.phoneSettings).toBe('Android settings');
  });
});
