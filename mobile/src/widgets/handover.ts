/**
 * The home screen widget (the Kotlin widgets package) reads the server on its own, in the
 * background, with a device credential of its own: limited to the home screen widgets, it
 * reads their endpoint and their declared sources, nothing else (docs/reference/android-widgets.md).
 * Signed in, the app asks the server for one when the widget holds none for this server (or
 * the one it held was refused), and hands it over with the server's origin; signing out
 * revokes it and the widget forgets everything, as it does, unrevoked, when its server is
 * removed from the app. The accent colour is passed on when it changes. None of this may ever break the app: every call swallows its errors.
 */
export interface WidgetsNative {
  /** The phone's name, as the server lists the credential ("<manufacturer> <model>"). */
  deviceName: string;
  /** No credential held for this origin, or the last read with it was refused. */
  needsCredential(origin: string): Promise<boolean>;
  handOver(origin: string, token: string, sessionId: string | null): Promise<void>;
  /** The server already has as many devices as it allows: the widget says so. */
  full(origin: string): Promise<void>;
  setAccent(color: string): Promise<void>;
  /**
   * Forgets the server at `origin` and everything read from it, when that is the one the widget
   * reads (whatever it reads, for null): the session id of the credential it held, to revoke,
   * or null. A widget that reads another server keeps it and answers null.
   */
  forget(origin: string | null): Promise<string | null>;
}

/** What these calls need of the app's StarCoreClient (its signed-in session). */
export interface WidgetsClient {
  post(path: string, body: unknown): Promise<{status: number; body?: any}>;
}

const DEVICES = '/api/auth/devices';
const REVOKE = '/api/auth/sessions/revoke';
export const WIDGETS_CREDENTIAL = 'android-widgets';

export async function connectWidgets(
  native: WidgetsNative | null,
  client: WidgetsClient,
  origin: string,
): Promise<void> {
  if (!native || !origin) {
    return;
  }
  try {
    if (!(await native.needsCredential(origin))) {
      return;
    }
    const {status, body} = await client.post(DEVICES, {
      capability: WIDGETS_CREDENTIAL,
      device_name: native.deviceName,
    });
    if (status === 409) {
      await native.full(origin);
      return;
    }
    if (status < 200 || status >= 300 || typeof body?.token !== 'string') {
      return;
    }
    await native.handOver(origin, body.token, typeof body.session_id === 'string' ? body.session_id : null);
  } catch {
    // the server unreachable or the widget refusing: the next time the app is open asks again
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

/**
 * The widget stops reading the server at `origin`: signing out of it (its credential is revoked
 * with `client`, that server's session, while it still can) or removing it from the app (no
 * session to revoke with: the credential stays in the server's device list).
 */
export async function forgetWidgets(
  native: WidgetsNative | null,
  client?: WidgetsClient,
  origin?: string,
): Promise<void> {
  if (!native) {
    return;
  }
  try {
    const sessionId = await native.forget(origin || null);
    if (sessionId && client) {
      await client.post(REVOKE, {session_id: sessionId});
    }
  } catch {
    // signing out goes on whatever happens here; the credential can be revoked from its list
  }
}
