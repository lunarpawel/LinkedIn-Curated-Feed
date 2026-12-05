// The local app: serves the pages and data on this computer only.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const defaultConfig = require('./config');
const {
  parseConnections,
  diffConnections,
  applyDiff,
  summarizeDiff,
  deleteConnections,
  addManualPerson,
  PersonError,
} = require('./connections');
const { runScrape, listPages, openChromeWindow, openDebuggingPort, RunAborted } = require('./scraper');
const { ProfileError, suggestedProfileDir, resolveProfileDir } = require('./profile');
const { createStore } = require('./store');

const MAX_BODY_BYTES = 10 * 1024 * 1024;
const PUBLIC_DIR = path.join(__dirname, 'public');
const PUBLIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};
const IMAGE_TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };

// The page shows text copied from LinkedIn, so it only ever runs this app's own script,
// and other sites can't load it in a frame.
const PAGE_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) reject(new HttpError(413, 'This file is too large.'));
      else chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req) {
  try {
    return JSON.parse(await readBody(req));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, 'That request was not valid JSON.');
  }
}

function sendJson(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(value));
}

function peoplePayload({ connections }) {
  return { lastImportAt: connections.lastImportAt, people: connections.people };
}

// One tab of the feed, as refreshes newest first. Only the newest `shown` refreshes are sent,
// plus a summary of the next older one for the "show earlier" button.
function feedTab({ connections, feed }, kind, switchName, shown) {
  const people = new Map(connections.people.map((person) => [person.id, person]));
  const byRun = new Map();
  for (const item of feed.items) {
    if (item.kind !== kind || !people.get(item.personId)?.[switchName]) continue;
    const runAt = item.runAt ?? '';
    if (!byRun.has(runAt)) byRun.set(runAt, []);
    byRun.get(runAt).push(item);
  }

  // ISO dates sort as text. Items from before refreshes were tracked ('') come last.
  const runs = [...byRun.keys()].sort().reverse();
  const latest = [feed.lastRunAt ?? '', runs[0] ?? ''].sort().at(-1);
  const groups = runs.map((runAt) => ({ runAt: runAt || null, items: byRun.get(runAt) }));
  // A latest refresh that found nothing for this tab still gets its own divider.
  if (latest && latest !== runs[0]) groups.unshift({ runAt: latest, items: [] });

  const decorate = (item) => {
    const person = people.get(item.personId);
    return { ...item, personName: person.name, personUrl: person.url };
  };
  const next = groups[shown];
  return {
    groups: groups.slice(0, shown).map((group) => ({
      runAt: group.runAt,
      latest: Boolean(latest) && group.runAt === latest,
      items: group.items.sort((a, b) => b.sortTime - a.sortTime).map(decorate),
    })),
    next: next ? { runAt: next.runAt, count: next.items.length } : null,
  };
}

function feedPayload(store, { posts, comments }) {
  return {
    lastRunAt: store.feed.lastRunAt,
    posts: feedTab(store, 'post', 'posts', posts),
    comments: feedTab(store, 'comment', 'comments', comments),
  };
}

const refreshCount = (value, fallback) => {
  const count = Number.parseInt(value ?? '', 10);
  return Number.isInteger(count) && count > 0 ? Math.min(count, 10000) : fallback;
};

function createRefresh({ store, config, launch }) {
  const idle = () => ({ running: false, stopping: false, total: 0, done: 0, current: null, waitingForHuman: false, attached: null });
  let status = { ...idle(), result: null };

  function start() {
    if (status.running) throw new HttpError(409, 'A refresh is already running.');
    if (!store.settings.chromeProfileDir) throw new HttpError(400, 'Choose a Chrome profile in Settings first.');
    if (!listPages(store.connections.people).length) {
      throw new HttpError(400, 'Turn on Posts or Comments for someone in People first.');
    }

    status = { ...idle(), running: true, result: null };
    runScrape({
      store,
      config: { ...config, chromeProfileDir: store.settings.chromeProfileDir },
      launch,
      report: (update) => Object.assign(status, update),
      shouldStop: () => status.stopping,
    })
      .catch((error) => ({ added: 0, failures: [], warnings: [], stopped: false, error: error.message }))
      .then((result) => {
        status = { ...idle(), result };
      });
  }

  return {
    start,
    stop: () => {
      if (status.running) status.stopping = true;
    },
    status: () => status,
    running: () => status.running,
  };
}

async function settingsPayload({ settings }) {
  const dir = settings.chromeProfileDir;
  return {
    chromeProfileDir: dir,
    suggestedProfileDir: suggestedProfileDir(),
    profileExists: Boolean(dir) && fs.existsSync(dir),
    chromeOpen: Boolean(dir) && Boolean(await openDebuggingPort(dir)),
  };
}

function isAllowed(req, port) {
  const allowed = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
  if (!allowed.has(req.headers.host)) return false;
  if (req.method === 'GET') return true;
  try {
    return allowed.has(new URL(req.headers.origin).host);
  } catch {
    return false;
  }
}

function createApp({ config = defaultConfig, launch } = {}) {
  const store = createStore(config.dataDir, config);
  const refresh = createRefresh({ store, config, launch });

  async function route(req, res, url) {
    const { pathname } = url;
    const key = `${req.method} ${pathname}`;

    if (req.method === 'GET' && PUBLIC_FILES[pathname]) {
      const [file, type] = PUBLIC_FILES[pathname];
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', ...PAGE_HEADERS });
      return res.end(fs.readFileSync(path.join(PUBLIC_DIR, file)));
    }

    const image = pathname.match(/^\/images\/([0-9a-f]{16})\.(jpg|png|webp|gif)$/);
    if (req.method === 'GET' && image) {
      const file = path.join(store.imageDir, `${image[1]}.${image[2]}`);
      if (!fs.existsSync(file)) throw new HttpError(404, 'Image not found.');
      res.writeHead(200, { 'Content-Type': IMAGE_TYPES[image[2]] });
      return res.end(fs.readFileSync(file));
    }

    if (key === 'GET /api/people') return sendJson(res, 200, peoplePayload(store));
    if (key === 'GET /api/feed') {
      const shown = {
        posts: refreshCount(url.searchParams.get('posts'), config.refreshesShown),
        comments: refreshCount(url.searchParams.get('comments'), config.refreshesShown),
      };
      return sendJson(res, 200, feedPayload(store, shown));
    }
    if (key === 'GET /api/refresh') return sendJson(res, 200, refresh.status());

    if (key === 'GET /api/settings') return sendJson(res, 200, await settingsPayload(store));

    if (key === 'PUT /api/settings/profile' || key === 'DELETE /api/settings/profile') {
      if (refresh.running()) throw new HttpError(409, 'Wait for the refresh to finish, or stop it, before changing the profile.');
      if (key.startsWith('PUT')) {
        const { path: folder, mode } = await readJson(req);
        try {
          store.settings.chromeProfileDir = resolveProfileDir(folder, mode === 'existing' ? 'existing' : 'new');
        } catch (error) {
          if (!(error instanceof ProfileError)) throw error;
          throw new HttpError(400, error.message);
        }
      } else {
        // Only the app's setting is cleared. The folder, and the sign-in in it, stay on disk.
        store.settings.chromeProfileDir = null;
      }
      await store.saveSettings();
      return sendJson(res, 200, await settingsPayload(store));
    }

    if (key === 'POST /api/chrome/open') {
      try {
        const outcome = await openChromeWindow({ ...config, chromeProfileDir: store.settings.chromeProfileDir });
        return sendJson(res, 200, { outcome });
      } catch (error) {
        if (!(error instanceof RunAborted)) throw error;
        throw new HttpError(409, error.message);
      }
    }

    if (key === 'POST /api/refresh') {
      refresh.start();
      return sendJson(res, 202, refresh.status());
    }
    if (key === 'POST /api/refresh/stop') {
      refresh.stop();
      return sendJson(res, 202, refresh.status());
    }

    if (key === 'POST /api/import/preview' || key === 'POST /api/import/apply') {
      const parsed = parseConnectionsOr400(await readBody(req));
      const diff = diffConnections(store.connections.people, parsed.entries);
      const summary = summarizeDiff(diff, parsed);
      if (key.endsWith('apply')) {
        applyDiff(store.connections, diff, new Date().toISOString());
        await store.saveConnections();
      }
      return sendJson(res, 200, summary);
    }

    if (key === 'POST /api/people') {
      let added;
      try {
        added = addManualPerson(store.connections, await readJson(req), new Date().toISOString());
      } catch (error) {
        if (!(error instanceof PersonError)) throw error;
        throw new HttpError(error.person ? 409 : 400, error.message);
      }
      await store.saveConnections();
      return sendJson(res, 201, added);
    }

    if (key === 'DELETE /api/connections') {
      const outcome = deleteConnections(store.connections);
      await store.saveConnections();
      return sendJson(res, 200, outcome);
    }

    const person = pathname.match(/^\/api\/people\/([0-9a-f-]{36})$/);
    if (req.method === 'PATCH' && person) {
      const target = store.connections.people.find((p) => p.id === person[1]);
      if (!target) throw new HttpError(404, 'Person not found.');
      const body = await readJson(req);
      for (const name of ['posts', 'comments']) {
        if (typeof body[name] === 'boolean') target[name] = body[name];
      }
      await store.saveConnections();
      return sendJson(res, 200, target);
    }

    throw new HttpError(404, 'Not found.');
  }

  function parseConnectionsOr400(text) {
    try {
      return parseConnections(text);
    } catch (error) {
      throw new HttpError(400, error.message);
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!isAllowed(req, server.address().port)) throw new HttpError(403, 'Not allowed.');
      await route(req, res, new URL(req.url, 'http://localhost'));
    } catch (error) {
      if (res.headersSent) return res.destroy();
      const status = error.status ?? 500;
      if (status === 500) console.error(error);
      sendJson(res, status, { error: status === 500 ? 'Something went wrong. See the terminal.' : error.message });
    }
  });

  return { server, store };
}

// Opens the app in your usual browser. If that doesn't work, the address is printed above.
function openInBrowser(url) {
  const [command, args] = {
    win32: ['cmd', ['/c', 'start', '', url]],
    darwin: ['open', [url]],
  }[process.platform] ?? ['xdg-open', [url]];
  spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

if (require.main === module) {
  const { server } = createApp();
  const url = `http://localhost:${defaultConfig.port}`;

  server.on('error', (error) => {
    if (error.code !== 'EADDRINUSE') throw error;
    console.error(`Port ${defaultConfig.port} is in use. The app may already be running at ${url}`);
    process.exit(1);
  });

  server.listen(defaultConfig.port, '127.0.0.1', () => {
    console.log(`Curated feed is running at ${url}\nPress Ctrl+C to stop it.`);
    openInBrowser(url);
  });
}

module.exports = { createApp };
