const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

// A home folder of its own, so the main Chrome folder can be faked safely.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'feed-home-'));
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.LOCALAPPDATA = path.join(home, 'AppData', 'Local');
const { resolveProfileDir, loadSettings, mainChromeFolders, suggestedProfileDir } = require('../profile');

const chromeFolder = (dir) => {
  fs.mkdirSync(path.join(dir, 'Default'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Local State'), '{}');
  return dir;
};

test('a new profile folder is created', () => {
  const dir = path.join(home, 'new-profile');
  assert.equal(resolveProfileDir(dir, 'new'), dir);
  assert.ok(fs.statSync(dir).isDirectory());
  assert.equal(resolveProfileDir(` "${dir}" `, 'new'), dir, 'quotes and spaces from a pasted path are ignored');
});

test('the suggested folder is in the home folder', () => {
  assert.equal(path.dirname(suggestedProfileDir()), home);
});

test('a folder with other files in it is not taken over', () => {
  const dir = path.join(home, 'documents');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
  assert.throws(() => resolveProfileDir(dir, 'new'), /already has other files/);
});

test('relative paths and empty input are refused', () => {
  assert.throws(() => resolveProfileDir('profile', 'new'), /full path/);
  assert.throws(() => resolveProfileDir('  ', 'new'), /Enter a folder/);
});

test('an existing profile must be a Chrome profile folder', () => {
  assert.throws(() => resolveProfileDir(path.join(home, 'missing'), 'existing'), /doesn't exist/);
  const empty = path.join(home, 'empty');
  fs.mkdirSync(empty);
  assert.throws(() => resolveProfileDir(empty, 'existing'), /isn't a Chrome profile folder/);
  const dir = chromeFolder(path.join(home, 'feed-chrome'));
  assert.equal(resolveProfileDir(dir, 'existing'), dir);
});

test("the Profile Path from chrome://version is turned into Chrome's folder", () => {
  const dir = chromeFolder(path.join(home, 'pasted'));
  assert.equal(resolveProfileDir(path.join(dir, 'Default'), 'existing'), dir);
  fs.mkdirSync(path.join(dir, 'Profile 2'));
  assert.equal(resolveProfileDir(path.join(dir, 'Profile 2'), 'existing'), dir);
});

test("Chrome's main profile folder is refused, including its Default profile", () => {
  const main = chromeFolder(mainChromeFolders()[0]);
  assert.throws(() => resolveProfileDir(main, 'existing'), /main Chrome profile folder/);
  assert.throws(() => resolveProfileDir(path.join(main, 'Default'), 'existing'), /main Chrome profile folder/);
  assert.throws(() => resolveProfileDir(path.join(main, 'Elsewhere'), 'new'), /main Chrome profile folder/);
});

test('a profile set in config.local.json by an earlier version is carried over once', () => {
  const dataDir = fs.mkdtempSync(path.join(home, 'data-'));
  assert.deepEqual(loadSettings(dataDir, {}), { chromeProfileDir: null });
  assert.ok(!fs.existsSync(path.join(dataDir, 'settings.json')), 'nothing saved when there is nothing to carry over');

  assert.equal(loadSettings(dataDir, { chromeProfileDir: 'C:\\old' }).chromeProfileDir, 'C:\\old');
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ chromeProfileDir: null }));
  assert.equal(loadSettings(dataDir, { chromeProfileDir: 'C:\\old' }).chromeProfileDir, null, 'a removed profile stays removed');
});
