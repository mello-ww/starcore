import {NativeModules, Platform} from 'react-native';
import type {WidgetsNative} from './handover';

/** The Kotlin widgets package (StarCoreWidgetsModule), or null where there is none. */
export function nativeWidgets(): WidgetsNative | null {
  const module = NativeModules.StarCoreWidgets;
  if (!module || Platform.OS !== 'android') {
    return null;
  }
  return {
    handOver: (origin, token) => module.handOver(origin, token),
    setAccent: color => module.setAccent(color),
    forget: () => module.forget(),
  };
}
