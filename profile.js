// Which Chrome profile the app uses to read LinkedIn. It's chosen in Settings and kept in
// data/settings.json. A Chrome profile here is a folder Chrome is started with
// (--user-data-dir), so choosing one means giving that folder.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

class ProfileError extends Error {}

const SETTINGS_FILE = 'settings.json';
const PROFILE_SUBFOLDER = /^(Default|Profile \d+|Guest Profile|System Profile)$/i;

// Suggested folder for a new profile used only by this app.
const suggestedProfileDir = () => path.join(os.homedir(), 'curated-feed-chrome-profile');

// Chrome's own main profile folders. Since Chrome 136, Chrome ignores the debugging setting the
// app needs whenever it runs on one of these, so they can't be used.
function mainChromeFolders() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    return ['Chrome', 'Chrome Beta', 'Chrome SxS'].map((name) => path.join(local, 'Google', name, 'User Data'));
  }
  if (process.platform === 'darwin') {
    const base = path.join(home, 'Library', 'Application Support', 'Google');
    return ['Chrome', 'Chrome Beta', 'Chrome Canary'].map((name) => path.join(base, name));
  }
  return ['google-chrome', 'google-chrome-beta', 'google-chrome-unstable'].map((name) => path.join(home, '.config', name));
}

const comparable = (dir) => {
  const resolved = path.resolve(dir);
  return process.platform === 'win32' || process.platform === 'darwin' ? resolved.toLowerCase() : resolved;
};

function isInside(dir, parent) {
  const relative = path.relative(comparable(parent), comparable(dir));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

const isChromeFolder = (dir) => fs.existsSync(path.join(dir, 'Local State'));

function cleanInput(value) {
  let text = String(value ?? '').trim().replace(/^["']|["']$/g, '').trim();
  if (text === '~' || text.startsWith('~/') || text.startsWith('~\\')) text = path.join(os.homedir(), text.slice(1));
  return text;
}

// Checks a folder someone typed or pasted, and returns the folder Chrome should be started with.
// mode 'new': the app creates the folder (or reuses an empty one, or one it made before).
// mode 'existing': the folder must already be a Chrome profile folder.
function resolveProfileDir(input, mode) {
  const text = cleanInput(input);
  if (!text) throw new ProfileError('Enter a folder.');
  if (!path.isAbsolute(text)) {
    throw new ProfileError(`Enter the full path of the folder, for example ${suggestedProfileDir()}.`);
  }

  let dir = path.resolve(text);
  // chrome://version shows the profile inside the folder (…\Default). Chrome needs the folder above it.
  if (PROFILE_SUBFOLDER.test(path.basename(dir)) && isChromeFolder(path.dirname(dir))) dir = path.dirname(dir);

  if (mainChromeFolders().some((main) => isInside(dir, main))) {
    throw new ProfileError(
      "That's your main Chrome profile folder. Chrome doesn't let other programs control it, so the app can't use it. " +
        'Create a new profile for the app instead.',
    );
  }

  const exists = fs.existsSync(dir);
  if (exists && !fs.statSync(dir).isDirectory()) throw new ProfileError('That is a file, not a folder.');

  if (mode === 'existing') {
    if (!exists) throw new ProfileError("That folder doesn't exist. Check the path, or create a new profile instead.");
    if (!isChromeFolder(dir)) {
      throw new ProfileError(
        "That folder isn't a Chrome profile folder. In that Chrome, open chrome://version and copy the Profile Path.",
      );
    }
    return dir;
  }

  if (exists && !isChromeFolder(dir) && fs.readdirSync(dir).length > 0) {
    throw new ProfileError('That folder already has other files in it. Choose a new or empty folder.');
  }
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Earlier versions took the profile from config.local.json. That value is carried over once,
// the first time settings are saved, so an existing setup keeps working.
function loadSettings(dataDir, config = {}) {
  const file = path.join(dataDir, SETTINGS_FILE);
  if (fs.existsSync(file)) return { chromeProfileDir: null, ...JSON.parse(fs.readFileSync(file, 'utf8')) };

  const settings = { chromeProfileDir: config.chromeProfileDir ?? null };
  if (settings.chromeProfileDir) {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(settings, null, 2));
  }
  return settings;
}

module.exports = { ProfileError, SETTINGS_FILE, suggestedProfileDir, mainChromeFolders, resolveProfileDir, loadSettings };
