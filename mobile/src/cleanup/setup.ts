import type {StarCoreClient} from '../api/client';
import type {CapabilityProvider} from '../satellites/ui/contract';
import type {CleanupNative, CleanupRules, ReportState} from './native';

/** A step that failed, with words for the person. */
export class CleanupSetupError extends Error {}

const DEVICES = '/api/auth/devices';
const REVOKE = '/api/auth/sessions/revoke';
const CAPABILITY = 'media.cleanup';

/**
 * Turns the storage summary on for this server: asks the Engine for a device credential limited
 * to media.cleanup (it reaches only the provider's rules and report), then hands it and the
 * provider's operation routes (from the catalog) to the Kotlin cleanup package, which sends a
 * summary after each backup run from then on.
 */
export async function enableReport({
  client,
  native,
  serverId,
  provider,
  deviceName,
}: {
  client: StarCoreClient;
  native: CleanupNative;
  serverId: string;
  provider: CapabilityProvider;
  deviceName: string;
}): Promise<ReportState> {
  const {rules, report} = provider.operations ?? {};
  if (!rules || !report) {
    throw new CleanupSetupError('This server takes no storage summary.');
  }
  const {status, body} = await client.post(DEVICES, {capability: CAPABILITY, device_name: deviceName});
  if (status === 409) {
    throw new CleanupSetupError(body?.error || 'This server has as many devices as it allows. Remove one first.');
  }
  if (status < 200 || status >= 300 || typeof body?.token !== 'string') {
    throw new CleanupSetupError(body?.error || 'The server did not let this phone send a summary.');
  }
  const sessionId = typeof body.session_id === 'string' ? body.session_id : null;
  try {
    return await native.enableReport(serverId, {
      satellite: provider.satellite,
      routes: {rules, report},
      token: body.token,
      sessionId,
    });
  } catch (error) {
    // the phone could not keep it: the credential just made is not left on the server
    if (sessionId) {
      await client.post(REVOKE, {session_id: sessionId}).catch(() => {});
    }
    throw error;
  }
}

/**
 * Turns the summary off: the Kotlin package forgets where it went and its credential, which is
 * revoked while the session still can. Never throws.
 */
export async function disableReport({
  client,
  native,
  serverId,
}: {
  client?: StarCoreClient;
  native: CleanupNative | null;
  serverId: string;
}): Promise<void> {
  if (!native) {
    return;
  }
  try {
    const sessionId = await native.disableReport(serverId);
    if (sessionId && client) {
      await client.post(REVOKE, {session_id: sessionId});
    }
  } catch {
    // nothing kept, or the server unreachable: the credential can be revoked from its list
  }
}

function sizeLimit(size: number): string {
  const megabytes = size / 1024 / 1024;
  if (megabytes < 1024) {
    return `${Math.round(megabytes)} MB`;
  }
  return `${Number((megabytes / 1024).toFixed(1))} GB`;
}

/** The rules in words, as the line above the list: "Videos over 100 MB, older than 30 days". */
export function describeRules(rules: CleanupRules): string {
  const video = rules.kinds.includes('video');
  const image = rules.kinds.includes('image');
  const what = video && image ? 'Photos and videos' : image ? 'Photos' : 'Videos';
  const age = rules.keepDays > 0 ? `, older than ${rules.keepDays} ${rules.keepDays === 1 ? 'day' : 'days'}` : '';
  return `${what} over ${sizeLimit(rules.minBytes)}${age}`;
}
