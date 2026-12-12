import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {Switch, Text} from 'react-native';
import type {CleanupList, CleanupNative, CleanupResult} from '../src/cleanup/native';
import type {SyncNative, SyncState} from '../src/sync/native';
import {bytes} from '../src/media/format';

// The app's clean-up of the phone's backed-up media (client capability device.media-cleanup):
// the screen over fakes of the Kotlin cleanup and sync modules. What may be deleted is decided
// in Kotlin (CleanupRulesTest); here, what the screen asks for and what it says.

jest.mock('../src/auth/AuthContext', () => ({useAuth: jest.fn()}));
jest.mock('../src/servers/ServersContext', () => ({useServers: jest.fn()}));
let mockSync: SyncNative | null = null;
let mockCleanup: CleanupNative | null = null;
jest.mock('../src/sync/native', () => ({nativeSync: () => mockSync}));
jest.mock('../src/cleanup/native', () => ({nativeCleanup: () => mockCleanup}));

import {useAuth} from '../src/auth/AuthContext';
import {useServers} from '../src/servers/ServersContext';
import {MediaCleanupScreen} from '../src/cleanup/MediaCleanupScreen';
import {describeRules} from '../src/cleanup/setup';
import {forgetSync} from '../src/sync/setup';

const BACKUP = {
  satellite: 'Gallery',
  version: 1,
  enabled: true,
  operations: {status: 'backup/status', check: 'backup/check', upload: 'backup/upload', held: 'backup/held'},
};
const RULES_PROVIDER = {
  satellite: 'Tidy',
  version: 1,
  enabled: true,
  operations: {rules: 'rules', report: 'report', history: 'history'},
};
const RULES = {kinds: ['video'], min_bytes: 104857600, keep_days: 30};

const SET_UP = {configured: true, access: 'full', network: 'unmetered', plugged: false, batteryLow: false} as SyncState;
const NOT_SET_UP = {...SET_UP, configured: false} as SyncState;

const GB = 1024 ** 3;
const LIST: CleanupList = {
  access: 'full',
  positions: true,
  rules: {kinds: ['video'], minBytes: 104857600, keepDays: 30},
  items: [
    {id: '7', name: 'Holiday.mp4', folder: 'Camera', kind: 'video', size: 3 * GB, taken: 1_700_000_000},
    {id: '3', name: 'Concert.mp4', folder: 'Camera', kind: 'video', size: 2 * GB, taken: 1_690_000_000},
    {id: '9', name: 'Party.mp4', folder: 'Chats', kind: 'video', size: GB, taken: 1_680_000_000},
  ],
  count: 3,
  bytes: 6 * GB,
};
const DELETED: CleanupResult = {deleted: 2, bytes: 5 * GB, changed: 0, notHeld: 0, cancelled: false};

function fakeSync(state: SyncState): SyncNative {
  return {deviceName: 'Phone', sdk: 34, state: jest.fn().mockResolvedValue(state), forget: jest.fn().mockResolvedValue(null)} as any;
}

function fakeCleanup(overrides: Partial<CleanupNative> = {}): CleanupNative {
  return {
    canDelete: true,
    maxDelete: 500,
    candidates: jest.fn().mockResolvedValue(LIST),
    thumbnail: jest.fn().mockResolvedValue(null),
    clearThumbnails: jest.fn().mockResolvedValue(undefined),
    delete: jest.fn().mockResolvedValue(DELETED),
    enableReport: jest.fn().mockResolvedValue({enabled: true, sentAt: 0}),
    disableReport: jest.fn().mockResolvedValue('session-9'),
    reportState: jest.fn().mockResolvedValue({enabled: false, sentAt: 0}),
    ...overrides,
  };
}

describe('the rules, in words', () => {
  it('says what is listed', () => {
    expect(describeRules({kinds: ['video'], minBytes: 104857600, keepDays: 30})).toBe('Videos over 100 MB, older than 30 days');
    expect(describeRules({kinds: ['video', 'image'], minBytes: 1048576, keepDays: 0})).toBe('Photos and videos over 1 MB');
    expect(describeRules({kinds: ['image'], minBytes: 1610612736, keepDays: 1})).toBe('Photos over 1.5 GB, older than 1 day');
  });
});

describe('the clean-up screen', () => {
  let tree: ReturnType<typeof renderer.create> | null = null;
  const navigate = jest.fn();
  let focus: (() => void) | null = null;
  const addListener = jest.fn((event: string, callback: () => void) => {
    if (event === 'focus') {
      focus = callback;
    }
    return () => {};
  });

  afterEach(() => {
    act(() => tree?.unmount());
    tree = null;
    mockSync = null;
    mockCleanup = null;
    navigate.mockReset();
    focus = null;
    jest.restoreAllMocks();
  });

  async function open({
    cleanup = fakeCleanup(),
    sync = fakeSync(SET_UP),
    backup = [BACKUP],
    providers = [RULES_PROVIDER],
    baseUrl = 'https://home.example',
    rules = RULES,
  }: {
    cleanup?: CleanupNative | null;
    sync?: SyncNative | null;
    backup?: any[];
    providers?: any[];
    baseUrl?: string;
    rules?: unknown;
  } = {}) {
    mockCleanup = cleanup;
    mockSync = sync;
    const client = {
      get: jest.fn(async (path: string) =>
        path === '/api/catalog'
          ? {status: 200, body: {capabilities: {'media.sync': backup, 'media.cleanup': providers}}}
          : {status: 200, body: rules},
      ),
      post: jest.fn().mockResolvedValue({status: 200, body: {token: 't0k', session_id: 'session-9'}}),
    };
    (useAuth as jest.Mock).mockReturnValue({client});
    (useServers as jest.Mock).mockReturnValue({activeServer: {id: 's1', name: 'Home', baseUrl}});
    await act(async () => {
      tree = renderer.create(
        <MediaCleanupScreen route={{params: {satellite: 'Tidy', capability: 'media.cleanup'}}} navigation={{navigate, addListener}} />,
      );
    });
    await act(async () => {});
    return client;
  }

  const byId = (id: string) =>
    tree!.root.findAll(
      (node: any) => node.props.testID === id && typeof node.type !== 'string' && node.parent?.props?.testID !== id,
    );
  const press = async (id: string) => {
    await act(async () => {
      await byId(id)[0].props.onPress();
    });
  };
  const switchOf = (id: string) => tree!.root.findAll((node: any) => node.type === Switch && node.props.testID === id)[0];
  const text = () =>
    tree!.root
      .findAllByType(Text)
      .map((node: any) => [].concat(node.props.children).join(''))
      .join(' | ');

  it('says to set up the backup first', async () => {
    const cleanup = fakeCleanup();
    await open({cleanup, sync: fakeSync(NOT_SET_UP)});
    expect(text()).toContain('Set up the phone backup first');
    expect(cleanup.candidates).not.toHaveBeenCalled();
    expect(byId('cleanup-delete')).toHaveLength(0);
    await press('cleanup-open-backup');
    expect(navigate).toHaveBeenCalledWith('MediaSync', {capability: 'media.sync'});
    // a summary goes to the backup's own server: nothing to turn on before there is one
    expect(switchOf('cleanup-report')).toBeUndefined();
  });

  it('reads everything again when the person comes back to it', async () => {
    const sync = fakeSync(NOT_SET_UP);
    const cleanup = fakeCleanup();
    await open({cleanup, sync});
    expect(cleanup.candidates).not.toHaveBeenCalled();
    // they set the backup up on the screen it sent them to, and came back
    (sync.state as jest.Mock).mockResolvedValue(SET_UP);
    await act(async () => focus?.());
    await act(async () => {});
    expect(cleanup.candidates).toHaveBeenCalledTimes(1);
    expect(byId('cleanup-item')).toHaveLength(3);
    expect(byId('cleanup-blocked')).toHaveLength(0);
  });

  it('offers no list when the server has no held', async () => {
    const cleanup = fakeCleanup();
    const operations = {status: 'backup/status', check: 'backup/check', upload: 'backup/upload'};
    await open({cleanup, backup: [{...BACKUP, operations}]});
    expect(text()).toContain("This server can't confirm what it holds. Update it to free up space.");
    expect(cleanup.candidates).not.toHaveBeenCalled();
    expect(byId('cleanup-delete')).toHaveLength(0);
  });

  it('lists the candidates largest first with nothing ticked', async () => {
    const cleanup = fakeCleanup();
    const client = await open({cleanup});
    expect(client.get).toHaveBeenCalledWith('/api/satellites/Tidy/rules');
    expect(cleanup.candidates).toHaveBeenCalledWith('s1', RULES);
    expect(text()).toContain('Videos over 100 MB, older than 30 days');
    const rows = byId('cleanup-item');
    expect(rows.map((row: any) => row.props.accessibilityLabel)).toEqual(['Holiday.mp4', 'Concert.mp4', 'Party.mp4']);
    expect(rows.every((row: any) => row.props.accessibilityState.checked === false)).toBe(true);
    expect(byId('cleanup-delete')[0].props.disabled).toBe(true);
    expect(text()).toContain('Nothing ticked');
  });

  it('deletes only what is ticked, through held', async () => {
    const cleanup = fakeCleanup();
    await open({cleanup});
    await act(async () => byId('cleanup-item')[0].props.onPress());
    await act(async () => byId('cleanup-item')[2].props.onPress());
    expect(text()).toContain(`2 ticked, ${bytes(4 * GB)}`);
    expect(byId('cleanup-delete')[0].props.disabled).toBe(false);
    await press('cleanup-delete');
    expect(cleanup.delete).toHaveBeenCalledTimes(1);
    expect(cleanup.delete).toHaveBeenCalledWith('s1', ['7', '9'], 'backup/held');
    // the list is read again, and nothing stays ticked
    expect(cleanup.candidates).toHaveBeenCalledTimes(2);
    expect(byId('cleanup-item').every((row: any) => row.props.accessibilityState.checked === false)).toBe(true);
  });

  it('ticks all, up to what one confirmation deletes', async () => {
    const cleanup = fakeCleanup({maxDelete: 2});
    await open({cleanup});
    await press('cleanup-tick-all');
    expect(byId('cleanup-item').map((row: any) => row.props.accessibilityState.checked)).toEqual([true, true, false]);
    // one more is not taken
    await act(async () => byId('cleanup-item')[2].props.onPress());
    expect(byId('cleanup-item')[2].props.accessibilityState.checked).toBe(false);
    expect(text()).toContain('Up to 2 at a time');
    await press('cleanup-untick-all');
    expect(text()).toContain('Nothing ticked');
  });

  it('says what was freed and what was skipped', async () => {
    const result = {deleted: 8, bytes: 12.4e9, changed: 1, notHeld: 3, cancelled: false};
    await open({cleanup: fakeCleanup({delete: jest.fn().mockResolvedValue(result)})});
    await act(async () => byId('cleanup-item')[0].props.onPress());
    await press('cleanup-delete');
    expect(text()).toContain(`Freed ${bytes(12.4e9)} (8 files).`);
    expect(text()).toContain('3 skipped: not on the server any more.');
    expect(text()).toContain('1 skipped: changed since it was backed up.');
  });

  it('says nothing after a refused confirmation', async () => {
    const result = {deleted: 0, bytes: 0, changed: 0, notHeld: 0, cancelled: true};
    await open({cleanup: fakeCleanup({delete: jest.fn().mockResolvedValue(result)})});
    await act(async () => byId('cleanup-item')[0].props.onPress());
    await press('cleanup-delete');
    expect(byId('cleanup-result')).toHaveLength(0);
    expect(text()).not.toContain('Freed');
    // what was ticked stays ticked: nothing changed
    expect(byId('cleanup-item')[0].props.accessibilityState.checked).toBe(true);
  });

  it('says nothing was deleted when the server could not be asked', async () => {
    const refused = Object.assign(new Error('the server could not say what it holds'), {code: 'server'});
    await open({cleanup: fakeCleanup({delete: jest.fn().mockRejectedValue(refused)})});
    await act(async () => byId('cleanup-item')[0].props.onPress());
    await press('cleanup-delete');
    expect(text()).toContain("The server couldn't be asked. Nothing was deleted.");
    expect(text()).not.toContain('Freed');
  });

  it('hides Delete below Android 11', async () => {
    await open({cleanup: fakeCleanup({canDelete: false})});
    expect(byId('cleanup-delete')).toHaveLength(0);
    expect(text()).toContain('Deleting needs Android 11.');
    expect(byId('cleanup-item')).toHaveLength(3);
  });

  it('warns when the server is reached over plain HTTP', async () => {
    // what is deleted rests on the server's answer, which anyone on the network could forge
    await open({baseUrl: 'http://192.0.2.10:8090'});
    expect(byId('cleanup-http')).toHaveLength(1);
    expect(text()).toContain("its answer about what it holds can't be trusted on a network you don't control");
    act(() => tree?.unmount());
    await open();
    expect(byId('cleanup-http')).toHaveLength(0);
  });

  it("says when the server's copies may lack where they were taken", async () => {
    // without the permission to read positions, what was backed up has none: deleting the
    // phone's copy would lose it
    await open({cleanup: fakeCleanup({candidates: jest.fn().mockResolvedValue({...LIST, positions: false})})});
    expect(byId('cleanup-positions')).toHaveLength(1);
    expect(text()).toContain("isn't allowed to read where your photos and videos were taken");
    act(() => tree?.unmount());
    await open();
    expect(byId('cleanup-positions')).toHaveLength(0);
  });

  it('asks for no list on rules that are not rules', async () => {
    for (const answer of [null, [], 'video', 7]) {
      const cleanup = fakeCleanup();
      await open({cleanup, rules: answer});
      expect(cleanup.candidates).not.toHaveBeenCalled();
      expect(text()).toContain("This server's clean-up rules can't be read.");
      expect(byId('cleanup-delete')).toHaveLength(0);
      act(() => tree?.unmount());
      tree = null;
    }
  });

  it('says when nothing matches the rules', async () => {
    await open({cleanup: fakeCleanup({candidates: jest.fn().mockResolvedValue({...LIST, items: [], count: 0, bytes: 0})})});
    expect(text()).toContain('Nothing to free up under these rules.');
  });

  it('creates a media.cleanup credential when the summary is turned on', async () => {
    const cleanup = fakeCleanup();
    const client = await open({cleanup});
    expect(text()).toContain('Send a storage summary to the server');
    expect(text()).toContain('Sizes and folder names, never file names.');
    expect(switchOf('cleanup-report').props.value).toBe(false);
    await act(async () => {
      await switchOf('cleanup-report').props.onValueChange(true);
    });
    expect(client.post).toHaveBeenCalledWith('/api/auth/devices', {capability: 'media.cleanup', device_name: 'Phone'});
    expect(cleanup.enableReport).toHaveBeenCalledWith('s1', {
      satellite: 'Tidy',
      routes: {rules: 'rules', report: 'report'},
      token: 't0k',
      sessionId: 'session-9',
    });
    expect(switchOf('cleanup-report').props.value).toBe(true);
  });

  it('leaves no credential behind when the phone cannot keep it', async () => {
    const cleanup = fakeCleanup({enableReport: jest.fn().mockRejectedValue(new Error('no backup on this phone'))});
    const client = await open({cleanup});
    await act(async () => {
      await switchOf('cleanup-report').props.onValueChange(true);
    });
    expect(client.post).toHaveBeenCalledWith('/api/auth/devices', {capability: 'media.cleanup', device_name: 'Phone'});
    expect(client.post).toHaveBeenCalledWith('/api/auth/sessions/revoke', {session_id: 'session-9'});
    expect(switchOf('cleanup-report').props.value).toBe(false);
    expect(text()).toContain('no backup on this phone');
  });

  it('revokes it when turned off', async () => {
    const cleanup = fakeCleanup({reportState: jest.fn().mockResolvedValue({enabled: true, sentAt: 5})});
    const client = await open({cleanup});
    expect(switchOf('cleanup-report').props.value).toBe(true);
    await act(async () => {
      await switchOf('cleanup-report').props.onValueChange(false);
    });
    expect(cleanup.disableReport).toHaveBeenCalledWith('s1');
    expect(client.post).toHaveBeenCalledWith('/api/auth/sessions/revoke', {session_id: 'session-9'});
    expect(switchOf('cleanup-report').props.value).toBe(false);
  });

  it('forgets its pictures when it closes', async () => {
    const cleanup = fakeCleanup();
    await open({cleanup});
    act(() => tree?.unmount());
    tree = null;
    expect(cleanup.clearThumbnails).toHaveBeenCalled();
  });
});

describe('signing out', () => {
  afterEach(() => {
    mockCleanup = null;
  });

  it("revokes the summary's credential with the backup's", async () => {
    mockCleanup = fakeCleanup();
    const sync = fakeSync(SET_UP);
    (sync.forget as jest.Mock).mockResolvedValue('session-1');
    const client = {post: jest.fn().mockResolvedValue({status: 200, body: {}})} as any;
    await forgetSync(sync, 's1', client);
    expect(mockCleanup.disableReport).toHaveBeenCalledWith('s1');
    expect(client.post).toHaveBeenCalledWith('/api/auth/sessions/revoke', {session_id: 'session-9'});
    expect(client.post).toHaveBeenCalledWith('/api/auth/sessions/revoke', {session_id: 'session-1'});
  });
});
