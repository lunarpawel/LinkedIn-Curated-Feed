// Settings you may want to change. Restart the app after editing.
//
// To change a setting only on your computer, put it in config.local.json next to this file,
// for example: { "pauseBetweenPagesMs": [10000, 30000] }
// config.local.json is not part of the published code, so personal paths belong there.
//
// The Chrome profile isn't set here: you choose it in the app, under Settings.
const fs = require('node:fs');
const path = require('node:path');

const LOCAL_FILE = path.join(__dirname, 'config.local.json');

function readLocalSettings() {
  if (!fs.existsSync(LOCAL_FILE)) return {};
  try {
    return JSON.parse(fs.readFileSync(LOCAL_FILE, 'utf8'));
  } catch (error) {
    throw new Error(`config.local.json is not valid JSON: ${error.message}`);
  }
}

const local = readLocalSettings();

module.exports = {
  port: 3210,

  // Full path to Chrome, only needed if the app can't find it by itself.
  chromePath: null,

  // Where your people list, feed and saved images are kept.
  dataDir: path.join(__dirname, 'data'),

  // Each refresh reads what's new since the previous refresh. With no previous refresh,
  // it looks back this many hours.
  firstRunHoursBack: 48,

  // Random pause between LinkedIn page loads and between scrolls on a page.
  pauseBetweenPagesMs: [5000, 25000],
  pauseBetweenScrollsMs: [1000, 3000],
  maxScrollsPerPage: 2,

  pageLoadTimeoutMs: 20000,
  // How long a page that has loaded gets to show its first item before it counts as empty.
  emptyPageWaitMs: 8000,
  // How long a run waits for you to finish a login or security check in the Chrome window.
  humanCheckTimeoutMs: 3 * 60 * 1000,

  // How many refreshes the feed shows at first. "Show earlier refresh" adds one more at a time.
  refreshesShown: 2,

  ...local,
};

// Used by the tests to keep their data apart from yours.
if (process.env.FEED_DATA_DIR) module.exports.dataDir = process.env.FEED_DATA_DIR;
