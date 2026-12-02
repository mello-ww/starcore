import {REQUEST_TIMEOUT_MS} from '../config';
import {ApiError} from './types';

export type TokenProvider = () => Promise<string | null>;

/**
 * A thin wrapper around `fetch`, talking to the exact same `/api/...`
 * StarCore already serves to Mission Control - see docs/reference/api.md in the main
 * repository. This is the *only* place in the app that builds a request
 * URL or reads a response; every other module (api/auth.ts, the shared
 * renderer, the audio host, and the Satellite-specific folders) goes
 * through an instance of this class rather than calling `fetch` itself, so
 * there is exactly one place that knows how StarCore's API is shaped and
 * one place a future change (a new base path, a new auth header) would
 * need to happen.
 *
 * Never talks to two different servers at once and never invents its own
 * endpoints - see "Do not create a second backend" in mobile/README.md.
 */
export class StarCoreClient {
  constructor(
    private baseUrl: string,
    /** Reads the current session token from secure storage on every call,
     * rather than being handed one at construction time - so a
     * `StarCoreClient` created once at app start always uses whatever
     * token is current, including right after a fresh login replaces it. */
    private getToken: TokenProvider = async () => null,
  ) {}

  /** `headers` adds request headers, e.g. If-None-Match to revalidate a
   * cached UI document (satellites/ui/api.ts) - a 304 comes back as
   * status 304 with an empty body. `timeoutMs` replaces the usual timeout
   * for a request the Engine holds open on purpose (a long poll). */
  get(
    path: string,
    headers?: Record<string, string>,
    timeoutMs: number = REQUEST_TIMEOUT_MS,
  ): Promise<{status: number; body: any; finalUrl: string}> {
    return this.request('GET', path, undefined, true, headers, timeoutMs);
  }

  post(
    path: string,
    body?: unknown,
    options: {authenticate?: boolean} = {},
  ): Promise<{status: number; body: any; finalUrl: string}> {
    return this.request('POST', path, body, options.authenticate ?? true);
  }

  private async request(
    method: 'GET' | 'POST',
    path: string,
    body: unknown,
    authenticate: boolean,
    extraHeaders?: Record<string, string>,
    timeoutMs: number = REQUEST_TIMEOUT_MS,
  ) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const headers: Record<string, string> = {...extraHeaders};
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }
      if (authenticate) {
        const token = await this.getToken();
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }
      }

      const response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });

      const text = await response.text();
      let parsed: any = {};
      try {
        parsed = text ? JSON.parse(text) : {};
      } catch {
        // a non-JSON response (StarCore's own HTML frontend, an unexpected
        // proxy error page) - callers only ever look at `status` in that case
        parsed = {};
      }
      // `response.url` is the URL actually served, after following any
      // redirects (e.g. a reverse proxy forcing http -> https) - see
      // servers/testConnection.ts, which uses this to stop pointing later
      // requests at an address that just redirects them.
      return {status: response.status, body: parsed, finalUrl: response.url};
    } catch (error: any) {
      if (error?.name === 'AbortError') {
        throw new ApiError('The request to StarCore timed out.', 0);
      }
      // a network failure (server unreachable, TLS error, DNS failure, ...) -
      // status 0 is not a real HTTP status, used here only so callers can
      // tell "we never got a response at all" apart from a real 4xx/5xx
      throw new ApiError('Could not reach StarCore. Check the server address and your connection.', 0);
    } finally {
      clearTimeout(timeout);
    }
  }
}
