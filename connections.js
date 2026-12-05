// People come only from LinkedIn's own Connections.csv export (Settings > Data privacy >
// Get a copy of your data), never from your LinkedIn account. Uploads only add people who
// aren't in the list yet, matched by their LinkedIn URL, because names repeat and can change.
const { randomUUID } = require('node:crypto');

// Columns of LinkedIn's export, in lower case. Change these if LinkedIn renames them.
const COLUMNS = {
  firstName: ['first name'],
  lastName: ['last name'],
  url: ['url'],
};

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      rows.push([...row, field]);
      row = [];
      field = '';
    } else if (char !== '\r') {
      field += char;
    }
  }

  if (field || row.length) rows.push([...row, field]);
  return rows;
}

const columnIndex = (header, names) => header.findIndex((cell) => names.includes(cell));

// LinkedIn's own export starts with a few lines of notes, so the header is searched for.
function findHeader(rows) {
  for (let index = 0; index < Math.min(rows.length, 20); index++) {
    const header = rows[index].map((cell) => cell.trim().toLowerCase());
    const columns = {
      firstName: columnIndex(header, COLUMNS.firstName),
      lastName: columnIndex(header, COLUMNS.lastName),
      url: columnIndex(header, COLUMNS.url),
    };
    if (Object.values(columns).every((column) => column >= 0)) return { index, columns };
  }
  return null;
}

function parseProfileUrl(value) {
  try {
    const url = new URL(value.trim());
    const match = url.pathname.match(/^\/in\/([^/]+)\/?$/);
    if (!match || !/(^|\.)linkedin\.com$/.test(url.hostname)) return null;
    const slug = decodeURIComponent(match[1]).toLowerCase();
    return { slug, url: `https://www.linkedin.com/in/${encodeURIComponent(slug)}/` };
  } catch {
    return null;
  }
}

function parseConnections(text) {
  const rows = parseCsv(text.replace(/^﻿/, ''));
  const header = findHeader(rows);
  if (!header) {
    throw new Error("This isn't LinkedIn's Connections.csv export. It needs the First Name, Last Name and URL columns.");
  }

  const { firstName, lastName, url } = header.columns;
  const bySlug = new Map();
  let skipped = 0;
  let duplicates = 0;

  for (const row of rows.slice(header.index + 1)) {
    if (row.every((cell) => !cell.trim())) continue;

    // LinkedIn leaves the URL blank for people who hid or closed their accounts.
    const fullName = `${row[firstName] ?? ''} ${row[lastName] ?? ''}`;
    const profile = parseProfileUrl(row[url] ?? '');
    if (!profile || !fullName?.trim()) {
      skipped += 1;
    } else if (bySlug.has(profile.slug)) {
      duplicates += 1;
    } else {
      bySlug.set(profile.slug, { ...profile, name: fullName.replace(/\s+/g, ' ').trim() });
    }
  }

  if (!bySlug.size) throw new Error('This file has no usable connections.');
  return { entries: [...bySlug.values()], skipped, duplicates };
}

const isFollowed = (person) => person.posts || person.comments;

// Only people not in the list yet are added. Everyone already there stays as they are.
function diffConnections(people, entries) {
  const known = new Map(people.map((person) => [person.slug, person]));
  return {
    added: entries.filter((entry) => !known.has(entry.slug)),
    existing: entries.filter((entry) => known.has(entry.slug)).length,
    // People you added by hand who are connections now.
    connected: entries.map((entry) => known.get(entry.slug)).filter((person) => person?.source === 'manual'),
  };
}

function applyDiff(connections, diff, now) {
  for (const entry of diff.added) {
    connections.people.push({
      id: randomUUID(),
      slug: entry.slug,
      name: entry.name,
      url: entry.url,
      posts: false,
      comments: false,
      source: 'connection',
      addedAt: now,
    });
  }
  for (const person of diff.connected) person.source = 'connection';
  connections.lastImportAt = now;
}

function summarizeDiff(diff, parsed) {
  return {
    inFile: parsed.entries.length,
    skipped: parsed.skipped,
    duplicates: parsed.duplicates,
    added: diff.added.map((entry) => entry.name),
    existing: diff.existing,
    connected: diff.connected.map((person) => person.name),
  };
}

// Removes everyone you don't follow. People you follow are never deleted.
function deleteConnections(connections) {
  const before = connections.people.length;
  connections.people = connections.people.filter(isFollowed);
  return { deleted: before - connections.people.length, kept: connections.people.length };
}

// Data saved by earlier versions tracked people that dropped out of an upload. That's gone:
// everyone uploaded stays until you delete connections.
function migratePeople(connections) {
  delete connections.importCount;
  for (const person of connections.people) {
    delete person.status;
    delete person.removedAt;
    delete person.addedInImport;
    person.source ??= 'connection';
  }
  return connections;
}

class PersonError extends Error {
  constructor(message, person) {
    super(message);
    this.person = person;
  }
}

// Someone you follow who isn't a connection. Posts start switched on, since that's why you add them.
function addManualPerson(connections, { name, url }, now) {
  const profile = parseProfileUrl(String(url ?? ''));
  if (!profile) throw new PersonError('That is not a LinkedIn profile link. It should look like https://www.linkedin.com/in/name/.');
  const cleanName = String(name ?? '').replace(/\s+/g, ' ').trim();
  if (!cleanName) throw new PersonError('Add a name, so you can find them in the list.');

  const existing = connections.people.find((person) => person.slug === profile.slug);
  if (existing) throw new PersonError(`${existing.name} is already in your list.`, existing);

  const person = { id: randomUUID(), ...profile, name: cleanName, posts: true, comments: false, source: 'manual', addedAt: now };
  connections.people.push(person);
  return person;
}

module.exports = {
  parseCsv,
  parseConnections,
  diffConnections,
  applyDiff,
  summarizeDiff,
  deleteConnections,
  migratePeople,
  addManualPerson,
  PersonError,
};
