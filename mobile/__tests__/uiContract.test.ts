import * as contract from '../src/satellites/ui/contract';
import {clampRatio, justifyAround, justifyRows} from '../src/satellites/ui/justified';
import * as timeline from '../src/satellites/ui/timeline';
import {afterError, pickVersion} from '../src/satellites/ui/versions';

// Node's own modules, through Jest's require (this app's TypeScript setup has no Node types)
declare const __dirname: string;
const {readFileSync} = require('fs') as {readFileSync: (path: string, encoding: string) => string};
const {join} = require('path') as {join: (...parts: string[]) => string};

/**
 * This app's contract module against the shared fixtures in contracts/ui/ -
 * the same ones the Engine (engine/tests/test_ui_contract.py) and Mission
 * Control (contracts/ui/tests/web.test.mjs) are checked against, so the two
 * renderers can't drift apart. See docs/reference/ui-contract.md.
 */
const CONTRACT = join(__dirname, '..', '..', 'contracts', 'ui');
const load = (name: string) => JSON.parse(readFileSync(join(CONTRACT, 'fixtures', name), 'utf-8'));
const vocabulary = JSON.parse(readFileSync(join(CONTRACT, 'vocabulary.json'), 'utf-8'));
const sorted = (values: Iterable<string>) => [...values].sort();

describe('UI contract (shared fixtures)', () => {
  it('implements exactly the shared vocabulary', () => {
    expect(`${contract.MAJOR}.${contract.MINOR}`).toBe(vocabulary.version);
    expect(sorted(contract.BLOCK_TYPES)).toEqual(sorted(Object.keys(vocabulary.blocks)));
    expect(sorted(contract.FORMATS)).toEqual(sorted(vocabulary.formats));
    expect(sorted(contract.TONES)).toEqual(sorted(vocabulary.tones));
    expect(sorted(contract.ICONS)).toEqual(sorted(vocabulary.icons));
    expect(sorted(contract.FORM_FIELD_KINDS)).toEqual(sorted(vocabulary.form_field_kinds));
    expect(sorted(contract.SECRET_KINDS)).toEqual(sorted(vocabulary.secret_kinds));
    for (const name of Object.keys(contract.CAPABILITY_VERSIONS)) {
      expect(vocabulary.satellite_capabilities[name]).toBeTruthy();
    }
    const kinds = Object.fromEntries(Object.entries(vocabulary.file_kinds).filter(([kind]) => !kind.startsWith('_')));
    expect(contract.FILE_KINDS).toEqual(kinds);
    // change 20: a natural grid's ratio range, and a timeline's stops
    expect(contract.TIMELINE_STOPS).toBe(vocabulary.limits.timeline_stops);
    expect(contract.RATIO_RANGE).toEqual(vocabulary.media_grid_ratio);
  });

  it('every shared icon is a glyph this app can draw', () => {
    const glyphs = require('react-native-vector-icons/glyphmaps/Feather.json');
    for (const name of contract.ICONS) {
      expect(glyphs[name]).toBeDefined();
    }
  });

  it('resolves bindings', () => {
    const {context, resolve} = load('bindings.json');
    for (const {expr, expected} of resolve) {
      expect(contract.resolve(expr, context)).toEqual(expected);
    }
  });

  it('resolves route templates', () => {
    const {context, templates} = load('bindings.json');
    for (const {template, expected} of templates) {
      expect(contract.resolveTemplate(template, context)).toBe(expected);
    }
  });

  it('calls every route it resolves, whatever characters a value holds', () => {
    const {context, templates} = load('bindings.json');
    for (const {template} of templates) {
      const route = contract.resolveTemplate(template, context);
      expect([route, contract.isSafeRoute(route)]).toEqual([route, true]);
    }
  });

  it('only calls routes beneath the Satellite', () => {
    const {safe, unsafe} = load('routes.json');
    for (const route of safe) {
      expect([route, contract.isSafeRoute(route)]).toEqual([route, true]);
    }
    for (const route of unsafe) {
      expect([route, contract.isSafeRoute(route)]).toEqual([route, false]);
    }
  });

  it('formats values and decides visibility', () => {
    const {cases, visible} = load('formats.json');
    for (const {value, format, unit, options, expected} of cases) {
      expect([value, format, contract.formatValue(value, format, unit, options)]).toEqual([value, format, expected]);
    }
    for (const {value, expected} of visible) {
      expect(contract.isVisible(value)).toBe(expected);
    }
  });

  it('accepts valid documents and refuses the ones every client must refuse', () => {
    const {valid, invalid} = load('documents.json');
    for (const {name, document} of valid) {
      expect([name, contract.checkDocument(document)]).toEqual([name, null]);
    }
    for (const {name, document, client} of invalid) {
      if (client) {
        expect([name, contract.checkDocument(document) !== null]).toEqual([name, true]);
      }
    }
  });

  it('finds capability providers and reports what is missing', () => {
    const providers = {
      'files.browse': [
        {satellite: 'Off', version: 1, enabled: false, operations: {list: 'entries'}},
        {satellite: 'On', version: 1, enabled: true, operations: {list: 'entries'}},
      ],
    };
    expect(contract.findProvider(providers, 'files.browse')?.satellite).toBe('On');
    expect(contract.missingRequirements({capabilities: ['files.browse']}, providers)).toEqual([]);
    // the play action (1.2): this app offers media.audio, and plays from any audio.library provider
    const audio = {'audio.library': [{satellite: 'Anything', version: 1, enabled: true, operations: {search: 's', track: 't', resolve: 'r', artwork: 'a'}}]};
    expect(contract.missingRequirements({client: ['media.audio'], capabilities: ['audio.library']}, audio)).toEqual([]);
    expect(contract.missingRequirements({client: ['media.audio'], capabilities: ['audio.library']}, {})).toEqual([
      {kind: 'capability', name: 'audio.library'},
    ]);
    expect(contract.missingRequirements({client: ['device.biometrics'], capabilities: ['media.gallery']}, providers)).toEqual([
      {kind: 'client', name: 'device.biometrics'},
      {kind: 'capability', name: 'media.gallery'},
    ]);
  });
});

describe('natural rows and the timeline bar (change 20, shared fixtures)', () => {
  it('plays, for a choice, a list and a connection, what the shared fixture says (change 21)', () => {
    const {pick, after} = load('versions.json');
    for (const {why, choice, metered, versions, play, label} of pick) {
      expect([why, pickVersion(choice, versions, metered)]).toEqual([why, {play, label}]);
    }
    for (const {why, failed, tried, versions, next} of after) {
      expect([why, afterError(failed, versions, tried)]).toEqual([why, next]);
    }
  });

  it('gives the rows the web gives for a width, a gap, a target and ratios', () => {
    const {cases} = load('justified.json');
    for (const {name, width, gap, target, ratios, rows} of cases) {
      const got = justifyRows(ratios, width, gap, target);
      expect([name, got.length]).toEqual([name, rows.length]);
      rows.forEach(([count, height, full]: [number, number, boolean], index: number) => {
        expect([name, index, got[index].count, got[index].full]).toEqual([name, index, count, full]);
        expect(got[index].height).toBeCloseTo(height, 2);
      });
    }
    expect(clampRatio(undefined)).toBe(1);
    expect(clampRatio(3)).toBe(2.4);
    expect(clampRatio(0.2)).toBe(0.5);
    expect(clampRatio(1.25)).toBe(1.25);
  });

  it('gives the rows around an anchor the web gives (a page put above)', () => {
    const {around} = load('justified.json');
    for (const {name, width, gap, target, anchor, ratios, rows} of around) {
      const got = justifyAround(ratios, anchor, width, gap, target);
      expect([name, got.map(row => [row.count, Math.round(row.height * 100) / 100, row.full])]).toEqual([name, rows]);
    }
  });

  it("answers the bar's stops and arithmetic as the web does", () => {
    const fixture = load('timeline.json');
    const raw = fixture.stops.map(([label, cursor, mark]: [string, string | null, string]) => ({label, cursor, mark}));
    const stops = timeline.readStops(raw);
    expect(stops).toEqual(raw);
    for (const {name, extra, limit, value, answer} of fixture.readStops) {
      const input = value === undefined ? [...raw, ...(extra || [])] : value;
      expect([name, timeline.readStops(input, limit)]).toEqual([name, raw.slice(0, answer)]);
    }
    expect(timeline.readStops([{label: 'Cameras'}])).toEqual([{label: 'Cameras', cursor: null, mark: null}]);
    for (const [label, index] of fixture.stopIndex) {
      expect(timeline.stopIndex(stops, label)).toBe(index);
    }
    for (const [count, fraction, index] of fixture.stopAt) {
      expect([count, fraction, timeline.stopAt(count, fraction)]).toEqual([count, fraction, index]);
    }
    for (const [count, index, fraction] of fixture.thumbFraction) {
      expect(timeline.thumbFraction(count, index)).toBeCloseTo(fraction, 9);
    }
    for (const {height, marks} of fixture.barMarks) {
      expect(timeline.barMarks(stops, height)).toEqual(marks.map(([mark, offset]: [string, number]) => ({mark, offset})));
    }
    for (const [from, direction, to] of fixture.markStep) {
      expect([from, direction, timeline.markStep(stops, from, direction)]).toEqual([from, direction, to]);
    }
    for (const {labels, opensAt, answers} of fixture.firstLoaded) {
      for (const [label, index] of answers) {
        expect([opensAt, label, timeline.firstLoaded(labels, label, opensAt)]).toEqual([opensAt, label, index]);
      }
    }
  });
});
