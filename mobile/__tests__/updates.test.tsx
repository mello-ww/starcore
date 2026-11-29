import AsyncStorage from '@react-native-async-storage/async-storage';
import React from 'react';
import {Linking, NativeModules, Text} from 'react-native';
import renderer, {act} from 'react-test-renderer';

import {downloadTarget, UpdateNotice, assessStatus} from '../src/components/UpdateNotice';
import {assess, parseUpdates} from '../src/platform/updates';

const {cases} = require('../../contracts/updates/cases.json');

type TestTree = ReturnType<typeof renderer.create>;

describe('assess (shared cases with Mission Control)', () => {
  cases.forEach((item: any) => {
    it(item.name, () => {
      const result = assess({app: item.app, engine: item.engine, latest: item.latest});
      expect(result.behind.map(entry => entry.id)).toEqual(item.behind);
      expect(result.ahead).toHaveLength(item.ahead);
      expect(result.signature === '').toBe(item.behind.length === 0);
    });
  });
});

const LATEST = {
  version: '0.1.1',
  prerelease: false,
  url: 'https://example.test/releases/tag/v0.1.1',
  apk_url: 'https://example.test/releases/download/v0.1.1/StarCore-0.1.1.apk',
  published: '2026-11-29T10:00:00Z',
};
const status = (overrides: any = {}) => ({
  build: {version: '0.1.0', channel: 'stable', build: 237, commit: 'abc1234', dirty: false, date: null},
  updates: {enabled: true, checked: '2026-11-29T10:00:00+00:00', latest: LATEST, error: null},
  ...overrides,
});

beforeEach(async () => {
  NativeModules.StarCoreBuildInfo = {version: '0.1.0', versionCode: 100900, channel: 'stable', commit: 'abc1234', buildNumber: '233', dirty: false, buildDate: '2026-11-29', buildType: 'release'};
  await AsyncStorage.clear();
});

afterEach(() => {
  delete NativeModules.StarCoreBuildInfo;
});

describe('parseUpdates', () => {
  it('keeps https links only and tolerates an older server', () => {
    expect(parseUpdates(undefined)).toBeNull();
    expect(parseUpdates({enabled: true, latest: {...LATEST, apk_url: 'javascript:1'}})?.latest?.apkUrl).toBeNull();
    expect(parseUpdates({enabled: true, latest: {...LATEST, url: 'http://example.test'}})?.latest).toBeNull();
  });

  it('offers the APK when there is one and the release page otherwise', () => {
    expect(downloadTarget(parseUpdates(status().updates))).toBe(LATEST.apk_url);
    expect(downloadTarget(parseUpdates({enabled: true, latest: {...LATEST, apk_url: null}}))).toBe(LATEST.url);
    expect(downloadTarget(null)).toBeNull();
  });
});

describe('assessStatus', () => {
  it('finds the app behind its server with the same version (build 233 against 237)', () => {
    const {result} = assessStatus({...status(), updates: undefined});
    expect(result.behind.map(item => item.id)).toEqual(['app-behind-server']);
  });
});

describe('UpdateNotice', () => {
  const mounted: TestTree[] = [];
  afterEach(() => act(() => mounted.splice(0).forEach(tree => tree.unmount())));

  async function render(body: any) {
    let tree!: TestTree;
    await act(async () => {
      tree = renderer.create(<UpdateNotice status={body} />);
    });
    mounted.push(tree);
    return tree;
  }
  const texts = (tree: TestTree) =>
    tree.root.findAllByType(Text).map((node: any) => ([] as unknown[]).concat(node.props.children).join(''));

  it('says what is behind and links the APK', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const tree = await render(status());
    expect(texts(tree).join(' ')).toContain('This app (0.1.0, build 233) is behind the server (0.1.0, build 237).');
    expect(texts(tree).join(' ')).toContain('Download the latest APK');
    await act(async () => {
      tree.root.find((n: any) => n.props.testID === 'update-notice-link').props.onPress();
    });
    expect(open).toHaveBeenCalledWith(LATEST.apk_url);
    open.mockRestore();
  });

  it('stays quiet when nothing is behind, and when only ahead', async () => {
    const level = status({build: {...status().build, build: 233}, updates: {enabled: true, latest: {...LATEST, version: '0.1.0'}}});
    expect((await render(level)).toJSON()).toBeNull();
    const ahead = status({build: {...status().build, build: 233}, updates: {enabled: true, latest: {...LATEST, version: '0.0.9'}}});
    expect((await render(ahead)).toJSON()).toBeNull();
  });

  it('is dismissed, and stays dismissed until something else falls behind', async () => {
    const tree = await render(status());
    await act(async () => {
      tree.root.find((n: any) => n.props.testID === 'update-notice-dismiss').props.onPress();
    });
    expect(tree.toJSON()).toBeNull();
    expect((await render(status())).toJSON()).toBeNull();
    const newer = status({updates: {enabled: true, latest: {...LATEST, version: '0.1.2'}}});
    expect((await render(newer)).toJSON()).not.toBeNull();
  });
});
