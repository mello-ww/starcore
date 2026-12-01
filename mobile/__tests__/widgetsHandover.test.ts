import {forgetWidgets, handOverToWidgets, setWidgetsAccent, type WidgetsNative} from '../src/widgets/handover';

function fakeNative(overrides: Partial<WidgetsNative> = {}): WidgetsNative & {calls: string[]} {
  const calls: string[] = [];
  return {
    calls,
    handOver: jest.fn(async (origin: string, token: string) => {
      calls.push(`handOver ${origin} ${token}`);
    }),
    setAccent: jest.fn(async (color: string) => {
      calls.push(`setAccent ${color}`);
    }),
    forget: jest.fn(async () => {
      calls.push('forget');
    }),
    ...overrides,
  };
}

describe('home screen widget hand-over', () => {
  it('hands the server and its session to the widget', async () => {
    const native = fakeNative();
    await handOverToWidgets(native, 'http://192.168.1.20:8000', 'session-token');
    expect(native.calls).toEqual(['handOver http://192.168.1.20:8000 session-token']);
  });

  it('hands nothing over without a session', async () => {
    const native = fakeNative();
    await handOverToWidgets(native, 'http://192.168.1.20:8000', null);
    await handOverToWidgets(native, '', 'session-token');
    expect(native.calls).toEqual([]);
  });

  it('forgets the server when signing out', async () => {
    const native = fakeNative();
    await forgetWidgets(native);
    expect(native.calls).toEqual(['forget']);
  });

  it('passes the accent colour on', async () => {
    const native = fakeNative();
    await setWidgetsAccent(native, '#5b95f7');
    expect(native.calls).toEqual(['setAccent #5b95f7']);
  });

  it('never throws when the widget refuses', async () => {
    const failing = fakeNative({
      handOver: jest.fn(async () => {
        throw new Error('not an http origin');
      }),
      setAccent: jest.fn(async () => {
        throw new Error('bad colour');
      }),
      forget: jest.fn(async () => {
        throw new Error('keystore');
      }),
    });
    await expect(handOverToWidgets(failing, 'http://box', 'token')).resolves.toBeUndefined();
    await expect(setWidgetsAccent(failing, '#zzz')).resolves.toBeUndefined();
    await expect(forgetWidgets(failing)).resolves.toBeUndefined();
  });

  it('does nothing where there is no home screen widget (another platform)', async () => {
    await expect(handOverToWidgets(null, 'http://box', 'token')).resolves.toBeUndefined();
    await expect(setWidgetsAccent(null, '#5b95f7')).resolves.toBeUndefined();
    await expect(forgetWidgets(null)).resolves.toBeUndefined();
  });
});
