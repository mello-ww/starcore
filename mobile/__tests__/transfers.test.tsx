import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {DeviceEventEmitter, NativeModules, Pressable, Text} from 'react-native';
import {offersTransfers} from '../src/satellites/ui/contract';
import {runUploads, uploadReport, queuedUpload} from '../src/files/upload';
import {nativeTransfer} from '../src/transfers/native';
import {TransferQueue, transferFraction, transferLine, transfers, type TransferItem} from '../src/transfers/queue';
import {queueFile} from '../src/transfers/run';
import {TransfersButton} from '../src/transfers/TransfersButton';
import {TransfersScreen} from '../src/transfers/TransfersScreen';

// the transfers screen (UI contract 1.2, change 19, client capability device.transfers), the
// app's side: the same queue as Mission Control's (mission_control/tests/transfers.test.mjs)

/** A transfer whose end the test decides. */
function deferred() {
  let resolve!: (value?: any) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<any>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return {promise, resolve, reject};
}

const settle = () => act(async () => {
  await new Promise<void>(done => setTimeout(done, 0));
});

function texts(tree: ReturnType<typeof renderer.create>): string[] {
  return tree.root.findAllByType(Text).map((node: any) => [node.props.children].flat().join('')).filter(Boolean);
}

function statuses(queue: TransferQueue, owner?: string) {
  return queue.list(owner).map(item => `${item.name}:${item.status}`);
}

describe('the transfers queue', () => {
  it('is asked for by a document, never by a protected one', () => {
    expect(offersTransfers({transfers: true})).toBe(true);
    expect(offersTransfers({transfers: false})).toBe(false);
    expect(offersTransfers({})).toBe(false);
    expect(offersTransfers({transfers: true, protected: {store: 'x'}})).toBe(false);
    expect(offersTransfers(null)).toBe(false);
  });

  it('runs one transfer at a time, in the order they were added, with its progress', async () => {
    const queue = new TransferQueue();
    const first = deferred();
    const second = deferred();
    const controls: any[] = [];
    queue.add({owner: 'a', direction: 'download', name: 'one', run: control => (controls.push(control), first.promise)});
    queue.add({owner: 'a', direction: 'upload', name: 'two', size: 2048, run: control => (controls.push(control), second.promise)});
    await settle();
    expect(statuses(queue)).toEqual(['one:running', 'two:queued']);
    expect(queue.active('a')).toBe(2);
    controls[0].progress(512, 2048);
    expect(transferLine(queue.list()[0])).toBe('512 B of 2 KB · 25%');
    expect(transferFraction(queue.list()[0])).toBe(0.25);
    first.resolve({note: 'Saved to Downloads'});
    await settle();
    expect(statuses(queue)).toEqual(['one:done', 'two:running']);
    expect(transferLine(queue.list()[0])).toBe('Saved to Downloads');
    second.resolve();
    await settle();
    expect(queue.active('a')).toBe(0);
    expect(transferLine(queue.list()[1])).toBe('Uploaded');
  });

  it('lists each owner apart', async () => {
    const queue = new TransferQueue();
    queue.add({owner: 'srv/One', direction: 'download', name: 'a', run: async () => {}});
    queue.add({owner: 'srv/Two', direction: 'download', name: 'b', run: async () => {}});
    await settle();
    expect(statuses(queue, 'srv/One')).toEqual(['a:done']);
    expect(statuses(queue, 'srv/Two')).toEqual(['b:done']);
  });

  it('cancels a running transfer through its sender, and takes a queued one out', async () => {
    const queue = new TransferQueue();
    const stop = jest.fn();
    const running = queue.add({
      owner: 'a', direction: 'download', name: 'one', run: control => {
        control.onCancel(stop);
        return new Promise(() => {});
      },
    });
    const waiting = queue.add({owner: 'a', direction: 'download', name: 'two', run: () => new Promise(() => {})});
    const third = jest.fn(async () => {});
    queue.add({owner: 'a', direction: 'download', name: 'three', run: third});
    await settle();
    expect(queue.cancel(waiting.id)).toBe(true);
    await expect(waiting.finished).resolves.toEqual({status: 'cancelled'});
    expect(queue.cancel(running.id)).toBe(true);
    expect(stop).toHaveBeenCalledTimes(1);
    await expect(running.finished).resolves.toEqual({status: 'cancelled'});
    await settle();
    expect(third).toHaveBeenCalledTimes(1);
    expect(statuses(queue)).toEqual(['one:cancelled', 'two:cancelled', 'three:done']);
  });

  it('retries a failed transfer, and its first end is what the caller is told', async () => {
    const queue = new TransferQueue();
    let tries = 0;
    const {id, finished} = queue.add({
      owner: 'a', direction: 'upload', name: 'one', run: async () => {
        tries += 1;
        if (tries === 1) {
          throw new Error('disk full');
        }
      },
    });
    await expect(finished).resolves.toEqual({status: 'failed', error: 'disk full', value: undefined});
    expect(transferLine(queue.find(id) as TransferItem)).toBe('Failed: disk full');
    expect(queue.retry(id)).toBe(true);
    await settle();
    expect(queue.find(id)?.status).toBe('done');
    expect(queue.retry(id)).toBe(false);
  });

  it('keeps the last finished ones, and clears them', async () => {
    const queue = new TransferQueue({keep: 2});
    for (const name of ['a', 'b', 'c']) {
      queue.add({owner: 'x', direction: 'download', name, run: async () => {}});
    }
    await settle();
    expect(statuses(queue)).toEqual(['b:done', 'c:done']);
    queue.clear('x');
    expect(queue.list()).toEqual([]);
  });
});

describe("the app's own module, followed", () => {
  const cancel = jest.fn();

  beforeEach(() => {
    cancel.mockReset();
    (NativeModules as any).StarCoreFiles = {canSave: true, cancel};
  });

  afterEach(() => {
    delete (NativeModules as any).StarCoreFiles;
  });

  it('gives each try a key of its own, reports its progress and passes its Cancel on', async () => {
    const queue = new TransferQueue();
    const keys: string[] = [];
    const sent = deferred();
    const {id} = queue.add({
      owner: 'a', direction: 'download', name: 'big.iso', run: control =>
        nativeTransfer(control, 'big.iso', async tracked => {
          keys.push(tracked.key);
          expect(tracked.name).toBe('big.iso');
          return sent.promise;
        }),
    });
    await settle();
    expect(keys).toHaveLength(1);
    // another try's events are not this one's
    DeviceEventEmitter.emit('StarCoreFileProgress', {id: `${keys[0]}x`, received: 9, total: 10});
    DeviceEventEmitter.emit('StarCoreFileProgress', {id: keys[0], received: 1024, total: 4096});
    expect(queue.find(id)).toMatchObject({received: 1024, total: 4096});
    queue.cancel(id);
    expect(cancel).toHaveBeenCalledWith(keys[0]);
    sent.reject(new Error('cancelled'));
    await settle();
    expect(queue.find(id)?.status).toBe('cancelled');
    queue.retry(id);
    await settle();
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('queues a file after what is there, says it waits, and resolves what was saved', async () => {
    const queue = new TransferQueue();
    const before = deferred();
    queue.add({owner: 'a', direction: 'upload', name: 'first', run: () => before.promise});
    const waiting = jest.fn();
    const asked = queueFile('a', 'save', 'notes.txt', async () => 'notes (1).txt', {queue, waiting});
    await settle();
    expect(waiting).toHaveBeenCalledTimes(1);
    before.resolve();
    await expect(asked).resolves.toEqual({status: 'done', error: undefined, value: {note: 'Saved to Downloads'}, result: 'notes (1).txt'});
    const failed = await queueFile('a', 'share', 'a.jpg', async () => {
      throw new Error('the server answered 404');
    }, {queue});
    expect(failed).toEqual({status: 'failed', error: 'the server answered 404', value: undefined});
  });
});

describe('uploads through the queue', () => {
  const action = {route: 'upload?name={$value.name}', conflict: {confirm: 'Replace it?', route: 'upload?name={$value.name}&overwrite=1'}};

  function host(queue: TransferQueue, answers: Record<string, any[]>, onRetried = () => {}) {
    const sent: string[] = [];
    return {
      sent,
      url: (template: string, value: {name: string}) => `/up/${template.replace('{$value.name}', value.name)}`,
      send: async () => {
        throw new Error('the queue sends instead');
      },
      confirm: async () => true,
      queue: queuedUpload<{name: string; size: number}>(queue, 'a', async (url, file, control) => {
        sent.push(url);
        control.progress(file.size, file.size);
        const answer = answers[file.name].shift();
        if (answer instanceof Error) {
          throw answer;
        }
        return answer;
      }, {onRetried}),
    };
  }

  it('lists every file at once, sends them in turn and reports each, a cancel included', async () => {
    const queue = new TransferQueue();
    const files = [{name: 'a.txt', size: 1}, {name: 'b.txt', size: 1}, {name: 'c.txt', size: 1}];
    const gate = deferred();
    const answers = {'a.txt': [{status: 200, payload: {}}], 'b.txt': [gate.promise], 'c.txt': [{status: 507, payload: {error: 'disk full'}}]};
    const running = runUploads(files, action, host(queue, answers));
    await settle();
    expect(statuses(queue)).toEqual(['a.txt:done', 'b.txt:running', 'c.txt:queued']);
    queue.cancel(queue.list()[1].id);
    gate.resolve({status: 200, payload: {}});
    const result = await running;
    expect(result).toEqual({uploaded: ['a.txt'], skipped: [], failed: [{name: 'c.txt', error: 'disk full'}], cancelled: ['b.txt']});
    expect(uploadReport(result).text).toBe('Uploaded 1 of 3 files. Cancelled b.txt. Could not upload c.txt (disk full).');
  });

  it('asks about a conflict again when it is retried, and says when a retry went in', async () => {
    const queue = new TransferQueue();
    const onRetried = jest.fn();
    const answers = {'a.txt': [new Error('network'), {status: 409, payload: {}}, {status: 200, payload: {}}]};
    const shared = host(queue, answers, onRetried);
    const result = await runUploads([{name: 'a.txt', size: 1}], action, shared);
    expect(result.failed).toEqual([{name: 'a.txt', error: 'network'}]);
    queue.retry(queue.list()[0].id);
    await settle();
    expect(shared.sent).toEqual(['/up/upload?name=a.txt', '/up/upload?name=a.txt', '/up/upload?name=a.txt&overwrite=1']);
    expect(queue.list()[0].status).toBe('done');
    expect(onRetried).toHaveBeenCalledTimes(1);
  });
});

describe('the transfers screen', () => {
  const owner = 'srv-1/Any';
  const mounted: ReturnType<typeof renderer.create>[] = [];

  afterEach(() => {
    act(() => {
      mounted.splice(0).forEach(tree => tree.unmount());
    });
    transfers.list().forEach(item => transfers.cancel(item.id));
    transfers.clear();
  });

  function render(element: React.ReactElement) {
    let tree!: ReturnType<typeof renderer.create>;
    act(() => {
      tree = renderer.create(element);
    });
    mounted.push(tree);
    return tree;
  }

  it('shows the accent and how many are in progress on its button', async () => {
    const onPress = jest.fn();
    const tree = render(<TransfersButton owner={owner} onPress={onPress} />);
    const button = () => tree.root.find((node: any) => node.type === Pressable && node.props.testID === 'transfers-button');
    expect(button().props.accessibilityLabel).toBe('Transfers');
    await act(async () => {
      transfers.add({owner, direction: 'download', name: 'a', run: () => new Promise(() => {})});
      transfers.add({owner, direction: 'download', name: 'b', run: () => new Promise(() => {})});
      transfers.add({owner: 'srv-1/Other', direction: 'download', name: 'c', run: () => new Promise(() => {})});
    });
    expect(button().props.accessibilityLabel).toBe('Transfers: 2 in progress');
    expect(texts(tree)).toContain('2');
    act(() => button().props.onPress());
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('lists what runs and waits, then what finished, with Cancel, Retry and Clear finished', async () => {
    const tree = render(<TransfersScreen route={{key: 'k', name: 'Transfers', params: {owner}} as any} navigation={{} as any} />);
    expect(texts(tree)).toContain('Nothing is being downloaded or uploaded here.');
    const failing = deferred();
    await act(async () => {
      transfers.add({owner, direction: 'upload', name: 'broken.txt', run: () => failing.promise});
      transfers.add({owner, direction: 'download', name: 'later.iso', run: () => new Promise(() => {})});
    });
    expect(texts(tree)).toEqual(expect.arrayContaining(['2 in progress', 'broken.txt', 'Uploading…', 'later.iso', 'Waiting']));
    failing.reject(new Error('too large'));
    await settle();
    expect(texts(tree)).toEqual(expect.arrayContaining(['1 in progress', 'Failed: too large', 'Downloading…']));
    const pressable = (label: string) =>
      tree.root.find((node: any) => node.type === Pressable && node.props.accessibilityLabel === label);
    await act(async () => pressable('Cancel later.iso').props.onPress());
    expect(texts(tree)).toContain('Cancelled');
    expect(() => pressable('Retry broken.txt')).not.toThrow();
    const clear = tree.root.find((node: any) => node.type === Pressable && texts({root: node} as any).includes('Clear finished'));
    await act(async () => clear.props.onPress());
    expect(texts(tree)).toContain('Nothing is being downloaded or uploaded here.');
  });
});
