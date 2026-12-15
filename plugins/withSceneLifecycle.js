const { withAppDelegate, withInfoPlist } = require('expo/config-plugins');

// iOS 27 traps at launch unless the app adopts the scene life cycle. Expo SDK 57 ships the scene delegate
// (ExpoAppSceneDelegate) but its prebuild template still starts React Native from the app delegate.
// ponytail: drop this plugin once the SDK's template adopts scenes, as Expo's canary template already does.

const START = /\n#if os\(iOS\) \|\| os\(tvOS\)\n\s*window = UIWindow\(frame: UIScreen\.main\.bounds\)\n\s*factory\.startReactNative\([\s\S]*?\n#endif\n/;

function adoptScenes(src) {
  if (src.includes('ExpoReactNativeFactoryProvider')) return src;
  if (!START.test(src) || !src.includes('class AppDelegate: ExpoAppDelegate {')) {
    throw new Error('withSceneLifecycle: AppDelegate.swift no longer matches the SDK 57 template; check whether the plugin is still needed.');
  }
  return src
    .replace('class AppDelegate: ExpoAppDelegate {', 'class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {')
    .replace(START, '\n    // ExpoAppSceneDelegate creates the window and starts React Native (scene life cycle).\n');
}

module.exports = (config) => {
  config = withInfoPlist(config, (c) => {
    c.modResults.UIApplicationSceneManifest = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [{ UISceneConfigurationName: 'Default Configuration', UISceneDelegateClassName: 'EXExpoAppSceneDelegate' }],
      },
    };
    return c;
  });
  return withAppDelegate(config, (c) => {
    c.modResults.contents = adoptScenes(c.modResults.contents);
    return c;
  });
};
module.exports.adoptScenes = adoptScenes;
