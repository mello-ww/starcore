/**
 * StarCore Connect's long poll: the app waits for it longer than the Engine does, and an
 * ordinary call keeps the usual timeout.
 */
import {LONG_POLL_TIMEOUT_MS} from '../src/config';
import {AudioLibraryClient} from '../src/media/library';
import {testProvider} from './audioFakes';

describe('the Connect long poll', () => {
  it('is requested with the long poll timeout', async () => {
    const http = {get: jest.fn(async () => ({status: 200, body: {events: [], cursor: 7}}))};
    const library = new AudioLibraryClient(http as any, testProvider);

    const result = await library.events('mobile-device-1', 7, 25);

    expect(result.cursor).toBe(7);
    expect(http.get).toHaveBeenCalledWith(expect.stringContaining('/events?device=mobile-device-1&since=7&timeout=25'), undefined, LONG_POLL_TIMEOUT_MS);
  });

  it('leaves an ordinary request on the client\'s own timeout', async () => {
    const http = {get: jest.fn(async () => ({status: 200, body: {tracks: []}}))};
    const library = new AudioLibraryClient(http as any, testProvider);

    await library.search('a');

    expect(http.get).toHaveBeenCalledTimes(1);
    expect((http.get.mock.calls[0] as unknown[]).length).toBe(1);
  });
});
