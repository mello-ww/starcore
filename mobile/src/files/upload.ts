import {fileName} from './index';
import type {TransferControl, TransferQueue} from '../transfers/queue';

/**
 * The upload action (UI contract 1.2) in the app: files the person picks with the system
 * document picker, each sent in turn as the raw body of a POST to one of the Satellite's own
 * routes, with a conflict asked about file by file and a report of every file. The sending
 * itself is the host's (the app's Kotlin module, with the session); what is decided here is
 * pure, and the same as Mission Control's (mission_control/ui/upload.js). It knows the
 * contract, never a Satellite.
 */

export type UploadValue = {name: string; size: number};
export type UploadAnswer = {status: number; payload: any};
export type UploadResult = {
  uploaded: string[];
  skipped: string[];
  failed: {name: string; error: string}[];
  /** Stopped from the transfers screen. */
  cancelled?: string[];
};

/** One file's end: sent, kept as it was, failed, or stopped from the transfers screen. */
export type UploadOutcome = {status: 'uploaded' | 'skipped' | 'failed' | 'cancelled'; error?: string};

type UploadAction = {route?: string; conflict?: {confirm?: unknown; route?: string}};

export type UploadHost<F> = {
  /** The Satellite URL for a route template with `$value`, or null when it would leave the Satellite. */
  url: (template: string, value: UploadValue) => string | null;
  /** Resolves `{status, payload}` for any answer; throws when nothing came back. */
  send: (url: string, file: F) => Promise<UploadAnswer>;
  /** Whether to replace the file `value` names; `text` is the document's own, unresolved. */
  confirm: (value: UploadValue, text: unknown) => Promise<boolean>;
  progress?: (index: number, total: number, value: UploadValue) => void;
  /** Puts each file in the transfers queue at once (see `queuedUpload`), which runs
   * `attempt(send)` in turn - `send` being its own, followed and stoppable - and resolves that
   * file's outcome. `progress` is then the queue's. */
  queue?: (
    value: UploadValue,
    file: F,
    attempt: (send: (url: string, file: F) => Promise<UploadAnswer>) => Promise<UploadOutcome>,
  ) => Promise<UploadOutcome>;
};

/** What `$value` is while one file is sent: its name, made safe as a download's, and its size. */
export function uploadValue(file: {name?: unknown; size?: unknown}): UploadValue {
  const size = Number(file?.size);
  return {name: fileName(file?.name, 'upload'), size: Number.isFinite(size) && size >= 0 ? size : 0};
}

function failure(answer: UploadAnswer): string {
  const error = typeof answer?.payload?.error === 'string' ? answer.payload.error : '';
  return error || `the server answered ${answer ? answer.status : 'nothing'}`;
}

/** Sends `files` one after another for `action` ({route, conflict}). */
export async function runUploads<F extends {name?: unknown; size?: unknown}>(
  files: F[],
  action: UploadAction,
  host: UploadHost<F>,
): Promise<UploadResult> {
  const result: UploadResult = {uploaded: [], skipped: [], failed: [], cancelled: []};
  const conflict = action?.conflict && typeof action.conflict.route === 'string' ? action.conflict : null;
  // one file: its POST, and its conflict's once confirmed
  const attempt = async (
    file: F,
    value: UploadValue,
    send: (url: string, file: F) => Promise<UploadAnswer>,
  ): Promise<UploadOutcome> => {
    const post = async (template: string | undefined): Promise<UploadAnswer> => {
      const url = host.url(String(template ?? ''), value);
      if (!url) {
        throw new Error('the upload points outside its Satellite and was refused');
      }
      const answer = await send(url, file);
      if (!answer || typeof answer.status !== 'number') {
        throw new Error('the upload failed');
      }
      return answer;
    };
    try {
      let answer = await post(action.route);
      if (answer.status === 409 && conflict) {
        if (!(await host.confirm(value, conflict.confirm))) {
          return {status: 'skipped'};
        }
        answer = await post(conflict.route);
      }
      if (answer.status >= 200 && answer.status < 300) {
        return {status: 'uploaded'};
      }
      return {status: 'failed', error: failure(answer)};
    } catch (error: any) {
      return {status: 'failed', error: error?.message || 'the upload failed'};
    }
  };
  const queue = host.queue;
  if (queue) {
    // every file is listed as waiting at once, and the queue sends them in turn
    const values = files.map(file => uploadValue(file));
    const outcomes = await Promise.all(
      files.map((file, index) => queue(values[index], file, send => attempt(file, values[index], send))),
    );
    values.forEach((value, index) => tally(result, value.name, outcomes[index]));
    return result;
  }
  for (let index = 0; index < files.length; index += 1) {
    const value = uploadValue(files[index]);
    host.progress?.(index, files.length, value);
    tally(result, value.name, await attempt(files[index], value, host.send));
  }
  return result;
}

function tally(result: UploadResult, name: string, outcome: UploadOutcome) {
  if (outcome.status === 'uploaded') {
    result.uploaded.push(name);
  } else if (outcome.status === 'skipped') {
    result.skipped.push(name);
  } else if (outcome.status === 'cancelled') {
    result.cancelled = [...(result.cancelled ?? []), name];
  } else {
    result.failed.push({name, error: outcome.error || 'the upload failed'});
  }
}

/**
 * The `queue` of runUploads' host for the transfers queue (src/transfers/): each file a transfer
 * of `owner`'s, sent through `send(url, file, control)`, a declined replacement shown as kept. A
 * file that failed can be tried again from the transfers screen, its conflict asked again;
 * `onRetried()` follows such a try that went through.
 */
export function queuedUpload<F>(
  queue: TransferQueue,
  owner: string,
  send: (url: string, file: F, control: TransferControl) => Promise<UploadAnswer>,
  {onRetried = () => {}}: {onRetried?: () => void} = {},
): NonNullable<UploadHost<F>['queue']> {
  return (value, _file, attempt) => {
    let tries = 0;
    const {finished} = queue.add({
      owner,
      direction: 'upload',
      name: value.name,
      size: value.size,
      run: async control => {
        tries += 1;
        const outcome = await attempt((url, sent) => send(url, sent, control));
        if (outcome.status === 'failed') {
          throw new Error(outcome.error);
        }
        if (tries > 1 && outcome.status === 'uploaded') {
          onRetried();
        }
        return outcome.status === 'skipped' ? {skipped: true} : {};
      },
    });
    return finished.then((end): UploadOutcome => {
      if (end.status === 'done') {
        return {status: 'uploaded'};
      }
      if (end.status === 'skipped' || end.status === 'cancelled') {
        return {status: end.status};
      }
      return {status: 'failed', error: end.error};
    });
  };
}

const NAMED = 3;

function names(list: string[]): string {
  const shown = list.slice(0, NAMED).join(', ');
  return list.length > NAMED ? `${shown} and ${list.length - NAMED} more` : shown;
}

/** What the person is told once every file was tried: an error when any file failed. Part of a
 * selection is never reported as all of it. */
export function uploadReport(result: UploadResult): {text: string; error: boolean} {
  const {uploaded, skipped, failed} = result;
  const cancelled = result.cancelled ?? [];
  const total = uploaded.length + skipped.length + failed.length + cancelled.length;
  if (total === 0) {
    return {text: 'Nothing was uploaded.', error: false};
  }
  if (uploaded.length === total) {
    return {text: total === 1 ? `Uploaded ${uploaded[0]}.` : `Uploaded ${total} files.`, error: false};
  }
  const parts: string[] = [];
  if (total > 1) {
    parts.push(`Uploaded ${uploaded.length} of ${total} files.`);
  }
  if (skipped.length) {
    parts.push(`Kept the existing ${names(skipped)}.`);
  }
  if (cancelled.length) {
    parts.push(`Cancelled ${names(cancelled)}.`);
  }
  if (failed.length) {
    const shown = failed.slice(0, NAMED).map(entry => `${entry.name} (${entry.error})`).join('; ');
    const more = failed.length > NAMED ? ` and ${failed.length - NAMED} more` : '';
    parts.push(`Could not upload ${shown}${more}.`);
  }
  return {text: parts.join(' '), error: failed.length > 0};
}
