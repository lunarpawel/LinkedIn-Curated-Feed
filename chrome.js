// npm run chrome: opens Chrome on the profile chosen in the app's Settings, in a way refreshes
// can use. The same as "Open in Chrome" in Settings, for when the app isn't running.
const config = require('./config');
const { loadSettings } = require('./profile');
const { openChromeWindow } = require('./scraper');

const { chromeProfileDir } = loadSettings(config.dataDir, config);

if (!chromeProfileDir) {
  console.error('No Chrome profile chosen yet. Start the app with "npm start" and choose one in Settings.');
  process.exitCode = 1;
} else {
  openChromeWindow({ ...config, chromeProfileDir })
    .then((outcome) => {
      if (outcome === 'already-open') console.log(`Chrome is already open on ${chromeProfileDir}, and refreshes can use it.`);
      else console.log(`Opened Chrome on ${chromeProfileDir}. Sign in to LinkedIn there if you haven't yet.`);
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
