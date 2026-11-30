/**
 * Justified rows for a natural media-grid (UI contract 1.2, change 20): every tile keeps its
 * picture's proportions, every full row fills the width, rows aim for one height. Mission
 * Control's mission_control/ui/justified.js is the same function; both are checked against
 * contracts/ui/fixtures/justified.json, so a width and a list of ratios give the same rows.
 */
import {RATIO_RANGE} from './contract';

/** A ratio (width / height) as a tile draws it: absent, not a number or not positive is 1, and
 * anything outside the contract's range is clamped (the picture is cropped, never distorted). */
export function clampRatio(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 1;
  }
  return Math.min(RATIO_RANGE[1], Math.max(RATIO_RANGE[0], value));
}

export interface JustifiedRow {
  count: number;
  height: number;
  full: boolean;
}

/**
 * How many items each row holds, in order, at what height, and whether it fills the width. A row
 * takes items while it would be taller than `target`; the item that brings it to `target` or
 * below closes it with or without that item, whichever is closer by ratio (twice too tall is as
 * far as twice too short). The last row, not full, is at `target`. Nothing before a width is
 * known. Heights are not rounded.
 */
export function justifyRows(ratios: unknown[], width: number, gap: number, target: number): JustifiedRow[] {
  const rows: JustifiedRow[] = [];
  if (!(width > 0) || !(target > 0) || !Array.isArray(ratios)) {
    return rows;
  }
  const heightOf = (count: number, sum: number) => (width - gap * (count - 1)) / sum;
  let count = 0;
  let total = 0;
  for (const value of ratios) {
    const ratio = clampRatio(value);
    for (;;) {
      const withIt = heightOf(count + 1, total + ratio);
      if (withIt > target) {
        count += 1;
        total += ratio;
        break;
      }
      if (count === 0) {
        rows.push({count: 1, height: withIt, full: true});
        break;
      }
      const without = heightOf(count, total);
      if (without / target <= target / withIt) {
        rows.push({count, height: without, full: true});
        count = 0;
        total = 0;
        continue; // the item starts the next row
      }
      rows.push({count: count + 1, height: withIt, full: true});
      count = 0;
      total = 0;
      break;
    }
  }
  if (count > 0) {
    rows.push({count, height: target, full: false});
  }
  return rows;
}

/**
 * The rows of a group whose items before `anchor` were put above it (pages before the run): the
 * items from the anchor on as justifyRows gives them alone, those before it from the anchor
 * upward (justifyRows on them in reverse order, its rows reversed), so their short row is the
 * first. More items above, or after, never change the rows already laid but the short one.
 */
export function justifyAround(ratios: unknown[], anchor: number, width: number, gap: number, target: number): JustifiedRow[] {
  if (!Array.isArray(ratios)) {
    return [];
  }
  const at = Math.max(0, Math.min(ratios.length, Math.floor(Number(anchor)) || 0));
  const above = justifyRows(ratios.slice(0, at).reverse(), width, gap, target).reverse();
  return above.concat(justifyRows(ratios.slice(at), width, gap, target));
}
