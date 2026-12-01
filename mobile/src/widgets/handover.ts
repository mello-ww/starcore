/**
 * The home screen widget (the Kotlin widgets package) reads the server on its own, in the
 * background: the app hands it the active server's origin and session when signed in, the
 * accent colour when it changes, and makes it forget everything when signing out. None of
 * this may ever break the app: every call swallows its errors.
 */
export interface WidgetsNative {
  handOver(origin: string, token: string): Promise<void>;
  setAccent(color: string): Promise<void>;
  forget(): Promise<void>;
}

export async function handOverToWidgets(native: WidgetsNative | null, origin: string, token: string | null): Promise<void> {
  if (!native || !origin || !token) {
    return;
  }
  try {
    await native.handOver(origin, token);
  } catch {
    // an origin the widget refuses (not plain http(s)) leaves it signed out
  }
}

export async function setWidgetsAccent(native: WidgetsNative | null, color: string): Promise<void> {
  if (!native) {
    return;
  }
  try {
    await native.setAccent(color);
  } catch {
    // the widget keeps the colour it had
  }
}

export async function forgetWidgets(native: WidgetsNative | null): Promise<void> {
  if (!native) {
    return;
  }
  try {
    await native.forget();
  } catch {
    // signing out goes on whatever happens here
  }
}
