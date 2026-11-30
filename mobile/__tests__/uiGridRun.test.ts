import {itemsAbove, pageHolding, runItems, startRun, withPageAfter, withPageBefore} from '../src/satellites/ui/gridRun';

// what a media-grid holds (change 20): its run of pages, in the collection's order, each with the
// cursor that loaded it, and the cursors after and before it

const keyOf = (item: any, index: number) => (item.id !== undefined ? String(item.id) : `#${index}`);
const items = (...ids: string[]) => ids.map(id => ({id}));
const ids = (list: any[]) => list.map(item => item.id);

describe('a grid run', () => {
  it('starts from one page, at the page data or at a cursor', () => {
    const data = startRun(items('a', 'b'), 'n1', null, null);
    expect(data).toEqual({pages: [{cursor: null, items: items('a', 'b')}], next: 'n1', previous: null, origin: null, start: 0});
    const jumped = startRun(items('m'), 'n2', 'p2', 'm');
    expect(jumped.pages[0].cursor).toBe('m');
    expect(jumped.origin).toBe('m');
    expect(ids(runItems(jumped))).toEqual(['m']);
  });

  it('counts the items put above the page it began at, apart from those after it', () => {
    const start = startRun(items('c', 'd'), 'n', 'p1', 'm');
    expect(itemsAbove(start)).toBe(0);
    const one = withPageBefore(start, 'p1', items('a', 'b', 'c'), 'p0', keyOf);
    expect(itemsAbove(one)).toBe(2);
    const two = withPageBefore(one, 'p0', items('z'), null, keyOf);
    expect(itemsAbove(two)).toBe(3);
    expect(itemsAbove(withPageAfter(two, 'n', items('e'), null, keyOf))).toBe(3);
    // a page that brings nothing new puts nothing above
    expect(itemsAbove(withPageBefore(one, 'p0', items('a'), null, keyOf))).toBe(2);
  });

  it('puts a page after the run, leaving out what it already holds', () => {
    const run = withPageAfter(startRun(items('a', 'b'), 'n1', null, null), 'n1', items('b', 'c'), 'n2', keyOf);
    expect(ids(runItems(run))).toEqual(['a', 'b', 'c']);
    expect(run.pages[1]).toEqual({cursor: 'n1', items: items('c')});
    expect(run.next).toBe('n2');
  });

  it('ends the run when the cursor after repeats', () => {
    const run = withPageAfter(startRun(items('a'), 'n1', null, null), 'n1', items('b'), 'n1', keyOf);
    expect(run.next).toBeNull();
  });

  it('puts a page before the run; the run begins at the start once nothing is before it', () => {
    const start = startRun(items('c', 'd'), null, 'p1', 'm');
    const one = withPageBefore(start, 'p1', items('b', 'c'), 'p0', keyOf);
    expect(ids(runItems(one))).toEqual(['b', 'c', 'd']);
    expect(one.pages[0]).toEqual({cursor: 'p1', items: items('b')});
    expect(one.previous).toBe('p0');
    expect(one.origin).toBeUndefined();
    const two = withPageBefore(one, 'p0', items('a'), null, keyOf);
    expect(ids(runItems(two))).toEqual(['a', 'b', 'c', 'd']);
    expect(two.previous).toBeNull();
    expect(two.origin).toBeNull();
  });

  it('ends the loading before when a page before brings nothing new', () => {
    const start = startRun(items('c'), null, 'p1', 'm');
    const run = withPageBefore(start, 'p1', items('c'), 'p1', keyOf);
    expect(ids(runItems(run))).toEqual(['c']);
    expect(run.pages).toHaveLength(1);
    expect(run.previous).toBeNull();
    expect(run.origin).toBe('m');
  });

  it('never leaves out an item without a key', () => {
    const run = withPageAfter(startRun([{}], 'n1', null, null), 'n1', [{}], null, keyOf);
    expect(runItems(run)).toHaveLength(2);
  });

  it('finds the page that holds an item', () => {
    const run = withPageAfter(startRun(items('a'), 'n1', null, null), 'n1', items('b', 'c'), null, keyOf);
    expect(pageHolding(run, 'c', keyOf)?.cursor).toBe('n1');
    expect(pageHolding(run, 'a', keyOf)?.cursor).toBeNull();
    expect(pageHolding(run, 'z', keyOf)).toBeNull();
  });
});
