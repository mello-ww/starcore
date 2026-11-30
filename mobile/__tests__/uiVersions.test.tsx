import React from 'react';
import {Text} from 'react-native';
import renderer, {act} from 'react-test-renderer';
import {MediaViewer} from '../src/satellites/ui/MediaGrid';
import type {BlockContext} from '../src/satellites/ui/UiBlocks';
import type {UiBlock} from '../src/satellites/ui/contract';
import type {UiPreferences} from '../src/satellites/ui/preferences';
import {VERSION_CHOICE_KEY, versionEntries} from '../src/satellites/ui/versions';
import {network} from '../src/media/native';

// the shared stand-in for the player (jest.setup.js), which also notes where it was sought
const mockSeeks: number[] = [];
jest.mock('react-native-video', () => {
  const ReactActual = require('react');
  const {View} = require('react-native');
  const Video = ReactActual.forwardRef((props: any, ref: any) => {
    ReactActual.useImperativeHandle(ref, () => ({seek: (at: number) => mockSeeks.push(at)}));
    return ReactActual.createElement(View, {testID: 'player-video', ...props});
  });
  return {__esModule: true, default: Video, Video};
});

jest.mock('react-native-safe-area-context', () => {
  const ReactActual = require('react');
  return {
    SafeAreaProvider: ({children}: {children: React.ReactNode}) => ReactActual.createElement(ReactActual.Fragment, null, children),
    useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
  };
});

// A viewer's video versions (UI contract 1.2, change 21): the pill, the sheet, what plays for a
// choice and a network, and what takes over when a source fails. What plays for each case of
// the rule itself is the shared fixture's (uiContract.test.ts).

const both = [
  {name: '720p', label: '720p', short: 720, ready: true},
  {name: '480p', label: '480p', short: 480, ready: true},
];
const block: UiBlock = {
  type: 'media-grid', items: '$.items', item: {image: 'thumbs/{$.id}', key: '$.id', kind: '$.kind'},
  viewer: {image: 'originals/{$.id}', video: 'originals/{$.id}', versions: {items: '$.versions', video: 'versions/{$.id}/{$value}'}},
};

function preferences(stored: string | null = null): UiPreferences & {set: jest.Mock} {
  let value = stored;
  return {
    peek: () => value,
    get: async () => value,
    set: jest.fn((_key: string, next: string | null) => {
      value = next;
    }),
  };
}

function context(prefs: UiPreferences): BlockContext {
  return {
    developer: false,
    providers: {},
    runAction: jest.fn(async () => true),
    readCapability: jest.fn(),
    forms: {},
    setEditing: () => {},
    mediaSource: (route: string) => ({uri: `https://server.test/${route}`}),
    load: jest.fn(),
    onNearEnd: () => () => {},
    setOverlay: jest.fn(),
    preferences: prefs,
  } as unknown as BlockContext;
}

const entry = (item: any) => ({
  item, key: item.id, index: 0, kind: item.kind, thumb: null,
  scope: {data: item, page: {}, params: {}},
});

async function open(items: any[], {metered = false as boolean | null, stored = null as string | null, viewer = block} = {}) {
  jest.spyOn(network, 'isMetered').mockResolvedValue(metered);
  const prefs = preferences(stored);
  const ctx = context(prefs);
  let tree!: ReturnType<typeof renderer.create>;
  await act(async () => {
    tree = renderer.create(
      <MediaViewer
        block={viewer}
        entries={items.map(entry) as any}
        startKey={items[0].id}
        context={ctx}
        source={(template, scope) => {
          const route = String(template).replace('{$.id}', scope.data.id).replace('{$value}', String(scope.value));
          return {uri: `https://server.test/${route}`};
        }}
        reduced
        onClose={() => {}}
      />,
    );
  });
  return {tree, prefs};
}

const player = (tree: ReturnType<typeof renderer.create>) => tree.root.findAll((node: any) => node.props.testID === 'player-video' && typeof node.type !== 'string')[0];
const playing = (tree: ReturnType<typeof renderer.create>) => player(tree)?.props.source?.uri;
const pill = (tree: ReturnType<typeof renderer.create>) => tree.root.findAll((node: any) => node.props.testID === 'viewer-version' && typeof node.type !== 'string')[0];
const choice = (tree: ReturnType<typeof renderer.create>, value: string) =>
  tree.root.findAll((node: any) => node.props.testID === `choice-${value}` && typeof node.type !== 'string')[0];
const texts = (tree: ReturnType<typeof renderer.create>) => tree.root.findAllByType(Text).map((node: any) => [node.props.children].flat().join(''));

afterEach(() => {
  jest.restoreAllMocks();
  mockSeeks.length = 0;
});

describe('a viewer with video versions (change 21)', () => {
  it('shows no pill for a video without versions, for an image, or a viewer that declares none', async () => {
    let {tree} = await open([{id: 'v1', kind: 'video', versions: []}]);
    expect(pill(tree)).toBeUndefined();
    expect(playing(tree)).toBe('https://server.test/originals/v1');
    ({tree} = await open([{id: 'p1', kind: 'image'}]));
    expect(pill(tree)).toBeUndefined();
    const plain = {...block, viewer: {image: 'originals/{$.id}', video: 'originals/{$.id}'}} as UiBlock;
    ({tree} = await open([{id: 'v1', kind: 'video', versions: both}], {viewer: plain, metered: true}));
    expect(pill(tree)).toBeUndefined();
    expect(playing(tree)).toBe('https://server.test/originals/v1');
  });

  it('plays the original on an unmetered network and names it', async () => {
    const {tree} = await open([{id: 'v1', kind: 'video', versions: both}]);
    expect(playing(tree)).toBe('https://server.test/originals/v1');
    expect(pill(tree).props.accessibilityLabel).toBe('Quality: Auto · Original');
    expect(pill(tree).props.accessibilityRole).toBe('button');
  });

  it('plays the 720p version on a metered network', async () => {
    const {tree} = await open([{id: 'v1', kind: 'video', versions: both}], {metered: true});
    expect(playing(tree)).toBe('https://server.test/versions/v1/720p');
    expect(pill(tree).props.accessibilityLabel).toBe('Quality: Auto · 720p');
  });

  it('remembers a choice and plays it', async () => {
    const {tree, prefs} = await open([{id: 'v1', kind: 'video', versions: both}]);
    await act(async () => pill(tree).props.onPress());
    expect(choice(tree, 'auto').props.accessibilityState).toEqual({selected: true, disabled: false});
    await act(async () => choice(tree, '480p').props.onPress());
    expect(prefs.set).toHaveBeenCalledWith(VERSION_CHOICE_KEY, '480p');
    expect(playing(tree)).toBe('https://server.test/versions/v1/480p');
    expect(pill(tree).props.accessibilityLabel).toBe('Quality: 480p');
    expect(choice(tree, '480p')).toBeUndefined();   // the sheet closed
  });

  it('plays a stored choice from the start', async () => {
    const {tree} = await open([{id: 'v1', kind: 'video', versions: both}], {stored: '480p'});
    expect(playing(tree)).toBe('https://server.test/versions/v1/480p');
  });

  it('offers a version being prepared as disabled', async () => {
    const preparing = [{...both[0], ready: false}, both[1]];
    const {tree} = await open([{id: 'v1', kind: 'video', versions: preparing}], {metered: true});
    expect(playing(tree)).toBe('https://server.test/versions/v1/480p');
    await act(async () => pill(tree).props.onPress());
    expect(choice(tree, '720p').props.disabled).toBe(true);
    expect(choice(tree, '720p').props.accessibilityState).toEqual({selected: false, disabled: true});
    expect(texts(tree)).toContain('720p · preparing');
    expect(versionEntries('auto', preparing).map(item => item.value)).toEqual(['auto', 'original', '720p', '480p']);
  });

  it('plays the original when a version fails', async () => {
    const {tree} = await open([{id: 'v1', kind: 'video', versions: both}], {metered: true});
    await act(async () => player(tree).props.onError({}));
    expect(playing(tree)).toBe('https://server.test/originals/v1');
    expect(pill(tree).props.accessibilityLabel).toBe('Quality: Original');
    // the original fails too: the other version, then nothing is left
    await act(async () => player(tree).props.onError({}));
    expect(playing(tree)).toBe('https://server.test/versions/v1/480p');
    await act(async () => player(tree).props.onError({}));
    expect(player(tree)).toBeUndefined();
    expect(texts(tree)).toContain("This video can't be played here.");
  });

  it('plays a version when the original fails', async () => {
    const {tree} = await open([{id: 'v1', kind: 'video', versions: both}]);
    await act(async () => player(tree).props.onError({}));
    expect(playing(tree)).toBe('https://server.test/versions/v1/720p');
    expect(pill(tree).props.accessibilityLabel).toBe('Quality: 720p');
  });

  it("says the video can't be played when it has no versions to fall back on", async () => {
    const {tree} = await open([{id: 'v1', kind: 'video', versions: []}]);
    await act(async () => player(tree).props.onError({}));
    expect(player(tree)).toBeUndefined();
    expect(texts(tree)).toContain("This video can't be played here.");
  });

  it('goes on playing after a switch made while the video was stalled or being sought', async () => {
    const {tree} = await open([{id: 'v1', kind: 'video', versions: both}]);
    await act(async () => {
      player(tree).props.onProgress({currentTime: 12});
      // the connection can't keep up: the player waits, which it reports as not playing
      player(tree).props.onBuffer({isBuffering: true});
      player(tree).props.onPlaybackStateChanged({isPlaying: false});
    });
    await act(async () => pill(tree).props.onPress());
    await act(async () => choice(tree, '480p').props.onPress());
    expect(playing(tree)).toBe('https://server.test/versions/v1/480p');
    expect(player(tree).props.paused).toBe(false);
    // a seek is not a pause either
    await act(async () => {
      player(tree).props.onBuffer({isBuffering: false});
      player(tree).props.onPlaybackStateChanged({isPlaying: false, isSeeking: true});
    });
    await act(async () => pill(tree).props.onPress());
    await act(async () => choice(tree, '720p').props.onPress());
    expect(player(tree).props.paused).toBe(false);
  });

  it('keeps the position and the pause across a switch', async () => {
    const {tree} = await open([{id: 'v1', kind: 'video', versions: both}]);
    await act(async () => {
      player(tree).props.onProgress({currentTime: 42});
      player(tree).props.onPlaybackStateChanged({isPlaying: false});
    });
    await act(async () => pill(tree).props.onPress());
    await act(async () => choice(tree, '720p').props.onPress());
    expect(playing(tree)).toBe('https://server.test/versions/v1/720p');
    expect(player(tree).props.paused).toBe(true);
    expect(mockSeeks).toEqual([]);
    await act(async () => player(tree).props.onLoad({duration: 100}));
    expect(mockSeeks).toEqual([42]);
  });
});
