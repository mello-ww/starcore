import {connectWidgets, forgetWidgets, setWidgetsAccent, type WidgetsNative} from '../src/widgets/handover';

const ORIGIN = 'http://192.168.1.20:8000';

function fakeNative(overrides: Partial<WidgetsNative> = {}): WidgetsNative & {calls: string[]} {
  const calls: string[] = [];
  return {
    calls,
    deviceName: 'Test Phone',
    needsCredential: jest.fn(async (origin: string) => {
      calls.push(`needsCredential ${origin}`);
      return true;
    }),
    handOver: jest.fn(async (origin: string, token: string, sessionId: string | null) => {
      calls.push(`handOver ${origin} ${token} ${sessionId}`);
    }),
    full: jest.fn(async (origin: string) => {
      calls.push(`full ${origin}`);
    }),
    setAccent: jest.fn(async (color: string) => {
      calls.push(`setAccent ${color}`);
    }),
    forget: jest.fn(async (origin: string | null) => {
      calls.push(`forget ${origin}`);
      return 'widget-session';
    }),
    ...overrides,
  };
}

function fakeClient(answer: {status: number; body?: any} | Error) {
  const posts: Array<[string, unknown]> = [];
  return {
    posts,
    post: jest.fn(async (path: string, body: unknown) => {
      posts.push([path, body]);
      if (answer instanceof Error) {
        throw answer;
      }
      return {status: answer.status, body: answer.body};
    }),
  };
}

describe('home screen widget credential', () => {
  it('asks for a widget credential and hands it over', async () => {
    const native = fakeNative();
    const client = fakeClient({status: 200, body: {token: 'widget-token', session_id: 'widget-session'}});
    await connectWidgets(native, client, ORIGIN);
    expect(client.posts).toEqual([
      ['/api/auth/devices', {capability: 'android-widgets', device_name: 'Test Phone'}],
    ]);
    expect(native.calls).toEqual([
      `needsCredential ${ORIGIN}`,
      `handOver ${ORIGIN} widget-token widget-session`,
    ]);
  });

  it('asks nothing when the widget already holds one', async () => {
    const native = fakeNative({needsCredential: jest.fn(async () => false)});
    const client = fakeClient({status: 200, body: {token: 'x'}});
    await connectWidgets(native, client, ORIGIN);
    expect(client.posts).toEqual([]);
    expect(native.handOver).not.toHaveBeenCalled();
  });

  it('a full server is told to the widget', async () => {
    const native = fakeNative();
    await connectWidgets(native, fakeClient({status: 409, body: {error: 'too many devices'}}), ORIGIN);
    expect(native.calls).toEqual([`needsCredential ${ORIGIN}`, `full ${ORIGIN}`]);
  });

  it('a refused request leaves the widget as it is', async () => {
    for (const answer of [{status: 400, body: {}}, {status: 200, body: {}}, new Error('offline')]) {
      const native = fakeNative();
      await expect(connectWidgets(native, fakeClient(answer), ORIGIN)).resolves.toBeUndefined();
      expect(native.handOver).not.toHaveBeenCalled();
      expect(native.full).not.toHaveBeenCalled();
    }
  });

  it('forgetting revokes the credential the widget held', async () => {
    const native = fakeNative();
    const client = fakeClient({status: 200, body: {}});
    await forgetWidgets(native, client, ORIGIN);
    expect(native.calls).toEqual([`forget ${ORIGIN}`]);
    expect(client.posts).toEqual([['/api/auth/sessions/revoke', {session_id: 'widget-session'}]]);
  });

  it('forgetting one server leaves the widget alone when it reads another', async () => {
    // the widget answers null for a server it does not read: nothing is revoked here
    const native = fakeNative({forget: jest.fn(async () => null)});
    const client = fakeClient({status: 200, body: {}});
    await forgetWidgets(native, client, 'http://other:8000');
    expect(native.forget).toHaveBeenCalledWith('http://other:8000');
    expect(client.posts).toEqual([]);
  });

  it('a server removed from the app is forgotten without a session to revoke with', async () => {
    const native = fakeNative();
    await expect(forgetWidgets(native, undefined, ORIGIN)).resolves.toBeUndefined();
    expect(native.calls).toEqual([`forget ${ORIGIN}`]);
  });

  it('forgetting with nothing held revokes nothing', async () => {
    const native = fakeNative({forget: jest.fn(async () => null)});
    const client = fakeClient({status: 200, body: {}});
    await forgetWidgets(native, client);
    expect(client.posts).toEqual([]);
  });

  it('passes the accent colour on', async () => {
    const native = fakeNative();
    await setWidgetsAccent(native, '#5b95f7');
    expect(native.calls).toEqual(['setAccent #5b95f7']);
  });

  it('never throws when the widget or the server fails', async () => {
    const failing = fakeNative({
      needsCredential: jest.fn(async () => {
        throw new Error('keystore');
      }),
      setAccent: jest.fn(async () => {
        throw new Error('bad colour');
      }),
      forget: jest.fn(async () => {
        throw new Error('keystore');
      }),
    });
    const client = fakeClient(new Error('offline'));
    await expect(connectWidgets(failing, client, 'http://box')).resolves.toBeUndefined();
    await expect(setWidgetsAccent(failing, '#zzz')).resolves.toBeUndefined();
    await expect(forgetWidgets(failing, client)).resolves.toBeUndefined();
  });

  it('does nothing where there is no home screen widget (another platform)', async () => {
    const client = fakeClient({status: 200, body: {token: 'x'}});
    await expect(connectWidgets(null, client, ORIGIN)).resolves.toBeUndefined();
    await expect(setWidgetsAccent(null, '#5b95f7')).resolves.toBeUndefined();
    await expect(forgetWidgets(null, client)).resolves.toBeUndefined();
    expect(client.posts).toEqual([]);
  });
});
