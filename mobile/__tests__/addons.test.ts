import {describeInstall, installUrl} from '../src/satellites/addons';

/** Installing an add-on from a .zip: the endpoint and the answers, the same words as Mission Control's. */
describe('add-on install', () => {
  it('says a new add-on is ready and needs a restart', () => {
    expect(describeInstall(200, {name: 'Organizer', version: '1.0.0', type: 'link', folder: 'organizer', update: false})).toBe(
      'Organizer 1.0.0 (link add-on) is ready. Restart StarCore to install it.',
    );
  });

  it('says an update is ready', () => {
    expect(describeInstall(200, {name: 'Organizer', version: '2.0.0', type: 'native', folder: 'organizer', update: true})).toBe(
      'Organizer 2.0.0 (native add-on) is ready. Restart StarCore to update it.',
    );
  });

  it("gives the server's sentence for a refusal", () => {
    expect(describeInstall(409, {error: "'Notes' is already the name of an official Satellite"})).toBe(
      "'Notes' is already the name of an official Satellite",
    );
  });

  it('says so when nothing came back', () => {
    expect(describeInstall(0, null)).toBe('Sending the add-on failed.');
    expect(describeInstall(502, null)).toBe('Sending the add-on failed (status 502).');
  });

  it("builds the endpoint's address with the file's name", () => {
    expect(installUrl('http://h', 'a b.zip')).toBe('http://h/api/catalog/addons?name=a%20b.zip');
  });
});
