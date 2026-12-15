import { AppRegistry, Platform } from 'react-native';

// Native services own the lifetime of this task and finish it on destruction. Keeping a headless
// task active lets React Native's timer manager run while the activity is paused; this task never
// starts another turn, records audio, or retries a request.
if (Platform.OS === 'android') {
  AppRegistry.registerHeadlessTask('localGPTBackgroundWork', () => () => new Promise<void>(() => {}));
}
