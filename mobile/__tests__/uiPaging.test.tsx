import React from 'react';
import {Dimensions, FlatList, Pressable, Text} from 'react-native';
import renderer, {act} from 'react-test-renderer';
import {UiBlocks, type BlockContext} from '../src/satellites/ui/UiBlocks';
import {gridColumns, VirtualMediaGrid, useMediaGrid, type MediaGridModel} from '../src/satellites/ui/MediaGrid';
import {boundsOf, viewportValue} from '../src/satellites/ui/MapBlock';
import type {UiBlock} from '../src/satellites/ui/contract';

// paging (a media-grid's `more`) and viewport maps (UI contract 1.2)
jest.mock('react-native-maps', () => {
  const ReactActual = require('react');
  const {View} = require('react-native');
  const MapView = ReactActual.forwardRef(({children, ...props}: any, ref: any) => {
    ReactActual.useImperativeHandle(ref, () => ({animateToRegion: jest.fn()}));
    return ReactActual.createElement(View, {...props, testID: 'map-view'}, children);
  });
  const Marker = ({children, ...props}: any) => ReactActual.createElement(View, props, children);
  return {__esModule: true, default: MapView, Marker};
});

function context(load: jest.Mock, overrides: Partial<BlockContext> = {}): BlockContext & {nearEnd: () => void} {
  const listeners = new Set<() => void>();
  return {
    developer: false,
    providers: {},
    runAction: jest.fn(async () => true),
    readCapability: jest.fn(),
    forms: {},
    setEditing: () => {},
    mediaSource: route => ({uri: `https://server.test/${route}`}),
    load,
    onNearEnd: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setOverlay: jest.fn(),
    nearEnd: () => listeners.forEach(listener => listener()),
    ...overrides,
  };
}

const grid: UiBlock = {
  type: 'media-grid', items: '$.items', item: {image: 'thumbs/{$.id}', key: '$.id'},
  more: {route: 'items?limit=2&cursor={$value}', cursor: '$.next'},
  selection: {actions: [{label: 'Delete', action: {route: 'delete/{$.id}', then: 'refresh'}}]},
};
const page = (ids: string[], next: string | null) => ({items: ids.map(id => ({id})), next});
const tiles = (tree: ReturnType<typeof renderer.create>) =>
  tree.root
    .findAll((node: any) => node.type === Pressable && String(node.props.testID ?? '').startsWith('media-tile-'))
    .map((node: any) => node.props.testID.replace('media-tile-', ''));

function mount(data: any, ctx: BlockContext, block = grid) {
  let tree!: ReturnType<typeof renderer.create>;
  act(() => {
    tree = renderer.create(<UiBlocks blocks={[block]} scope={{data, page: data, params: {}}} context={ctx} />);
  });
  return tree;
}

describe('a paged media-grid', () => {
  it('loads the next page through its cursor, without repeating an item, until the end', async () => {
    const load = jest.fn().mockResolvedValueOnce(page(['b', 'c', 'd'], 'k2')).mockResolvedValueOnce(page(['e'], null));
    const ctx = context(load);
    const tree = mount(page(['a', 'b'], 'k1'), ctx);
    expect(tiles(tree)).toEqual(['a', 'b']);
    await act(async () => ctx.nearEnd());
    expect(load).toHaveBeenCalledWith('items?limit=2&cursor=k1');
    expect(tiles(tree)).toEqual(['a', 'b', 'c', 'd']);
    await act(async () => ctx.nearEnd());
    expect(load).toHaveBeenLastCalledWith('items?limit=2&cursor=k2');
    expect(tiles(tree)).toEqual(['a', 'b', 'c', 'd', 'e']);
    await act(async () => ctx.nearEnd());
    expect(load).toHaveBeenCalledTimes(2); // the end: no cursor left
  });

  it('drops a page that arrives after the data changed', async () => {
    let finish!: (value: any) => void;
    const load = jest.fn(() => new Promise(resolve => (finish = resolve)));
    const ctx = context(load);
    const first = page(['a'], 'k1');
    let tree!: ReturnType<typeof renderer.create>;
    act(() => {
      tree = renderer.create(<UiBlocks blocks={[grid]} scope={{data: first, page: first, params: {}}} context={ctx} />);
    });
    await act(async () => ctx.nearEnd());
    const fresh = page(['x', 'y'], null); // another filter, say: new page data
    act(() => tree.update(<UiBlocks blocks={[grid]} scope={{data: fresh, page: fresh, params: {}}} context={ctx} />));
    await act(async () => finish(page(['stale'], null)));
    expect(tiles(tree)).toEqual(['x', 'y']);
  });

  it('says when a page fails, and tries again', async () => {
    const load = jest.fn().mockRejectedValueOnce(new Error('Server busy')).mockResolvedValueOnce(page(['b'], null));
    const ctx = context(load);
    const tree = mount(page(['a'], 'k1'), ctx);
    await act(async () => ctx.nearEnd());
    expect(tree.root.findAllByType(Text).map((node: any) => node.props.children)).toContain('Server busy');
    const retry = tree.root.find((node: any) => node.type === Pressable && node.props.accessibilityLabel === 'Try again');
    await act(async () => retry.props.onPress());
    expect(tiles(tree)).toEqual(['a', 'b']);
  });

  it('keeps a selection across pages, and runs on items of every page', async () => {
    const load = jest.fn().mockResolvedValueOnce(page(['b'], null));
    const ctx = context(load);
    const tree = mount(page(['a'], 'k1'), ctx);
    const press = (key: string) =>
      tree.root.find((node: any) => node.type === Pressable && node.props.testID === `media-tile-${key}`);
    act(() => press('a').props.onLongPress());
    await act(async () => ctx.nearEnd());
    act(() => press('b').props.onPress());
    const bar = (ctx.setOverlay as jest.Mock).mock.calls.filter(call => call[0]).pop()[0];
    let overlay!: ReturnType<typeof renderer.create>;
    act(() => {
      overlay = renderer.create(bar);
    });
    expect(overlay.root.findAllByType(Text).map((node: any) => node.props.children)).toContain('2 selected');
    const remove = overlay.root.find((node: any) => node.props.accessibilityLabel === 'Delete' && node.props.onPress);
    await act(async () => remove.props.onPress());
    expect((ctx.runAction as jest.Mock).mock.calls.map(call => call[1].data.id)).toEqual(['a', 'b']);
  });

  it('as a page’s main content, it is a virtualized list that loads at its end', async () => {
    const load = jest.fn().mockResolvedValueOnce(page(['c'], null));
    const ctx = context(load);
    const data = page(['a', 'b'], 'k1');
    let tree!: ReturnType<typeof renderer.create>;
    await act(async () => {
      tree = renderer.create(
        <VirtualMediaGrid block={grid} scope={{data, page: data, params: {}}} context={ctx} header={<Text>Above</Text>} />,
      );
    });
    const list = tree.root.find((node: any) => node.props.testID === 'media-grid-list' && node.props.getItemLayout);
    expect(list.props.removeClippedSubviews).toBe(true);
    expect(list.props.getItemLayout(null, 0).length).toBeGreaterThan(0);
    await act(async () => list.props.onEndReached());
    expect(tiles(tree)).toEqual(['a', 'b', 'c']);
    expect(tree.root.findAllByType(Text).map((node: any) => node.props.children)).toContain('Above');
  });
});

// ---------- the page before, and a jump (change 20) ----------

const photos: UiBlock = {
  type: 'media-grid', items: '$.items', item: {image: 'thumbs/{$.id}', key: '$.id'},
  more: {route: 'items?cursor={$value}', cursor: '$.next', previous: '$.previous'},
  viewer: {image: 'full/{$.id}'},
  selection: {actions: [{label: 'Delete', action: {route: 'delete/{$.id}', then: 'refresh'}}]},
};
const run = (ids: string[], next: string | null, previous: string | null) => ({items: ids.map(id => ({id})), next, previous});
const tick = () => act(async () => new Promise<void>(resolve => setTimeout(resolve, 0)));

/** A provider answering by cursor; `hold(cursor)` keeps that cursor's answer until `release`. */
function byCursor(answers: Record<string, any>) {
  const held = new Map<string, () => void>();
  const waiting = new Set<string>();
  const load = jest.fn((route: string) => {
    const cursor = decodeURIComponent(route.split('cursor=')[1]);
    const entry = answers[cursor];
    const answer = Array.isArray(entry) ? entry.shift() : entry;
    const settle = () => (answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer));
    if (waiting.has(cursor)) {
      waiting.delete(cursor);
      return new Promise(resolve => held.set(cursor, () => resolve(settle())));
    }
    return settle();
  });
  return {load, hold: (cursor: string) => waiting.add(cursor), release: (cursor: string) => held.get(cursor)!()};
}

/** The grid's model, drawn as its rows and viewer, for the tests to drive. */
function probe(data: any, ctx: BlockContext, block = photos) {
  const latest: {model: MediaGridModel | null} = {model: null};
  function Probe({scope}: {scope: any}) {
    const model = useMediaGrid(block, scope, ctx);
    latest.model = model;
    return (
      <>
        {model.rows.map(model.renderRow)}
        {model.foot}
        {model.viewer}
      </>
    );
  }
  let tree!: ReturnType<typeof renderer.create>;
  act(() => {
    tree = renderer.create(<Probe scope={{data, page: data, params: {}}} />);
  });
  return {
    tree,
    model: () => latest.model!,
    refresh: (fresh: any) => act(() => tree.update(<Probe scope={{data: fresh, page: fresh, params: {}}} />)),
  };
}

describe('a media-grid with a page before', () => {
  it('loads the page before its first item, and puts it before', async () => {
    const server = byCursor({b: run(['a', 'b'], 'c', null)});
    const grid = probe(run(['c', 'd'], null, 'b'), context(server.load));
    expect(grid.model().hasPrevious).toBe(true);
    expect(grid.model().origin).toBeNull();
    await act(async () => grid.model().loadPrevious());
    expect(server.load).toHaveBeenCalledWith('items?cursor=b');
    expect(tiles(grid.tree)).toEqual(['a', 'b', 'c', 'd']);
    expect(grid.model().hasPrevious).toBe(false);
    expect(grid.model().loadingPrevious).toBe(false);
    expect(grid.model().origin).toBeNull();
  });

  it('a page before that brings nothing new ends the loading before', async () => {
    const server = byCursor({x: run(['c'], 'c', 'x')});
    const grid = probe(run(['c', 'd'], null, 'x'), context(server.load));
    await act(async () => grid.model().loadPrevious());
    expect(grid.model().hasPrevious).toBe(false);
    await act(async () => grid.model().loadPrevious());
    expect(server.load).toHaveBeenCalledTimes(1);
    expect(tiles(grid.tree)).toEqual(['c', 'd']);
  });

  it('a jump replaces what the grid holds with the page at a cursor', async () => {
    const server = byCursor({m: run(['m1', 'm2'], 'm2', '<m'), m2: run(['n1'], null, '<n1')});
    const grid = probe(run(['a', 'b'], 'b', null), context(server.load));
    await act(async () => grid.model().jumpTo('m'));
    expect(tiles(grid.tree)).toEqual(['m1', 'm2']);
    expect(grid.model().hasPrevious).toBe(true);
    expect(grid.model().origin).toBe('m');
    await act(async () => grid.model().loadMore());
    expect(server.load).toHaveBeenLastCalledWith('items?cursor=m2');
    expect(tiles(grid.tree)).toEqual(['m1', 'm2', 'n1']);
    await act(async () => grid.model().jumpTo(null));
    expect(tiles(grid.tree)).toEqual(['a', 'b']);
    expect(grid.model().origin).toBeNull();
  });

  it('of two jumps, only the last one’s page is shown', async () => {
    const server = byCursor({m: run(['m1'], null, '<m'), n: run(['n1'], null, '<n')});
    server.hold('m');
    const grid = probe(run(['a'], 'a', null), context(server.load));
    act(() => grid.model().jumpTo('m'));
    await act(async () => grid.model().jumpTo('n'));
    await act(async () => server.release('m'));
    expect(tiles(grid.tree)).toEqual(['n1']);
    expect(grid.model().origin).toBe('n');
  });

  it('a selection made before a jump still runs on its items', async () => {
    const server = byCursor({m: run(['m1'], null, '<m')});
    const ctx = context(server.load);
    const grid = probe(run(['a', 'b'], 'b', null), ctx);
    const press = (key: string) =>
      grid.tree.root.find((node: any) => node.type === Pressable && node.props.testID === `media-tile-${key}`);
    act(() => press('a').props.onLongPress());
    act(() => press('b').props.onPress());
    await act(async () => grid.model().jumpTo('m'));
    expect(tiles(grid.tree)).toEqual(['m1']);
    const bar = (ctx.setOverlay as jest.Mock).mock.calls.filter(call => call[0]).pop()[0];
    let overlay!: ReturnType<typeof renderer.create>;
    act(() => {
      overlay = renderer.create(bar);
    });
    expect(overlay.root.findAllByType(Text).map((node: any) => node.props.children)).toContain('2 selected');
    const remove = overlay.root.find((node: any) => node.props.accessibilityLabel === 'Delete' && node.props.onPress);
    await act(async () => remove.props.onPress());
    expect((ctx.runAction as jest.Mock).mock.calls.map(call => call[1].data.id)).toEqual(['a', 'b']);
  });

  it('after a refresh the grid reloads the page of the item at the top and the pages after it, and shows the next item when it is gone', async () => {
    const server = byCursor({
      m: [run(['m1', 'm2'], 'm2', '<m'), run(['m2'], 'm2', '<m')],
      m2: [run(['n1', 'n2'], null, '<n1'), run(['n1', 'n2'], null, '<n1')],
    });
    const grid = probe(run(['a'], 'a', null), context(server.load));
    await act(async () => grid.model().jumpTo('m'));
    await act(async () => grid.model().loadMore());
    act(() => grid.model().mark('m1'));
    grid.refresh(run(['a'], 'a', null));
    expect(tiles(grid.tree)).toEqual(['m1', 'm2', 'n1', 'n2']); // nothing moves while it loads
    await tick();
    await tick();
    expect(server.load.mock.calls.map(call => call[0])).toEqual(['items?cursor=m', 'items?cursor=m2', 'items?cursor=m', 'items?cursor=m2']);
    expect(tiles(grid.tree)).toEqual(['m2', 'n1', 'n2']);
    expect(grid.model().anchor?.key).toBe('m2');
  });

  it('after a refresh on the first page, the grid comes back to the item at the top, not to the very top', async () => {
    const server = byCursor({b: [run(['b1', 'b2'], null, 'a2'), run(['b1', 'b2'], null, 'a2')]});
    const grid = probe(run(['a1', 'a2', 'a3'], 'b', null), context(server.load));
    await act(async () => grid.model().loadMore());
    act(() => grid.model().mark('a3'));
    grid.refresh(run(['a1', 'a3'], 'b', null));
    await tick();
    await tick();
    expect(tiles(grid.tree)).toEqual(['a1', 'a3', 'b1', 'b2']);
    expect(grid.model().anchor?.key).toBe('a3');
  });

  it('after a refresh on a page put above a jump, the grid comes back to the item at the top', async () => {
    const server = byCursor({
      m: [run(['m1', 'm2'], null, '<m1'), run(['m1', 'm2'], null, '<m1')],
      '<m1': [run(['a1', 'a2', 'a3'], 'm', null), run(['a1', 'a3'], 'm', null)],
    });
    const grid = probe(run(['a1'], 'a1', null), context(server.load));
    await act(async () => grid.model().jumpTo('m'));
    await act(async () => grid.model().loadPrevious());
    expect(tiles(grid.tree)).toEqual(['a1', 'a2', 'a3', 'm1', 'm2']);
    act(() => grid.model().mark('a3'));
    grid.refresh(run(['a1', 'a3'], 'm', null));
    await tick();
    await tick();
    expect(tiles(grid.tree)).toEqual(['a1', 'a3', 'm1', 'm2']);
    expect(grid.model().anchor?.key).toBe('a3');
  });

  it("a refresh after a jump with no row marked loads the run's first page again, not the collection's start", async () => {
    const server = byCursor({m: [run(['m1', 'm2'], null, '<m'), run(['m1', 'm2'], null, '<m')]});
    const grid = probe(run(['a'], 'a', null), context(server.load));
    act(() => grid.model().mark('a'));
    await act(async () => grid.model().jumpTo('m'));
    grid.refresh(run(['a'], 'a', null));
    expect(tiles(grid.tree)).toEqual(['m1', 'm2']); // nothing moves while it loads
    await tick();
    await tick();
    expect(server.load.mock.calls.map(call => call[0])).toEqual(['items?cursor=m', 'items?cursor=m']);
    expect(tiles(grid.tree)).toEqual(['m1', 'm2']);
    expect(grid.model().anchor?.key).toBe('m1');
  });

  it("a refresh after a jump whose marked row is no longer held loads the run's first page again", async () => {
    const server = byCursor({m: [run(['m1', 'm2'], null, '<m'), run(['m1', 'm2'], null, '<m')]});
    const grid = probe(run(['a'], 'a', null), context(server.load));
    await act(async () => grid.model().jumpTo('m'));
    act(() => grid.model().mark('gone'));
    grid.refresh(run(['a'], 'a', null));
    await tick();
    await tick();
    expect(server.load.mock.calls.map(call => call[0])).toEqual(['items?cursor=m', 'items?cursor=m']);
    expect(tiles(grid.tree)).toEqual(['m1', 'm2']);
  });

  it('a scroll event from before a page was put above does not load another page before', async () => {
    const above = Array.from({length: 12}, (_, at) => `a${at + 1}`);
    const server = byCursor({b: run(above, 'c', 'a'), a: run(['z'], 'a1', null)});
    const data = run(['c', 'd'], null, 'b');
    let tree!: ReturnType<typeof renderer.create>;
    await act(async () => {
      tree = renderer.create(<VirtualMediaGrid block={photos} scope={{data, page: data, params: {}}} context={context(server.load)} />);
    });
    const list = () => tree.root.find((node: any) => node.props.testID === 'media-grid-list' && node.props.getItemLayout);
    const end = () => {
      const rows = list().props.data;
      const last = list().props.getItemLayout(null, rows.length - 1);
      return last.offset + last.length;
    };
    const scroll = (height: number) =>
      list().props.onScroll({nativeEvent: {contentOffset: {y: 0}, layoutMeasurement: {height: 100}, contentSize: {height}}});
    const before = end();
    await act(async () => scroll(before));
    await tick();
    expect(server.load.mock.calls.map(call => call[0])).toEqual(['items?cursor=b']);
    expect(end()).toBeGreaterThan(before);
    // the list still reports the content it had before the page was put above
    await act(async () => scroll(before));
    await tick();
    expect(server.load.mock.calls.map(call => call[0])).toEqual(['items?cursor=b']);
    await act(async () => scroll(end()));
    await tick();
    expect(server.load.mock.calls.map(call => call[0])).toEqual(['items?cursor=b', 'items?cursor=a']);
    act(() => tree.unmount());
  });

  it("keeps the rows on screen in place as a page is put above, by the first of them and not by the header, which does not move", async () => {
    const above = Array.from({length: 12}, (_, at) => `a${at + 1}`);
    const server = byCursor({b: run(above, 'c', null)});
    server.hold('b');
    const data = run(['c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'], null, 'b');
    let tree!: ReturnType<typeof renderer.create>;
    await act(async () => {
      tree = renderer.create(<VirtualMediaGrid block={photos} scope={{data, page: data, params: {}}} context={context(server.load)} />);
    });
    const list = () => tree.root.find((node: any) => node.props.testID === 'media-grid-list' && node.props.getItemLayout);
    // the list's first child is its header
    expect(list().props.maintainVisibleContentPosition).toEqual({minIndexForVisible: 1});
    // Android drops a scroll that comes within the throttle of the one before (not delays it): the
    // list's own shift as rows are put above would go unheard, and the list, waiting for it, would
    // not draw the rows at the next scroll (a jump's)
    expect(list().props.scrollEventThrottle).toBeLessThanOrEqual(16);
    act(() => list().props.onScroll({nativeEvent: {contentOffset: {y: 30}, layoutMeasurement: {height: 100}, contentSize: {height: 2000}}}));
    await tick();
    expect(server.load).toHaveBeenCalledWith('items?cursor=b');
    // on its way, its spinner floats over the list: nothing above the rows grows
    expect(React.Children.toArray(list().props.ListHeaderComponent.props.children).map((child: any) => child.props?.testID)).not.toContain('media-grid-loading-before');
    expect(tree.root.findAll((node: any) => node.props.testID === 'media-grid-loading-before').length).toBeGreaterThan(0);
    await act(async () => server.release('b'));
    await tick();
    act(() => tree.unmount());
  });

  it('keeps the item at the top on a new width with as many columns (a turn with a chosen size)', async () => {
    const window = Dimensions.get('window');
    const wider = window.width + 10;
    // the same columns at both widths: only the tiles' size changes
    expect(gridColumns(Math.min(wider - 32, 1200), 'medium')).toBe(gridColumns(Math.min(window.width - 32, 1200), 'medium'));
    const ids = Array.from({length: 60}, (_, at) => `p${at}`);
    const data = run(ids, null, null);
    let tree!: ReturnType<typeof renderer.create>;
    await act(async () => {
      tree = renderer.create(<VirtualMediaGrid block={photos} scope={{data, page: data, params: {}}} context={context(jest.fn())} />);
    });
    const list = () => tree.root.find((node: any) => node.props.testID === 'media-grid-list' && node.props.getItemLayout);
    const rowOf = (key: string) => list().props.data.findIndex((row: any) => row.kind === 'tiles' && row.entries.some((entry: any) => entry.key === key));
    const top = list().props.data[5].entries[0].key;
    const y = list().props.getItemLayout(null, 5).offset;
    act(() => list().props.onScroll({nativeEvent: {contentOffset: {y}, layoutMeasurement: {height: 400}, contentSize: {height: 10000}}}));
    const spy = jest.spyOn(FlatList.prototype, 'scrollToOffset');
    try {
      act(() => Dimensions.set({window: {...window, width: wider}}));
      const rows = list().props.data;
      const last = list().props.getItemLayout(null, rows.length - 1);
      act(() => list().props.onContentSizeChange(wider, last.offset + last.length));
      const at = list().props.getItemLayout(null, rowOf(top)).offset;
      expect(at).not.toBe(y);
      expect(spy).toHaveBeenCalledWith({offset: at, animated: false});
    } finally {
      spy.mockRestore();
      act(() => Dimensions.set({window}));
      act(() => tree.unmount());
    }
  });

  it('a page put above leaves the rows already laid as they were (natural rows)', async () => {
    const natural: UiBlock = {...photos, shape: 'natural', item: {...(photos as any).item, ratio: '$.r'}};
    const ratios = [1.33, 0.75, 1.78, 0.56, 1.5, 1, 0.67, 2, 1.33, 0.75, 1.2, 0.8, 1.6, 1.1];
    const page = (prefix: string, count: number, next: string | null, previous: string | null) => ({
      items: Array.from({length: count}, (_, at) => ({id: `${prefix}${at}`, r: ratios[(at * 5 + prefix.length) % ratios.length]})),
      next, previous,
    });
    const server = byCursor({b: page('a', 9, 'c', 'z'), z: page('zz', 7, 'b', null)});
    const grid = probe(page('c', 14, null, 'b'), context(server.load), natural);
    const laid = () => grid.model().rows.filter(row => row.kind === 'tiles').map(row => [row.entries.map(entry => entry.key).join(' '), row.height, row.widths?.join(' ')]);
    const before = laid();
    await act(async () => grid.model().loadPrevious());
    const once = laid();
    expect(once.slice(-before.length)).toEqual(before);
    await act(async () => grid.model().loadPrevious());
    // more above: only the short row at the top of what was put above may change
    expect(laid().slice(-(once.length - 1))).toEqual(once.slice(1));
  });

  it('the viewer, on the first item, moves into the page before', async () => {
    const server = byCursor({b: run(['a', 'b'], 'c', null)});
    const grid = probe(run(['c', 'd'], null, 'b'), context(server.load));
    const tile = grid.tree.root.find((node: any) => node.type === Pressable && node.props.testID === 'media-tile-c');
    await act(async () => tile.props.onPress());
    await tick();
    expect(server.load).toHaveBeenCalledWith('items?cursor=b');
    const pages = grid.tree.root.findAll((node: any) => node.type === FlatList && node.props.horizontal)[0];
    expect(pages.props.data.map((entry: any) => entry.key)).toEqual(['a', 'b', 'c', 'd']);
    expect(grid.tree.root.findAllByType(Text).map((node: any) => [node.props.children].flat().join(''))).toContain('3 of 4');
  });
});

// ---------- the timeline bar (change 20) ----------

const dated: UiBlock = {
  type: 'media-grid', items: '$.items', item: {image: 'thumbs/{$.id}', key: '$.id', group: '$.stop'},
  more: {route: 'items?cursor={$value}', cursor: '$.next', previous: '$.previous'},
  timeline: {stops: '$.timeline', at: '$.stop'},
};
const timeline = [
  {label: 'A', cursor: null, mark: null},
  {label: 'B', cursor: 'cb', mark: null},
  {label: 'C', cursor: 'cc', mark: null},
];
const datedPage = (items: Array<[string, string]>, previous: string | null) => ({
  items: items.map(([id, stop]) => ({id, stop})), next: null, previous, timeline,
});

async function mountDated(ctx: BlockContext) {
  const data = datedPage([['a1', 'A'], ['a2', 'A'], ['b1', 'B']], null);
  let tree!: ReturnType<typeof renderer.create>;
  await act(async () => {
    tree = renderer.create(<VirtualMediaGrid block={dated} scope={{data, page: data, params: {}}} context={ctx} />);
  });
  const list = () => tree.root.find((node: any) => node.props.testID === 'media-grid-list' && node.props.getItemLayout);
  const bar = () => tree.root.find((node: any) => node.props.accessibilityRole === 'adjustable' && node.props.onLayout);
  return {tree, list, bar};
}

describe('a media-grid with a timeline', () => {
  it('a grid with a timeline shows the bar at the stop of its top item', async () => {
    const {tree, list, bar} = await mountDated(context(jest.fn()));
    expect(bar().props.accessibilityValue.text).toBe('A');
    expect(list().props.showsVerticalScrollIndicator).toBe(false);
    const rows = list().props.data;
    const b = rows.findIndex((row: any) => row.kind === 'tiles' && row.entries[0].key === 'b1');
    const y = list().props.getItemLayout(null, b).offset;
    act(() => list().props.onScroll({nativeEvent: {contentOffset: {y}, layoutMeasurement: {height: 100}, contentSize: {height: 10000}}}));
    expect(bar().props.accessibilityValue.text).toBe('B');
    act(() => tree.unmount());
  });

  it('a jump scrolls to its item once the list reports the size of the rows it now holds, not a size from before', async () => {
    const server = byCursor({cc: datedPage([['c1', 'C'], ['c2', 'C']], '<c')});
    const {tree, list, bar} = await mountDated(context(server.load));
    const spy = jest.spyOn(FlatList.prototype, 'scrollToOffset');
    try {
      act(() => bar().props.onLayout({nativeEvent: {layout: {x: 0, y: 0, width: 32, height: 90}}}));
      act(() => bar().props.onResponderGrant({nativeEvent: {locationY: 85}}));
      await act(async () => bar().props.onResponderRelease({nativeEvent: {locationY: 85}}));
      await tick();
      const rows = list().props.data;
      const last = list().props.getItemLayout(null, rows.length - 1);
      act(() => list().props.onContentSizeChange(400, 10000));
      expect(spy).not.toHaveBeenCalled();
      act(() => list().props.onContentSizeChange(400, last.offset + last.length + 60));
      expect(spy).toHaveBeenCalledWith({offset: 0, animated: false});
    } finally {
      spy.mockRestore();
      act(() => tree.unmount());
    }
  });

  it("reads the rows below the list's top padding and the space under its header", async () => {
    const data = datedPage([['a1', 'A'], ['a2', 'A'], ['b1', 'B']], null);
    let tree!: ReturnType<typeof renderer.create>;
    await act(async () => {
      tree = renderer.create(
        <VirtualMediaGrid block={dated} scope={{data, page: data, params: {}}} context={context(jest.fn())} contentContainerStyle={{padding: 16}} />,
      );
    });
    const list = () => tree.root.find((node: any) => node.props.testID === 'media-grid-list' && node.props.getItemLayout);
    const bar = () => tree.root.find((node: any) => node.props.accessibilityRole === 'adjustable' && node.props.onLayout);
    act(() => list().props.ListHeaderComponent.props.onLayout({nativeEvent: {layout: {x: 0, y: 0, width: 300, height: 100}}}));
    const rows = list().props.data;
    const b = list().props.getItemLayout(null, rows.findIndex((row: any) => row.kind === 'tiles' && row.entries[0].key === 'b1')).offset;
    const scroll = (y: number) =>
      act(() => list().props.onScroll({nativeEvent: {contentOffset: {y}, layoutMeasurement: {height: 100}, contentSize: {height: 10000}}}));
    scroll(16 + 100 + b - 40 - 4); // the last row of A, above the heading of B
    expect(bar().props.accessibilityValue.text).toBe('A');
    scroll(16 + 100 + b);
    expect(bar().props.accessibilityValue.text).toBe('B');
    act(() => tree.unmount());
  });

  it('seeking a stop that is not loaded jumps to its cursor on release, and not before', async () => {
    const server = byCursor({cc: datedPage([['c1', 'C']], '<c')});
    const {tree, bar} = await mountDated(context(server.load));
    act(() => bar().props.onLayout({nativeEvent: {layout: {x: 0, y: 0, width: 32, height: 90}}}));
    act(() => bar().props.onResponderGrant({nativeEvent: {locationY: 80}}));
    act(() => bar().props.onResponderMove({nativeEvent: {locationY: 85}}));
    expect(server.load).not.toHaveBeenCalled();
    expect(bar().props.accessibilityValue.text).toBe('C');
    await act(async () => bar().props.onResponderRelease({nativeEvent: {locationY: 85}}));
    expect(server.load.mock.calls.map(call => call[0])).toEqual(['items?cursor=cc']);
    await tick();
    const rows = tree.root.find((node: any) => node.props.testID === 'media-grid-list' && node.props.getItemLayout).props.data;
    expect(rows.map((row: any) => (row.kind === 'tiles' ? row.entries.map((entry: any) => entry.key) : row.label))).toEqual(['C', ['c1']]);
    act(() => tree.unmount());
  });
});

describe('a viewport map', () => {
  const block: UiBlock = {
    type: 'map', items: '$.items', bounds: '$.bounds',
    item: {lat: '$.lat', lon: '$.lon', key: '$.id', count: '$.count', bounds: '$.area'},
    viewport: {route: 'located?bbox={$value.bbox}&zoom={$value.zoom}'},
  };

  it('loads what is on screen and draws the provider’s clusters with their counts', async () => {
    const load = jest.fn().mockResolvedValue({
      items: [
        {id: 'cluster', lat: 48.85, lon: 2.35, count: 40, area: [48.8, 2.3, 48.9, 2.4]},
        {id: 'one', lat: 45.76, lon: 4.83, count: 1},
      ],
    });
    let tree!: ReturnType<typeof renderer.create>;
    const data = {items: [], bounds: [45, 2, 49, 5]};
    await act(async () => {
      tree = renderer.create(<UiBlocks blocks={[block]} scope={{data, page: data, params: {}}} context={context(load)} />);
    });
    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0][0]).toMatch(/^located\?bbox=4[0-9.]+%2C[0-9.]+%2C[0-9.]+%2C[0-9.]+&zoom=\d+$/);
    const markers = tree.root.findAll((node: any) => node.type?.name === 'Marker').map((node: any) => node.props.testID).sort();
    expect(markers).toEqual(['map-marker-1', 'map-marker-40']);
  });

  it('says what it says when nothing has a location', async () => {
    const data = {items: [], bounds: null};
    let tree!: ReturnType<typeof renderer.create>;
    await act(async () => {
      tree = renderer.create(<UiBlocks blocks={[{...block, empty: 'Nothing located.'}]} scope={{data, page: data, params: {}}} context={context(jest.fn())} />);
    });
    expect(tree.root.findByType(Text).props.children).toBe('Nothing located.');
  });

  it('describes a region as the viewport value the route gets', () => {
    expect(viewportValue({latitude: 48, longitude: 2, latitudeDelta: 2, longitudeDelta: 4})).toEqual({bbox: '47,0,49,4', zoom: 6});
    expect(viewportValue({latitude: 0, longitude: 0, latitudeDelta: 170, longitudeDelta: 400}).bbox).toBe('-85,-180,85,180');
    expect(boundsOf([1, 2, 3, 4])).toEqual([1, 2, 3, 4]);
    expect(boundsOf([3, 2, 1, 4])).toBeNull();
  });
});
