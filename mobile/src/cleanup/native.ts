import {NativeModules, Platform} from 'react-native';
import type {MediaAccess} from '../sync/native';

/** One backed-up photo or video the phone still has as it was backed up. */
export interface CleanupItem {
  /** its MediaStore id: all the screen ever holds of it besides what it shows */
  id: string;
  name: string;
  folder: string;
  kind: 'video' | 'image';
  size: number;
  /** when it was taken, Unix seconds */
  taken: number;
}

/** The rules as the app applies them: a provider's answer, bounded in Kotlin. */
export interface CleanupRules {
  kinds: string[];
  minBytes: number;
  keepDays: number;
}

/** What the screen may list: at most the largest items; `count` and `bytes` are of all. */
export interface CleanupList {
  access: MediaAccess;
  /** whether the app may read where media were taken: without it, backed-up copies have no position */
  positions: boolean;
  rules: CleanupRules;
  items: CleanupItem[];
  count: number;
  bytes: number;
}

/** What a deletion did: how many files went and their size, and how many were dropped because
 * they changed since they were backed up or the server no longer holds them. */
export interface CleanupResult {
  deleted: number;
  bytes: number;
  changed: number;
  notHeld: number;
  /** the person refused the system's confirmation: nothing changed */
  cancelled: boolean;
}

export interface ReportState {
  enabled: boolean;
  /** when the last summary went through, epoch milliseconds (0: never) */
  sentAt: number;
}

/** Where the storage summary goes: a media.cleanup provider and its operation routes (from the
 * catalog), and a device credential limited to the capability. */
export interface ReportSetup {
  satellite: string;
  routes: {rules: string; report: string};
  token: string;
  sessionId: string | null;
}

export interface CleanupNative {
  /** Android 11 or later: the system's own confirmation for a deletion exists */
  canDelete: boolean;
  /** how many files one confirmation deletes */
  maxDelete: number;
  /** `rules` is the provider's answer as it came; rejects `setup` without a backup */
  candidates(server: string, rules: unknown): Promise<CleanupList>;
  thumbnail(server: string, id: string): Promise<string | null>;
  clearThumbnails(): Promise<void>;
  /** rejects `server` when the server could not say what it holds: nothing was deleted */
  delete(server: string, ids: string[], heldRoute: string): Promise<CleanupResult>;
  enableReport(server: string, setup: ReportSetup): Promise<ReportState>;
  /** resolves with the credential's session id, to revoke */
  disableReport(server: string): Promise<string | null>;
  reportState(server: string): Promise<ReportState>;
}

/** The app's own Kotlin cleanup module; absent on other platforms and under Jest, where the
 * clean-up screen is not offered. */
export function nativeCleanup(): CleanupNative | null {
  const module = NativeModules.StarCoreCleanup;
  if (!module || Platform.OS !== 'android') {
    return null;
  }
  return {
    canDelete: module.canDelete === true,
    maxDelete: typeof module.maxDelete === 'number' && module.maxDelete > 0 ? module.maxDelete : 500,
    candidates: (server, rules) => module.candidates(server, rules),
    thumbnail: (server, id) => module.thumbnail(server, id),
    clearThumbnails: () => module.clearThumbnails(),
    delete: (server, ids, heldRoute) => module.delete(server, ids, heldRoute),
    enableReport: (server, setup) => module.enableReport(server, setup),
    disableReport: server => module.disableReport(server),
    reportState: server => module.reportState(server),
  };
}
