// Keeps the app's data in memory and saves it to JSON files in the data folder.
const fs = require('node:fs');
const path = require('node:path');
const { migratePeople } = require('./connections');
const { loadSettings, SETTINGS_FILE } = require('./profile');

const EMPTY_CONNECTIONS = { lastImportAt: null, people: [] };
const EMPTY_FEED = { lastRunAt: null, items: [], pages: {} };
const RETRYABLE_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RENAME_ATTEMPTS = 8;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return structuredClone(fallback);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// Dropbox can briefly lock a file while syncing it, so the final rename is retried.
async function writeJson(file, value) {
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2));

  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(temporary, file);
      return;
    } catch (error) {
      if (!RETRYABLE_CODES.has(error.code) || attempt === RENAME_ATTEMPTS) throw error;
      await sleep(100 * attempt);
    }
  }
}

function createStore(dataDir, config = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const connectionsFile = path.join(dataDir, 'connections.json');
  const feedFile = path.join(dataDir, 'feed.json');

  const feed = readJson(feedFile, EMPTY_FEED);
  feed.pages ??= {};
  // Items saved before refreshes were tracked all came from the last refresh.
  for (const item of feed.items) item.runAt ??= feed.lastRunAt;

  const store = {
    connections: migratePeople(readJson(connectionsFile, EMPTY_CONNECTIONS)),
    feed,
    imageDir: path.join(dataDir, 'images'),
    debugDir: path.join(dataDir, 'debug'),
    saveConnections: () => enqueue(connectionsFile, () => store.connections),
    saveFeed: () => enqueue(feedFile, () => store.feed),
    settings: loadSettings(dataDir, config),
    saveSettings: () => enqueue(path.join(dataDir, SETTINGS_FILE), () => store.settings),
  };

  let queue = Promise.resolve();
  function enqueue(file, getValue) {
    const write = queue.then(() => writeJson(file, getValue()));
    queue = write.catch(() => {});
    return write;
  }

  return store;
}

module.exports = { createStore };
