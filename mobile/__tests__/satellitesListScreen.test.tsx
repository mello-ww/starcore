import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {Text} from 'react-native';
import {SatellitesListScreen} from '../src/screens/SatellitesListScreen';

// Factory-mocked (not auto-mocked) so requiring this module never pulls in
// its real platform/biometrics or platform/secureStorage imports, which
// Jest (unlike Metro) can't resolve for a bare, unsuffixed import - see
// src/platform/README.md.
jest.mock('../src/auth/AuthContext', () => ({useAuth: jest.fn()}));
jest.mock('../src/servers/ServersContext', () => ({useServers: jest.fn()}));
jest.mock('../src/developer/DeveloperModeContext', () => ({useDeveloperMode: jest.fn(() => ({enabled: false}))}));
jest.mock('../src/satellites/cache');
jest.mock('../src/files', () => ({canUploadFiles: jest.fn(() => false), pickFiles: jest.fn(), uploadFile: jest.fn()}));
jest.mock('../src/satellites/api', () => {
  const list = jest.fn();
  return {SatellitesApi: jest.fn().mockImplementation(() => ({list})), __mocks: {list}};
});

import {Alert} from 'react-native';
import {useAuth} from '../src/auth/AuthContext';
import {useServers} from '../src/servers/ServersContext';
import {canUploadFiles, pickFiles, uploadFile} from '../src/files';
import {getCachedSatellites, setCachedSatellites} from '../src/satellites/cache';
const {__mocks} = jest.requireMock('../src/satellites/api') as {__mocks: {list: jest.Mock}};

const navigation = {navigate: jest.fn(), addListener: jest.fn(() => () => {})} as any;
const route = {} as any;

const satelliteA = {
  name: 'status', version: '1', author: 'a', description: 'System status', icon: null,
  type: 'native' as const, enabled: true, status: 'running' as const, configurable: false,
};
const satelliteB = {
  name: 'docker', version: '1', author: 'a', description: 'Container control', icon: null,
  type: 'link' as const, enabled: true, status: 'stopped' as const, configurable: true,
};

/**
 * Covers requirement 2 (satellite system): the Satellites tab fetches from
 * the currently active server's /api/satellites, shows loading/cached/error
 * states, and lets satellites without an interface be seen but not opened.
 */
describe('SatellitesListScreen', () => {
  beforeEach(() => {
    __mocks.list.mockReset();
    (getCachedSatellites as jest.Mock).mockReset().mockResolvedValue(null);
    (setCachedSatellites as jest.Mock).mockReset().mockResolvedValue(undefined);
    (useAuth as jest.Mock).mockReturnValue({client: {}});
    (useServers as jest.Mock).mockReturnValue({activeServer: {id: 'srv-1', name: 'Home'}});
    navigation.navigate.mockReset();
  });

  function texts(tree: ReturnType<typeof renderer.create>) {
    return tree.root.findAllByType(Text).map((node: any) => node.props.children).flat().filter(Boolean);
  }

  it('renders the satellites the active server reports', async () => {
    __mocks.list.mockResolvedValue([satelliteA, satelliteB]);
    let tree!: ReturnType<typeof renderer.create>;
    await act(async () => {
      tree = renderer.create(<SatellitesListScreen navigation={navigation} route={route} />);
    });

    expect(texts(tree)).toEqual(expect.arrayContaining(['status', 'docker']));
    expect(setCachedSatellites).toHaveBeenCalledWith('srv-1', [satelliteA, satelliteB]);
  });

  it('does not list a satellite that lives inside another (the Locked Folder, in Photos)', async () => {
    const lockedFolder = {...satelliteB, name: 'LockedFolder', section_of: 'Music'};
    __mocks.list.mockResolvedValue([satelliteA, lockedFolder]);
    let tree!: ReturnType<typeof renderer.create>;
    await act(async () => {
      tree = renderer.create(<SatellitesListScreen navigation={navigation} route={route} />);
    });

    expect(texts(tree)).toContain('status');
    expect(texts(tree)).not.toContain('LockedFolder');
  });

  it('marks a satellite with no interface as such and does not navigate on tap', async () => {
    __mocks.list.mockResolvedValue([satelliteB]);
    let tree!: ReturnType<typeof renderer.create>;
    await act(async () => {
      tree = renderer.create(<SatellitesListScreen navigation={navigation} route={route} />);
    });

    expect(texts(tree)).toEqual(expect.arrayContaining(['No mobile interface yet']));
    const pressable = tree.root.findByProps({disabled: true});
    expect(pressable).toBeTruthy();
  });

  it('opens a Satellite that only ships a ui.json in the generic renderer, with its own icon', async () => {
    const notes = {
      ...satelliteB, name: 'Notes', icon_name: 'file-text',
      ui: {contract: 'starcore.ui/1.0', revision: 'abc123', error: null},
    };
    __mocks.list.mockResolvedValue([notes]);
    let tree!: ReturnType<typeof renderer.create>;
    await act(async () => {
      tree = renderer.create(<SatellitesListScreen navigation={navigation} route={route} />);
    });

    expect(texts(tree)).not.toContain('No mobile interface yet');
    expect(tree.root.findAll((node: any) => node.props.name === 'file-text').length).toBeGreaterThan(0);
    act(() => tree.root.findByProps({disabled: false}).props.onPress());
    expect(navigation.navigate).toHaveBeenCalledWith('SatelliteUi', {name: 'Notes', revision: 'abc123'});
  });

  it('does not open a ui.json the Engine refused', async () => {
    const broken = {...satelliteB, name: 'Broken', ui: {contract: null, revision: null, error: 'ui.json is invalid'}};
    __mocks.list.mockResolvedValue([broken]);
    let tree!: ReturnType<typeof renderer.create>;
    await act(async () => {
      tree = renderer.create(<SatellitesListScreen navigation={navigation} route={route} />);
    });

    expect(texts(tree)).toContain('No mobile interface yet');
  });

  it('marks an add-on and warns that its code is not verified', async () => {
    __mocks.list.mockResolvedValue([{...satelliteB, origin: 'addon'}]);
    let tree!: ReturnType<typeof renderer.create>;
    await act(async () => {
      tree = renderer.create(<SatellitesListScreen navigation={navigation} route={route} />);
    });

    expect(texts(tree)).toContain('Add-on');
    expect(texts(tree).join(' ')).toMatch(/not verified by StarCore/);
    // the card's label replaces what TalkBack would read from its children
    const labels: string[] = tree.root
      .findAll((node: {props: Record<string, unknown>}) => typeof node.props.accessibilityLabel === 'string')
      .map((node: {props: Record<string, unknown>}) => node.props.accessibilityLabel as string);
    expect(labels.some((label: string) => /add-on, code not verified/.test(label))).toBe(true);
  });

  it('shows neither the pill nor the warning for an official satellite', async () => {
    __mocks.list.mockResolvedValue([{...satelliteA, origin: 'official'}, satelliteB]);
    let tree!: ReturnType<typeof renderer.create>;
    await act(async () => {
      tree = renderer.create(<SatellitesListScreen navigation={navigation} route={route} />);
    });

    expect(texts(tree)).not.toContain('Add-on');
    expect(texts(tree).join(' ')).not.toMatch(/not verified/);
  });

  it('shows no Install add-on button where files cannot be sent', async () => {
    __mocks.list.mockResolvedValue([satelliteA]);
    let tree!: ReturnType<typeof renderer.create>;
    await act(async () => {
      tree = renderer.create(<SatellitesListScreen navigation={navigation} route={route} />);
    });

    expect(texts(tree)).not.toContain('Install add-on');
  });

  it('sends a picked zip after the warning, with the session, and says what comes next', async () => {
    __mocks.list.mockResolvedValue([satelliteA]);
    (useAuth as jest.Mock).mockReturnValue({client: {}, state: {status: 'signed-in', session: {token: 'tok'}}});
    (useServers as jest.Mock).mockReturnValue({activeServer: {id: 'srv-1', name: 'Home', baseUrl: 'http://h'}});
    (canUploadFiles as jest.Mock).mockReturnValue(true);
    (pickFiles as jest.Mock).mockResolvedValue([{uri: 'content://x', name: 'organizer.zip', size: 10}]);
    (uploadFile as jest.Mock).mockResolvedValue({
      status: 200,
      payload: {name: 'Organizer', version: '1.0.0', type: 'link', folder: 'organizer', update: false},
    });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_title, message, buttons) => {
      expect(message).toMatch(/not verified by StarCore/);
      buttons?.find(button => button.text === 'Install')?.onPress?.();
    });
    let tree!: ReturnType<typeof renderer.create>;
    await act(async () => {
      tree = renderer.create(<SatellitesListScreen navigation={navigation} route={route} />);
    });

    const button = tree.root.find((node: {props: Record<string, unknown>}) => node.props.accessibilityLabel === 'Install add-on');
    await act(async () => {
      await (button.props.onPress as () => Promise<void>)();
    });

    expect(alert).toHaveBeenCalled();
    expect(uploadFile).toHaveBeenCalledWith(
      {uri: 'content://x', name: 'organizer.zip', size: 10},
      {uri: 'http://h/api/catalog/addons?name=organizer.zip', headers: {Authorization: 'Bearer tok'}},
    );
    expect(texts(tree)).toContain('Organizer 1.0.0 (link add-on) is ready. Restart StarCore to install it.');
    alert.mockRestore();
    (canUploadFiles as jest.Mock).mockReturnValue(false);
  });

  it('shows an error when the server cannot be reached and nothing is cached', async () => {
    __mocks.list.mockRejectedValue(new Error('Could not reach StarCore.'));
    let tree!: ReturnType<typeof renderer.create>;
    await act(async () => {
      tree = renderer.create(<SatellitesListScreen navigation={navigation} route={route} />);
    });

    expect(texts(tree)).toEqual(expect.arrayContaining(['Could not reach StarCore.']));
  });

  it('falls back to the cached list, marked as such, when the server is unreachable', async () => {
    (getCachedSatellites as jest.Mock).mockResolvedValue([satelliteA]);
    __mocks.list.mockRejectedValue(new Error('network error'));
    let tree!: ReturnType<typeof renderer.create>;
    await act(async () => {
      tree = renderer.create(<SatellitesListScreen navigation={navigation} route={route} />);
    });

    expect(texts(tree)).toEqual(expect.arrayContaining(['status', 'Showing cached data - offline']));
  });

  it('shows an empty state when the server reports no satellites', async () => {
    __mocks.list.mockResolvedValue([]);
    let tree!: ReturnType<typeof renderer.create>;
    await act(async () => {
      tree = renderer.create(<SatellitesListScreen navigation={navigation} route={route} />);
    });

    expect(texts(tree)).toEqual(expect.arrayContaining(['No Satellites are loaded on this server.']));
  });

  it('reads and writes the cache under the active server\'s own id', async () => {
    __mocks.list.mockResolvedValue([satelliteA]);
    await act(async () => {
      renderer.create(<SatellitesListScreen navigation={navigation} route={route} />);
    });

    expect(getCachedSatellites).toHaveBeenCalledWith('srv-1');
    expect(setCachedSatellites).toHaveBeenCalledWith('srv-1', [satelliteA]);
  });
});
