import { Platform } from 'react-native';

const ios = Platform.OS === 'ios';

/** Where the user turns a permission back on. */
export const phoneSettings = ios ? 'the Settings app' : 'Android settings';
/** The biometric the lock prompts for. */
export const biometric = ios ? 'Face ID' : 'fingerprint';
export const biometricLock = ios ? 'Face ID lock' : 'Fingerprint lock';
/** The device name a gateway lists for this phone. iOS reports no model name without an extra module. */
export const deviceName = () => (ios ? 'iPhone' : String((Platform.constants as { Model?: string }).Model ?? 'Android phone'));
