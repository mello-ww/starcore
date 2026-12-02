import {NativeModules, Platform} from 'react-native';
import type {WidgetsNative} from './handover';

/** The Kotlin widgets package (StarCoreWidgetsModule), or null where there is none. */
export function nativeWidgets(): WidgetsNative | null {
  const module = NativeModules.StarCoreWidgets;
  if (!module || Platform.OS !== 'android') {
    return null;
  }
  return {
    deviceName: typeof module.deviceName === 'string' ? module.deviceName : 'Android phone',
    needsCredential: origin => module.needsCredential(origin),
    handOver: (origin, token, sessionId) => module.handOver(origin, token, sessionId),
    full: origin => module.full(origin),
    setAccent: color => module.setAccent(color),
    forget: origin => module.forget(origin),
  };
}
