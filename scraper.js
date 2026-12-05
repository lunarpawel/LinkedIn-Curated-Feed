// One refresh: visits each selected person's activity pages and adds new items to the feed.
const { spawn } = require('node:child_process');
const os = require('node:os');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { extractFromPage } = require('./extract');

const CARD = '[componentkey^="update-card-focus"]';
const ACTIVITY_PAGE = '[data-testid^="ProfileRecentActivity"]';
const PAGE_PATHS = { post: 'all', comment: 'comments' };
const IMAGE_EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

// Stops the whole run. Any other error only skips the page it happened on.
class RunAborted extends Error {}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randomBetween = ([min, max]) => min + Math.random() * (max - min);
const needsHuman = (url) => /linkedin\.com\/(login|uas\/|checkpoint|authwall)/.test(url);

const DEBUG_SETTING = '--remote-debugging-port=0';
const CHROME_START_TIMEOUT_MS = 20000;

// A Chrome opened with the debugging setting writes its port into the profile folder.
// The file stays behind after Chrome closes, so it's checked against the Chrome running now.
async function openDebuggingPort(profileDir) {
  const file = path.join(profileDir, 'DevToolsActivePort');
  if (!fs.existsSync(file)) return null;

  const [port, browserPath] = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2000) });
    const { webSocketDebuggerUrl } = await response.json();
    return browserPath && webSocketDebuggerUrl?.endsWith(browserPath) ? port : null;
  } catch {
    return null;
  }
}

async function attachToOpenChrome(profileDir) {
  const port = await openDebuggingPort(profileDir);
  if (!port) return null;
  try {
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 10000 });
    const context = browser.contexts()[0];
    const page = await context.newPage();
    // Closes only the app's own tab and disconnects. Chrome and your tabs stay open.
    const close = async () => {
      await page.close().catch(() => {});
      await browser.close().catch(() => {});
    };
    return { context, page, close };
  } catch {
    return null;
  }
}

// Chrome holds a lock in the profile folder while it runs.
function isProfileInUse(profileDir) {
  if (process.platform !== 'win32') {
    try {
      // The lock names the Chrome process holding it, which may have crashed.
      const pid = Number(fs.readlinkSync(path.join(profileDir, 'SingletonLock')).split('-').pop());
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }
  const lock = path.join(profileDir, 'lockfile');
  if (!fs.existsSync(lock)) return false;
  try {
    fs.closeSync(fs.openSync(lock, 'r+'));
    return false;
  } catch (error) {
    return ['EBUSY', 'EPERM', 'EACCES'].includes(error.code);
  }
}

// The usual places Chrome is installed. On Windows, Chrome also records its location in the profile.
function findChrome(profileDir) {
  const candidates = [];
  if (process.platform === 'win32') {
    try {
      candidates.push(fs.readFileSync(path.join(profileDir, 'Last Browser')).toString('utf16le').replace(/\0+$/, ''));
    } catch {
      // Not recorded yet.
    }
    for (const base of [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]) {
      if (base) candidates.push(path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    }
  } else if (process.platform === 'darwin') {
    const app = path.join('Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome');
    candidates.push(path.join('/Applications', app), path.join(os.homedir(), 'Applications', app));
  } else {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome');
  }
  return candidates.find((candidate) => candidate && fs.existsSync(candidate)) ?? null;
}

// Opens Chrome on the profile with the debugging setting. It stays open after the app is done.
async function spawnChrome(config, urls = []) {
  const profileDir = config.chromeProfileDir;
  const executable = config.chromePath ?? findChrome(profileDir);
  if (!executable) throw new RunAborted('Could not find Chrome on this computer. Set chromePath in config.local.json to the full path of Chrome.');

  fs.rmSync(path.join(profileDir, 'DevToolsActivePort'), { force: true });
  const args = [`--user-data-dir=${profileDir}`, DEBUG_SETTING, ...(config.chromeArgs ?? []), ...urls];
  spawn(executable, args, { detached: true, stdio: 'ignore' }).unref();

  const deadline = Date.now() + CHROME_START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(250);
    if (await openDebuggingPort(profileDir)) return;
  }
  throw new RunAborted('Chrome started but the app could not connect to it. Close Chrome and try again.');
}

const PROFILE_IN_USE =
  'but it was opened without the setting that lets the app use it. Close that Chrome window ' +
  '(it can keep running in the background, so check the system tray too), then try again. ' +
  'To open it the right way, use "Open in Chrome" in Settings, or press Refresh while it is closed.';

// Opens the app's Chrome on LinkedIn, for example to sign in the first time ("Open in Chrome" in Settings).
async function openChromeWindow(config) {
  const profileDir = config.chromeProfileDir;
  if (!profileDir) throw new RunAborted('Choose a Chrome profile in Settings first.');
  if (!fs.existsSync(profileDir)) {
    throw new RunAborted(`The Chrome profile folder ${profileDir} no longer exists. Choose a profile again in Settings.`);
  }
  if (await openDebuggingPort(profileDir)) return 'already-open';
  if (isProfileInUse(profileDir)) throw new RunAborted(`Chrome is open on ${profileDir}, ${PROFILE_IN_USE}`);
  await spawnChrome(config, ['https://www.linkedin.com/']);
  return 'opened';
}

// Uses the Chrome already open on the profile when it can. Otherwise opens it, and leaves it open.
async function launchChrome(config) {
  const profileDir = config.chromeProfileDir;
  if (!profileDir) throw new RunAborted('Choose a Chrome profile in Settings first.');
  if (!fs.existsSync(profileDir)) {
    throw new RunAborted(`The Chrome profile folder ${profileDir} no longer exists. Choose a profile again in Settings.`);
  }

  const open = await attachToOpenChrome(profileDir);
  if (open) return { ...open, attached: true };

  if (isProfileInUse(profileDir)) throw new RunAborted(`Chrome is open on ${profileDir}, ${PROFILE_IN_USE}`);

  await spawnChrome(config);
  const started = await attachToOpenChrome(profileDir);
  if (!started) throw new RunAborted('Chrome started but the app could not connect to it. Close Chrome and press Refresh again.');
  return { ...started, attached: false };
}

const SEEN_IDS_KEPT = 30;

// Activity lists are newest first, but a repost carries the original post's date, which
// can be much older. Only a non-repost can prove the list has gone past the cutoff.
function reachedCutoff(items, kind, cutoff) {
  return items.some((item) => item.time < cutoff && (kind === 'comment' || !item.repost));
}

// Where the previous read's items start on the page: everything above them is new.
const findAnchor = (items, previousIds) => items.findIndex((item) => previousIds.has(item.id));

// A repost is new when it sits above anything the previous read saw. Without a previous
// read, it's new when it sits above a post from after the cutoff.
function selectRecent(items, kind, cutoff, previousIds = new Set()) {
  if (kind === 'comment') return items.filter((item) => item.time >= cutoff);

  const anchor = findAnchor(items, previousIds);
  const newAbove = anchor >= 0 ? anchor : items.findLastIndex((item) => !item.repost && item.time >= cutoff);

  return items.flatMap((item, index) => {
    if (!item.repost) return item.time >= cutoff ? [{ ...item, sortTime: item.time }] : [];
    if (item.time < cutoff && index >= newAbove) return [];

    // Placed just above the post below it, and never before the cutoff.
    const below = items.slice(index + 1).find((other) => !other.repost);
    return [{ ...item, sortTime: Math.max(item.time, below?.time ?? 0, cutoff) }];
  });
}

function slugFromUrl(url, fallback) {
  const match = new URL(url).pathname.match(/^\/in\/([^/]+)\//);
  return match ? decodeURIComponent(match[1]).toLowerCase() : fallback;
}

async function waitForHumanCheck(page, url, { config, report }) {
  report({ waitingForHuman: true });
  try {
    await page.waitForURL((current) => !needsHuman(current.href), { timeout: config.humanCheckTimeoutMs });
  } catch {
    throw new RunAborted('LinkedIn asked for a login or check, and it was not finished in time.');
  } finally {
    report({ waitingForHuman: false });
  }
  await page.goto(url, { waitUntil: 'domcontentloaded' });
}

// Returns false for a page that loaded but has nothing on it.
async function openActivityPage(page, url, context) {
  const { config } = context;
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await sleep(2000);
  if (needsHuman(page.url())) await waitForHumanCheck(page, url, context);

  await page.waitForSelector(`${CARD}, ${ACTIVITY_PAGE}`, { timeout: config.pageLoadTimeoutMs });
  try {
    await page.waitForSelector(CARD, { timeout: config.emptyPageWaitMs });
    return true;
  } catch {
    return false;
  }
}

async function scrollDown(page) {
  await page.evaluate(() => {
    const main = document.querySelector('main#workspace') || document.querySelector('main');
    if (main && main.scrollHeight > main.clientHeight) main.scrollTop = main.scrollHeight;
    else window.scrollTo(0, document.documentElement.scrollHeight);
  });
}

async function readItems(page, kind, slug, cutoff, previousIds, context) {
  const seen = new Map();
  const warnings = [];

  for (let round = 0; ; round++) {
    const found = await page.evaluate(extractFromPage, { kind, slug });
    const before = seen.size;
    let undecoded = 0;
    for (const item of found) {
      if (item.id === null) undecoded += 1;
      else seen.set(item.id, item);
    }
    if (undecoded) warnings[0] = `${undecoded} item(s) had no readable ID`;

    const items = [...seen.values()];
    const done = reachedCutoff(items, kind, cutoff) || findAnchor(items, previousIds) >= 0 || seen.size === before;
    if (done || round === context.config.maxScrollsPerPage) {
      return {
        items: selectRecent(items, kind, cutoff, previousIds),
        seenIds: items.slice(0, SEEN_IDS_KEPT).map((item) => item.id),
        warnings,
      };
    }

    await scrollDown(page);
    await sleep(randomBetween(context.config.pauseBetweenScrollsMs));
  }
}

async function saveSnapshot(page, name, store) {
  try {
    fs.mkdirSync(store.debugDir, { recursive: true });
    fs.writeFileSync(path.join(store.debugDir, `${name}.html`), await page.content());
    await page.screenshot({ path: path.join(store.debugDir, `${name}.png`) });
  } catch {
    // A failed snapshot shouldn't hide the error that led to it.
  }
}

// LinkedIn's image links expire, so images are saved with the feed.
async function downloadImage(context, url, imageDir) {
  fs.mkdirSync(imageDir, { recursive: true });
  const name = createHash('sha1').update(url.split('?')[0]).digest('hex').slice(0, 16);
  const existing = fs.readdirSync(imageDir).find((file) => file.startsWith(`${name}.`));
  if (existing) return existing;

  const response = await context.request.get(url);
  if (!response.ok()) throw new Error(`HTTP ${response.status()}`);

  const type = (response.headers()['content-type'] ?? '').split(';')[0].trim();
  const extension = IMAGE_EXTENSIONS[type];
  if (!extension) throw new Error(`unexpected type "${type}"`);

  const file = `${name}.${extension}`;
  fs.writeFileSync(path.join(imageDir, file), await response.body());
  return file;
}

function listPages(people) {
  const pages = [];
  for (const person of people) {
    if (person.posts) pages.push({ person, kind: 'post' });
    if (person.comments) pages.push({ person, kind: 'comment' });
  }
  return pages;
}

const activityUrl = (person, kind) => `${person.url}recent-activity/${PAGE_PATHS[kind]}/`;

async function readPage(page, { person, kind }, cutoff, previousIds, context) {
  const url = activityUrl(person, kind);
  const hasItems = await openActivityPage(page, url, context);
  if (!page.url().includes('/recent-activity/')) throw new Error('the activity page is not available');
  if (!hasItems) return { items: [], seenIds: [], warnings: [] };
  return readItems(page, kind, slugFromUrl(page.url(), person.slug), cutoff, previousIds, context);
}

async function addToFeed(chrome, items, person, runAt, context) {
  const { store } = context;
  const known = new Set(store.feed.items.map((item) => item.key));
  const fresh = items.filter((item) => !known.has(`${person.id}:${item.id}`));
  const warnings = [];

  for (const item of fresh) {
    const { imageUrl, ...rest } = item;
    let image = null;
    if (imageUrl) {
      try {
        image = await downloadImage(chrome, imageUrl, store.imageDir);
      } catch (error) {
        warnings.push(`Could not save an image for ${person.name}: ${error.message}`);
      }
    }
    store.feed.items.push({
      ...rest,
      key: `${person.id}:${item.id}`,
      personId: person.id,
      image,
      sortTime: item.sortTime ?? item.time,
      runAt,
    });
  }

  if (fresh.length) await store.saveFeed();
  return { added: fresh.length, warnings };
}

function startingCutoff(feed, config, now) {
  return feed.lastRunAt ? Date.parse(feed.lastRunAt) : now - config.firstRunHoursBack * 60 * 60 * 1000;
}

const pageKey = ({ person, kind }) => `${person.id}:${kind}`;

// A page that couldn't be read keeps its older start date, so its next read catches up.
function pageCutoff(feed, entry, cutoff) {
  return Math.min(cutoff, feed.pages[pageKey(entry)]?.retryFrom ?? cutoff);
}

// Forget pages that are no longer switched on, so switching one back on starts fresh.
function forgetUnusedPages(feed, pages) {
  const used = new Set(pages.map(pageKey));
  for (const key of Object.keys(feed.pages)) {
    if (!used.has(key)) delete feed.pages[key];
  }
}

async function interruptiblePause(ms, shouldStop) {
  const end = Date.now() + ms;
  while (Date.now() < end && !shouldStop()) await sleep(Math.min(250, end - Date.now()));
}

// Every refresh that reaches LinkedIn becomes the start date for the next one.
async function runScrape({ store, config, launch = launchChrome, report = () => {}, shouldStop = () => false }) {
  const { feed } = store;
  const pages = listPages(store.connections.people);
  const startedAt = new Date();
  const runAt = startedAt.toISOString();
  const cutoff = startingCutoff(feed, config, startedAt.getTime());
  const context = { store, config, report };
  const result = { added: 0, failures: [], warnings: [], stopped: false, error: null };
  const read = new Set();
  let reachedLinkedIn = false;

  forgetUnusedPages(feed, pages);
  report({ total: pages.length, done: 0 });

  let session;
  try {
    session = await launch(config);
    const { page } = session;
    report({ attached: session.attached });
    reachedLinkedIn = true;

    for (const [index, entry] of pages.entries()) {
      if (shouldStop()) {
        result.stopped = true;
        break;
      }
      report({ done: index, current: { name: entry.person.name, kind: entry.kind } });

      const key = pageKey(entry);
      try {
        const previousIds = new Set(feed.pages[key]?.seenIds ?? []);
        const { items, seenIds, warnings } = await readPage(page, entry, pageCutoff(feed, entry, cutoff), previousIds, context);
        const outcome = await addToFeed(session.context, items, entry.person, runAt, context);
        feed.pages[key] = { seenIds: seenIds.length ? seenIds : feed.pages[key]?.seenIds ?? [] };
        read.add(key);
        result.added += outcome.added;
        result.warnings.push(...warnings.map((text) => `${entry.person.name}: ${text}`), ...outcome.warnings);
      } catch (error) {
        if (error instanceof RunAborted) throw error;
        if (page.isClosed()) throw new RunAborted('The Chrome tab the app was using was closed.');
        await saveSnapshot(page, `${entry.person.id}-${entry.kind}`, store);
        const message = error.name === 'TimeoutError' ? 'the page did not load in time' : error.message.split('\n')[0];
        result.failures.push({ name: entry.person.name, kind: entry.kind, message });
      }

      report({ done: index + 1 });
      if (index < pages.length - 1) await interruptiblePause(randomBetween(config.pauseBetweenPagesMs), shouldStop);
    }
  } catch (error) {
    if (!(error instanceof RunAborted)) throw error;
    result.error = error.message;
  } finally {
    await session?.close().catch(() => {});
  }

  if (reachedLinkedIn) {
    for (const entry of pages) {
      const key = pageKey(entry);
      if (!read.has(key)) feed.pages[key] = { ...feed.pages[key], retryFrom: pageCutoff(feed, entry, cutoff) };
    }
    feed.lastRunAt = runAt;
    await store.saveFeed();
  }
  return result;
}

module.exports = { runScrape, launchChrome, openChromeWindow, openDebuggingPort, RunAborted, listPages, reachedCutoff, selectRecent, startingCutoff, pageCutoff };
