import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {TimelineBar} from '../src/satellites/ui/TimelineBar';
import {seekTarget} from '../src/satellites/ui/MediaGrid';

// A media-grid's timeline bar (change 20), the Android side: where a stop's first item is in the
// loaded run (the web's rule), and the bar as an adjustable element driven by touch.

const stops = [
  {label: 'A', cursor: null, mark: '2020'},
  {label: 'B', cursor: 'c1', mark: '2020'},
  {label: 'C', cursor: 'c2', mark: '2019'},
  {label: 'D', cursor: 'c3', mark: '2019'},
  {label: 'E', cursor: 'c4', mark: '2018'},
];

describe('seekTarget', () => {
  it("finds a stop's first item when the run began at the start", () => {
    expect(seekTarget(['A', 'A', 'B'], stops, 0, null)).toBe(0);
    expect(seekTarget(['A', 'A', 'B'], stops, 1, null)).toBe(2);
    expect(seekTarget(['A', 'A', 'B'], stops, 2, null)).toBe(-1);
  });

  it("finds a stop's first item when the run began at a stop's cursor", () => {
    expect(seekTarget(['B', 'B', 'C'], stops, 1, 'c1')).toBe(0);
    expect(seekTarget(['B', 'B', 'C'], stops, 2, 'c1')).toBe(2);
    expect(seekTarget(['B', 'B', 'C'], stops, 0, 'c1')).toBe(-1);
  });

  it("finds only a stop that follows another when the run's start is unknown", () => {
    expect(seekTarget(['B', 'B', 'C'], stops, 1, undefined)).toBe(-1);
    expect(seekTarget(['B', 'B', 'C'], stops, 2, undefined)).toBe(2);
    expect(seekTarget(['B'], stops, 9, null)).toBe(-1);
  });
});

const mounted: Array<ReturnType<typeof renderer.create>> = [];
afterEach(() => {
  mounted.splice(0).forEach(tree => act(() => tree.unmount()));
});

async function mount(index: number, list = stops) {
  const seeks: Array<[number, boolean]> = [];
  let tree!: ReturnType<typeof renderer.create>;
  await act(async () => {
    tree = renderer.create(<TimelineBar stops={list} index={index} onSeek={(at, final) => seeks.push([at, final])} />);
  });
  mounted.push(tree);
  const bar = () => tree.root.find((node: any) => node.props.accessibilityRole === 'adjustable' && node.props.onLayout);
  if (list.length >= 2) {
    act(() => bar().props.onLayout({nativeEvent: {layout: {x: 0, y: 0, width: 32, height: 100}}}));
  }
  return {tree, seeks, bar};
}

const touch = (y: number) => ({nativeEvent: {locationY: y}});

describe('the timeline bar', () => {
  it("is an adjustable element whose value is the stop's label", async () => {
    const {bar} = await mount(2);
    expect(bar().props.accessibilityValue).toEqual({min: 0, max: 4, now: 2, text: 'C'});
    expect(bar().props.accessibilityLabel).toBe('Timeline');
  });

  it('increment and decrement seek the next and previous stop, within range', async () => {
    const {tree, seeks, bar} = await mount(0);
    act(() => bar().props.onAccessibilityAction({nativeEvent: {actionName: 'decrement'}}));
    act(() => bar().props.onAccessibilityAction({nativeEvent: {actionName: 'increment'}}));
    act(() => tree.update(<TimelineBar stops={stops} index={4} onSeek={(at, final) => seeks.push([at, final])} />));
    act(() => bar().props.onAccessibilityAction({nativeEvent: {actionName: 'increment'}}));
    act(() => bar().props.onAccessibilityAction({nativeEvent: {actionName: 'decrement'}}));
    expect(seeks).toEqual([[1, true], [3, true]]);
  });

  it('a drag seeks as it goes and settles on release', async () => {
    const {seeks, bar} = await mount(0);
    expect(bar().props.onStartShouldSetResponder()).toBe(true);
    expect(bar().props.onResponderTerminationRequest()).toBe(false);
    act(() => bar().props.onResponderGrant(touch(10)));
    act(() => bar().props.onResponderMove(touch(12)));
    act(() => bar().props.onResponderMove(touch(55)));
    act(() => bar().props.onResponderRelease(touch(55)));
    expect(seeks).toEqual([[0, false], [2, false], [2, true]]);
    expect(bar().props.accessibilityValue.text).toBe('C');
  });

  it('holding still settles once, and the grid does not move a held thumb', async () => {
    jest.useFakeTimers();
    try {
      const {tree, seeks, bar} = await mount(0);
      act(() => bar().props.onResponderGrant(touch(30)));
      act(() => jest.advanceTimersByTime(250));
      expect(seeks).toEqual([[1, false], [1, true]]);
      act(() => tree.update(<TimelineBar stops={stops} index={3} onSeek={(at, final) => seeks.push([at, final])} />));
      expect(bar().props.accessibilityValue.text).toBe('B');
      act(() => bar().props.onResponderRelease(touch(30)));
      expect(seeks).toEqual([[1, false], [1, true]]);
      expect(bar().props.accessibilityValue.text).toBe('B');
      act(() => tree.update(<TimelineBar stops={stops} index={2} onSeek={(at, final) => seeks.push([at, final])} />));
      expect(bar().props.accessibilityValue.text).toBe('C');
    } finally {
      jest.useRealTimers();
    }
  });

  it("draws the marks and the bubble in a wide layer beside the bar, so a label is never squeezed into the bar's width", async () => {
    const {tree, bar} = await mount(0);
    act(() => bar().props.onResponderGrant(touch(55)));
    const layer = tree.root.find((node: any) => node.props.testID === 'timeline-labels');
    const style = Object.assign({}, ...[layer.props.style].flat());
    expect(style.width).toBeGreaterThanOrEqual(160);
    expect(layer.findAll((node: any) => node.type === 'Text' || node.type === (require('react-native') as any).Text).length).toBeGreaterThan(0);
    act(() => bar().props.onResponderRelease(touch(55)));
  });

  it('fewer than two stops draw nothing', async () => {
    const {tree} = await mount(0, stops.slice(0, 1));
    expect(tree.toJSON()).toBeNull();
  });
});
