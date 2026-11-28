import {cancelTransfer, onFileProgress, type Tracking} from '../files';
import type {TransferControl} from './queue';

let tries = 0;

/**
 * Runs one try of a queued transfer through the app's files module (src/files/): under a key of
 * its own, so a retry is never taken for the try it replaces, its progress reported to the queue
 * and its Cancel passed on to the module, which stops the fetch or the send and shows nothing
 * more of it.
 */
export async function nativeTransfer<T>(
  control: TransferControl,
  name: string,
  start: (tracked: Tracking) => Promise<T>,
): Promise<T> {
  tries += 1;
  const key = `${control.id}.${tries}`;
  const off = onFileProgress(key, (received, total) => control.progress(received, total));
  control.onCancel(() => cancelTransfer(key));
  try {
    return await start({key, name});
  } finally {
    off();
  }
}
