import './backgroundRuntime';

import { NativeModule, requireOptionalNativeModule } from 'expo';

declare class CallNotificationModule extends NativeModule<{ onEndCall(): void }> {
  /** shows the ongoing call notification, or updates its text; needs RECORD_AUDIO granted */
  start(title: string, text: string): void;
  stop(): void;
}

/** Android's ongoing "in a call" notification (modules/call-notification). Null where it isn't built in (iOS, Expo Go, tests). */
export const callNotification = requireOptionalNativeModule<CallNotificationModule>('CallNotification');
