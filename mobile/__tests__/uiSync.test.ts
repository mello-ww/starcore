// Node's own modules, through Jest's require (this app's TypeScript setup has no Node types)
declare const __dirname: string;
const {readFileSync} = require('fs') as {readFileSync: (path: string, encoding: string) => string};
const {join} = require('path') as {join: (...parts: string[]) => string};

import {CLIENT_CAPABILITIES} from '../src/satellites/ui/contract';
import {SYNC_CAPABILITIES, SYNC_SCREENS, SYNC_VERSIONS, syncProvider, syncTarget} from '../src/satellites/ui/sync';

// The sync action (UI contract 1.2): it opens the app's own sync screen for the document's own
// Satellite, and only where the app has that screen (media.sync v1, src/sync/).

const vocabulary = JSON.parse(readFileSync(join(__dirname, '../../contracts/ui/vocabulary.json'), 'utf-8'));

const OWN = {satellite: 'Gallery', version: 1, enabled: true, operations: {status: 'backup/status'}};
const OTHER = {satellite: 'Elsewhere', version: 1, enabled: true, operations: {status: 'backup/status'}};
const ACTION = {sync: {capability: 'media.sync'}};

describe('the sync action', () => {
  it('opens exactly the screens the shared vocabulary lists', () => {
    const shared = Object.fromEntries(Object.entries(vocabulary.sync_capabilities).filter(([name]) => !name.startsWith('_')));
    expect(SYNC_CAPABILITIES).toEqual(shared);
    for (const client of Object.values(SYNC_CAPABILITIES)) {
      expect(vocabulary.client_capabilities.reserved).toContain(client);
    }
  });

  it('has the sync screen for media.sync v1, and the Downloads screen for audio.library v1', () => {
    expect(CLIENT_CAPABILITIES.has('device.media-sync')).toBe(true);
    expect(CLIENT_CAPABILITIES.has('media.audio-offline')).toBe(true);
    expect(SYNC_VERSIONS).toEqual({'media.sync': [1], 'audio.library': [1], 'media.cleanup': [1]});
    expect(SYNC_CAPABILITIES['media.cleanup']).toBe('device.media-cleanup');
    expect(Object.keys(SYNC_SCREENS).sort()).toEqual(Object.keys(SYNC_CAPABILITIES).sort());
  });

  it("opens the Downloads screen only for the document's own audio.library provider", () => {
    const library = {satellite: 'Gallery', version: 1, enabled: true, operations: {track: 'tracks'}};
    const downloads = {sync: {capability: 'audio.library'}};
    expect(syncTarget(downloads, {'audio.library': [library]}, 'Gallery')).toEqual({provider: library, capability: 'audio.library'});
    expect(syncTarget(downloads, {'audio.library': [library]}, 'Elsewhere')).toBeNull();
    expect(SYNC_SCREENS['audio.library']).toBe('AudioDownloads');
  });

  it("opens the clean-up screen only for the document's own media.cleanup provider", () => {
    const rules = {satellite: 'Gallery', version: 1, enabled: true, operations: {rules: 'rules', report: 'report'}};
    const cleanup = {sync: {capability: 'media.cleanup'}};
    expect(CLIENT_CAPABILITIES.has('device.media-cleanup')).toBe(true);
    expect(syncTarget(cleanup, {'media.cleanup': [rules]}, 'Gallery')).toEqual({provider: rules, capability: 'media.cleanup'});
    expect(syncTarget(cleanup, {'media.cleanup': [rules]}, 'Elsewhere')).toBeNull();
    // a backup provider is not one
    expect(syncTarget(cleanup, {'media.sync': [OWN]}, 'Gallery')).toBeNull();
    expect(SYNC_SCREENS['media.cleanup']).toBe('MediaCleanup');
  });

  describe('without the sync screen', () => {
    beforeEach(() => CLIENT_CAPABILITIES.delete('device.media-sync'));
    afterEach(() => CLIENT_CAPABILITIES.add('device.media-sync'));

    it('hides the control and finds no provider', () => {
      expect(syncTarget(ACTION, {'media.sync': [OWN]}, 'Gallery')).toBeNull();
      expect(syncProvider({'media.sync': [OWN]}, 'media.sync')).toBeNull();
    });
  });

  describe('with the sync screen', () => {

    it("opens it for the document's own Satellite", () => {
      expect(syncTarget(ACTION, {'media.sync': [OTHER, OWN]}, 'Gallery')).toEqual({provider: OWN, capability: 'media.sync'});
    });

    it("never for another Satellite's provider, a disabled one or a version it doesn't speak", () => {
      expect(syncTarget(ACTION, {'media.sync': [OTHER]}, 'Gallery')).toBeNull();
      expect(syncTarget(ACTION, {'media.sync': [{...OWN, enabled: false}]}, 'Gallery')).toBeNull();
      expect(syncTarget(ACTION, {'media.sync': [{...OWN, version: 2}]}, 'Gallery')).toBeNull();
      expect(syncTarget(ACTION, null, 'Gallery')).toBeNull();
    });

    it('opens nothing for a capability it has no screen for', () => {
      expect(syncTarget({sync: {capability: 'media.gallery'}}, {'media.gallery': [OWN]}, 'Gallery')).toBeNull();
      expect(syncTarget({sync: {capability: 'toString'}}, {}, 'Gallery')).toBeNull();
      expect(syncTarget({sync: 'media.sync'}, {'media.sync': [OWN]}, 'Gallery')).toBeNull();
      expect(syncTarget({navigate: 'home'}, {'media.sync': [OWN]}, 'Gallery')).toBeNull();
    });

    it("backs up to the named Satellite's provider, or the server's first one", () => {
      expect(syncProvider({'media.sync': [OTHER, OWN]}, 'media.sync', 'Gallery')).toBe(OWN);
      expect(syncProvider({'media.sync': [{...OTHER, enabled: false}, OWN]}, 'media.sync')).toBe(OWN);
      expect(syncProvider({'media.sync': [{...OWN, version: 2}]}, 'media.sync')).toBeNull();
      expect(syncProvider({'media.sync': [OTHER]}, 'media.sync', 'Gallery')).toBeNull();
      expect(syncProvider({'media.gallery': [OWN]}, 'media.gallery')).toBeNull();
      expect(syncProvider(null, 'media.sync')).toBeNull();
    });
  });
});
