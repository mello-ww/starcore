/**
 * After each test, every tree a test rendered is unmounted.
 *
 * A list left on screen keeps work of its own for later (a VirtualizedList renders its cells in
 * batches, after the interactions in flight): run once its test file is over, that work lands in
 * whichever test the worker runs next, with that file's modules torn down, and fails it. Which
 * test it hits depends on how many workers there are, so a suite that passes on one machine
 * fails on another. Unmounting a list cancels what it kept for later.
 */

const renderer = require('react-test-renderer');

const mounted = new Set();
const create = renderer.create;

renderer.create = (...args) => {
  const tree = create(...args);
  const unmount = tree.unmount;
  tree.unmount = (...rest) => {
    mounted.delete(tree);
    return unmount(...rest);
  };
  mounted.add(tree);
  return tree;
};

afterEach(() => {
  for (const tree of [...mounted]) {
    renderer.act(() => {
      tree.unmount();
    });
  }
  mounted.clear();
});
