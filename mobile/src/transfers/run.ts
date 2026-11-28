import {PermissionsAndroid, Platform} from 'react-native';
import type {Tracking} from '../files';
import {nativeTransfer} from './native';
import {transfers, type TransferEnd, type TransferQueue} from './queue';

let asked = false;

/** The system's notification permission, asked once, at the first transfer the app tracks: a
 * running transfer shows its progress there, and Android 13 and later ask before it may. */
export function askNotifications(): void {
  if (asked || Platform.OS !== 'android' || Number(Platform.Version) < 33) {
    return;
  }
  asked = true;
  PermissionsAndroid.request('android.permission.POST_NOTIFICATIONS' as any).catch(() => undefined);
}

export type FileTransfer = 'save' | 'share' | 'open';

const NOTES: Record<FileTransfer, string> = {save: 'Saved to Downloads', share: 'Opened the share sheet', open: 'Opened'};

/**
 * One file the app's own module fetches for a document (save, share or open), put in `queue`
 * after what is already there: `start` is given the tracking that reports its progress and lets
 * it be cancelled. Resolves how its first try ended, with what `start` resolved (the name a
 * saved file was given) when it was done; `waiting` is told when it has to wait its turn.
 */
export async function queueFile<T>(
  owner: string,
  kind: FileTransfer,
  name: string,
  start: (tracked: Tracking) => Promise<T>,
  {queue = transfers, waiting = () => {}}: {queue?: TransferQueue; waiting?: () => void} = {},
): Promise<TransferEnd & {result?: T}> {
  askNotifications();
  let result: T | undefined;
  const {id, finished} = queue.add({
    owner,
    direction: 'download',
    name,
    run: async control => {
      result = await nativeTransfer(control, name, start);
      return {note: NOTES[kind]};
    },
  });
  if (queue.find(id)?.status === 'queued') {
    waiting();
  }
  const end = await finished;
  return end.status === 'done' ? {...end, result} : end;
}
