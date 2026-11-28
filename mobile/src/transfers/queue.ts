import {formatValue} from '../satellites/ui/contract';

/**
 * The app's own transfers screen (UI contract 1.2, change 19, client capability
 * device.transfers): the downloads, shares, opened files and uploads a document's actions start,
 * in one queue for the app, listed per Satellite with their progress, Cancel and Retry. A document
 * asks for it with `transfers: true` and supplies nothing else: the round button in the header's
 * top-bar slot, the screen it opens, the system notification and every word in them are this
 * app's. What is decided here is pure, the same as Mission Control's (mission_control/ui/
 * transfers.js). It knows the contract, never a Satellite.
 */

export type TransferDirection = 'download' | 'upload';
export type TransferStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'skipped';

export type TransferItem = {
  id: string;
  owner: string;
  direction: TransferDirection;
  name: string;
  received: number;
  total: number;
  status: TransferStatus;
  error: string | null;
  note: string | null;
};

/** What a running transfer is given: its id, where it reports how far it is, and where it
 * leaves what stops it. */
export type TransferControl = {
  id: string;
  progress: (received: number, total: number) => void;
  onCancel: (stop: () => void) => void;
};

/** What a transfer's run resolves: `skipped` when the person declined it on the way, `note` for
 * the line under its name. It throws when the transfer failed. */
export type TransferValue = {skipped?: boolean; note?: string} | void | undefined;

export type TransferEnd = {status: TransferStatus; error?: string; value?: TransferValue};

type Entry = {
  run: (control: TransferControl) => Promise<TransferValue>;
  now: boolean;
  settle: ((end: TransferEnd) => void) | null;
  cancels: Array<() => void>;
  attempt: number;
};

const FINISHED = new Set<TransferStatus>(['done', 'failed', 'cancelled', 'skipped']);

export function isFinished(item: TransferItem): boolean {
  return FINISHED.has(item.status);
}

function message(error: any): string {
  return (error && error.message) || String(error || '') || 'the transfer failed';
}

/**
 * One queue of transfers. Each runs through `run(control)`, one at a time in the order they were
 * added, except one added with `now`, which starts at once beside it. The last `keep` finished
 * ones stay until cleared.
 */
export class TransferQueue {
  private items: TransferItem[] = [];
  private entries = new Map<string, Entry>();
  private listeners = new Set<() => void>();
  private counter = 0;
  private keep: number;

  constructor({keep = 30}: {keep?: number} = {}) {
    this.keep = keep;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify() {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // one listener's failure never stops the others
      }
    }
  }

  /** Adds a transfer; `finished` resolves once, with the first try's end, a cancel included. A
   * retry from the list is the person's own, and settles nothing. */
  add({owner, direction, name, size = 0, run, now = false}: {
    owner: string;
    direction: TransferDirection;
    name: string;
    size?: number;
    run: (control: TransferControl) => Promise<TransferValue>;
    now?: boolean;
  }): {id: string; finished: Promise<TransferEnd>} {
    this.counter += 1;
    const id = `t${this.counter}`;
    const item: TransferItem = {
      id, owner, direction, name: String(name || ''), received: 0,
      total: Number(size) > 0 ? Number(size) : 0, status: 'queued', error: null, note: null,
    };
    let settle: (end: TransferEnd) => void = () => {};
    const finished = new Promise<TransferEnd>(resolve => {
      settle = resolve;
    });
    this.entries.set(id, {run, now: Boolean(now), settle, cancels: [], attempt: 0});
    this.items.push(item);
    this.notify();
    this.pump();
    return {id, finished};
  }

  find(id: string): TransferItem | null {
    return this.items.find(item => item.id === id) ?? null;
  }

  /** What is listed for `owner` (every owner when omitted), in the order it was added. */
  list(owner?: string): TransferItem[] {
    return owner === undefined ? [...this.items] : this.items.filter(item => item.owner === owner);
  }

  /** How many of `owner`'s transfers are queued or running. */
  active(owner?: string): number {
    return this.list(owner).filter(item => !isFinished(item)).length;
  }

  private pump() {
    for (const item of this.items) {
      if (item.status === 'queued' && this.entries.get(item.id)?.now) {
        this.start(item);
      }
    }
    if (this.items.some(item => item.status === 'running' && !this.entries.get(item.id)?.now)) {
      return;
    }
    const next = this.items.find(item => item.status === 'queued');
    if (next) {
      this.start(next);
    }
  }

  private start(item: TransferItem) {
    const entry = this.entries.get(item.id)!;
    entry.attempt += 1;
    const attempt = entry.attempt;
    entry.cancels = [];
    item.status = 'running';
    item.error = null;
    item.note = null;
    item.received = 0;
    const control: TransferControl = {
      id: item.id,
      progress: (received, total) => {
        if (entry.attempt !== attempt || item.status !== 'running') {
          return;
        }
        item.received = Math.max(0, Number(received) || 0);
        if (Number(total) > 0) {
          item.total = Number(total);
        }
        this.notify();
      },
      onCancel: stop => {
        entry.cancels.push(stop);
      },
    };
    this.notify();
    Promise.resolve()
      .then(() => entry.run(control))
      .then(
        value => this.end(item, attempt, value && value.skipped ? 'skipped' : 'done', null, value),
        error => this.end(item, attempt, 'failed', message(error), undefined),
      );
  }

  private end(item: TransferItem, attempt: number, status: TransferStatus, error: string | null, value: TransferValue) {
    const entry = this.entries.get(item.id);
    // cancelled (or retried) while it ran: that try's end is no longer what the item shows
    if (!entry || entry.attempt !== attempt || item.status !== 'running') {
      return;
    }
    item.status = status;
    item.error = error;
    if (status === 'done' && item.total > 0) {
      item.received = item.total;
    }
    if (value && typeof value.note === 'string') {
      item.note = value.note;
    }
    entry.cancels = [];
    this.settle(entry, {status, error: error || undefined, value});
    this.trim();
    this.notify();
    this.pump();
  }

  private settle(entry: Entry, end: TransferEnd) {
    if (entry.settle) {
      const settle = entry.settle;
      entry.settle = null;
      settle(end);
    }
  }

  /** Takes a queued transfer out, or stops a running one. */
  cancel(id: string): boolean {
    const item = this.find(id);
    if (!item || isFinished(item)) {
      return false;
    }
    const entry = this.entries.get(id)!;
    const cancels = item.status === 'running' ? entry.cancels : [];
    item.status = 'cancelled';
    item.error = null;
    entry.cancels = [];
    for (const stop of cancels) {
      try {
        stop();
      } catch {
        // stopping is best effort: the item is cancelled whatever its sender does
      }
    }
    this.settle(entry, {status: 'cancelled'});
    this.trim();
    this.notify();
    this.pump();
    return true;
  }

  /** Queues a failed or cancelled transfer again, as it was first asked for. */
  retry(id: string): boolean {
    const item = this.find(id);
    if (!item || (item.status !== 'failed' && item.status !== 'cancelled')) {
      return false;
    }
    item.status = 'queued';
    item.error = null;
    item.received = 0;
    this.notify();
    this.pump();
    return true;
  }

  /** Forgets `owner`'s finished transfers (every owner's when omitted). */
  clear(owner?: string) {
    this.items = this.items.filter(item => {
      const gone = isFinished(item) && (owner === undefined || item.owner === owner);
      if (gone) {
        this.entries.delete(item.id);
      }
      return !gone;
    });
    this.notify();
  }

  private trim() {
    const finished = this.items.filter(isFinished);
    const extra = new Set(finished.slice(0, Math.max(0, finished.length - this.keep)).map(item => item.id));
    if (extra.size) {
      this.items = this.items.filter(item => !extra.has(item.id));
      extra.forEach(id => this.entries.delete(id));
    }
  }
}

/** The queue the whole app shares. */
export const transfers = new TransferQueue();

/** The line under a transfer's name. */
export function transferLine(item: TransferItem): string {
  const size = (value: number) => formatValue(value, 'bytes');
  switch (item.status) {
    case 'queued':
      return 'Waiting';
    case 'running':
      if (item.total > 0) {
        const percent = Math.min(100, Math.round((item.received / item.total) * 100));
        return `${size(item.received)} of ${size(item.total)} · ${percent}%`;
      }
      return item.received > 0 ? size(item.received) : item.direction === 'upload' ? 'Uploading…' : 'Downloading…';
    case 'done':
      return item.note || (item.direction === 'upload' ? 'Uploaded' : 'Downloaded');
    case 'skipped':
      return item.note || 'Kept the existing file';
    case 'cancelled':
      return 'Cancelled';
    default:
      return item.error ? `Failed: ${item.error}` : 'Failed';
  }
}

/** How far a transfer is, from 0 to 1, or null while that isn't known. */
export function transferFraction(item: TransferItem): number | null {
  if (item.status === 'done') {
    return 1;
  }
  if (item.status !== 'running' || !(item.total > 0)) {
    return null;
  }
  return Math.min(1, item.received / item.total);
}
