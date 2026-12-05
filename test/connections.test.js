const assert = require('node:assert');
const { test } = require('node:test');
const {
  parseCsv,
  parseConnections,
  diffConnections,
  applyDiff,
  summarizeDiff,
  deleteConnections,
  migratePeople,
  addManualPerson,
} = require('../connections');

// The start of LinkedIn's own Connections.csv export.
const NOTES = 'Notes:\r\n"When exporting your connection data, you may notice that some of the email addresses are missing."\r\n\r\n';
const HEADER = 'First Name,Last Name,URL,Email Address,Company,Position,Connected On\r\n';
const row = (first, last, slug) => `${first},${last},https://www.linkedin.com/in/${slug},,Acme,CEO,01 Jan 2026\r\n`;
const parse = (...rows) => parseConnections(NOTES + HEADER + rows.join(''));

function upload(connections, parsed, now = 'T') {
  const diff = diffConnections(connections.people, parsed.entries);
  applyDiff(connections, diff, now);
  return diff;
}

const start = (...rows) => {
  const connections = { lastImportAt: null, people: [] };
  upload(connections, parse(...rows), 'T1');
  return connections;
};
const person = (connections, slug) => connections.people.find((p) => p.slug === slug);

test('parses quotes, commas, a BOM and Windows line endings', () => {
  assert.deepEqual(parseCsv('a,"b, c"\r\n"say ""hi""",d\r\n'), [['a', 'b, c'], ['say "hi"', 'd']]);
  const parsed = parseConnections(`﻿${NOTES}${HEADER}"Zofia","Przykład, MBA",https://www.linkedin.com/in/zofia-example,,,,\r\n`);
  assert.equal(parsed.entries[0].name, 'Zofia Przykład, MBA');
});

test("reads LinkedIn's export: notes first, extra spaces, blank URLs for hidden accounts", () => {
  const parsed = parse(row('Ann ', 'Lee', 'annlee'), row('Bob', 'Ray', ''), '');
  assert.deepEqual(parsed.entries.map((entry) => entry.name), ['Ann Lee']);
  assert.equal(parsed.skipped, 1);
});

test('normalises encoded and mixed-case URLs to one slug', () => {
  const { entries } = parse(row('Ola', 'P', 'ola-przyk%C5%82ad-12'), row('Ann', 'B', 'AnnB'));
  assert.deepEqual(entries.map((entry) => entry.slug), ['ola-przykład-12', 'annb']);
  assert.equal(entries[0].url, 'https://www.linkedin.com/in/ola-przyk%C5%82ad-12/');
});

test('rejects anything that is not the LinkedIn export', () => {
  assert.throws(() => parseConnections('Name,Profile URL\nAnn,https://www.linkedin.com/in/ann/\n'), /Connections\.csv export/);
  assert.throws(() => parseConnections(NOTES + HEADER), /no usable/);
});

test('counts duplicates', () => {
  const parsed = parse(row('Ann', 'Lee', 'ann'), row('Ann', 'Lee', 'ann'));
  assert.equal(parsed.entries.length, 1);
  assert.equal(parsed.duplicates, 1);
});

test('new people start with both switches off', () => {
  const connections = start(row('Ann', 'Lee', 'ann'));
  assert.deepEqual([person(connections, 'ann').posts, person(connections, 'ann').comments, person(connections, 'ann').source], [false, false, 'connection']);
});

test('a second upload only adds people who are not in the list yet', () => {
  const connections = start(row('Ann', 'Lee', 'ann'), row('Bob', 'Ray', 'bob'));
  const ann = person(connections, 'ann');
  ann.posts = true;

  const parsed = parse(row('Ann', 'Lee-Smith', 'ann'), row('Cid', 'Moe', 'cid'));
  const diff = upload(connections, parsed, 'T2');

  assert.deepEqual(summarizeDiff(diff, parsed).added, ['Cid Moe']);
  assert.equal(summarizeDiff(diff, parsed).existing, 1);
  assert.equal(person(connections, 'ann'), ann, 'same record');
  assert.equal(ann.posts, true);
  assert.equal(ann.name, 'Ann Lee', 'existing people are left as they are');
  assert.ok(person(connections, 'bob'), 'people missing from the new file stay');
  assert.equal(connections.people.length, 3);
});

test('uploading the same file twice adds nothing', () => {
  const connections = start(row('Ann', 'Lee', 'ann'));
  const diff = upload(connections, parse(row('Ann', 'Lee', 'ann')), 'T2');
  assert.equal(diff.added.length, 0);
  assert.equal(connections.people.length, 1);
});

test('deleting connections keeps everyone you follow, untouched', () => {
  const connections = start(row('Ann', 'Lee', 'ann'), row('Bob', 'Ray', 'bob'), row('Cid', 'Moe', 'cid'));
  person(connections, 'ann').posts = true;
  person(connections, 'cid').comments = true;
  const ann = { ...person(connections, 'ann') };

  assert.deepEqual(deleteConnections(connections), { deleted: 1, kept: 2 });
  assert.deepEqual(connections.people.map((p) => p.slug), ['ann', 'cid']);
  assert.deepEqual(person(connections, 'ann'), ann);
});

test('after deleting, a new upload adds everyone else and keeps the followed records', () => {
  const connections = start(row('Ann', 'Lee', 'ann'), row('Bob', 'Ray', 'bob'));
  person(connections, 'ann').posts = true;
  const { id } = person(connections, 'ann');
  deleteConnections(connections);

  const diff = upload(connections, parse(row('Ann', 'Lee', 'ann'), row('Dee', 'Lo', 'dee')), 'T3');
  assert.deepEqual(diff.added.map((entry) => entry.slug), ['dee']);
  assert.equal(person(connections, 'ann').id, id);
  assert.equal(person(connections, 'ann').posts, true);
});

test('data from earlier versions loses the old statuses, and nobody is dropped', () => {
  const connections = migratePeople({
    importCount: 3,
    lastImportAt: 'T',
    people: [
      { id: '1', slug: 'a', name: 'A', posts: true, comments: false, status: 'active', removedAt: null, addedInImport: 1 },
      { id: '2', slug: 'b', name: 'B', posts: false, comments: false, status: 'removed', removedAt: 'T', addedInImport: 1 },
      { id: '3', slug: 'c', name: 'C', posts: true, comments: false, status: 'active', source: 'manual' },
    ],
  });
  assert.equal(connections.importCount, undefined);
  assert.equal(connections.people.length, 3);
  assert.ok(connections.people.every((p) => !('status' in p) && !('removedAt' in p) && !('addedInImport' in p)));
  assert.deepEqual(connections.people.map((p) => p.source), ['connection', 'connection', 'manual']);
});

test('someone added by hand starts with Posts on', () => {
  const connections = start(row('Ann', 'Lee', 'ann'));
  const added = addManualPerson(connections, { name: '  Dana  Example ', url: 'https://de.linkedin.com/in/DanaExample?trk=x' }, 'T2');
  assert.deepEqual([added.name, added.slug, added.url, added.source, added.posts, added.comments], ['Dana Example', 'danaexample', 'https://www.linkedin.com/in/danaexample/', 'manual', true, false]);
});

test('adding by hand rejects bad links, missing names and people already listed', () => {
  const connections = start(row('Ann', 'Lee', 'ann'));
  assert.throws(() => addManualPerson(connections, { name: 'X', url: 'https://example.com/in/x' }), /not a LinkedIn profile link/);
  assert.throws(() => addManualPerson(connections, { name: ' ', url: 'https://www.linkedin.com/in/x/' }), /Add a name/);
  assert.throws(() => addManualPerson(connections, { name: 'Ann B', url: 'https://www.linkedin.com/in/ann/' }), (error) => /already in your list/.test(error.message) && error.person.slug === 'ann');
});

test('people added by hand are marked as connections once an upload includes them', () => {
  const connections = start(row('Ann', 'Lee', 'ann'));
  addManualPerson(connections, { name: 'Dana', url: 'https://www.linkedin.com/in/dana/' }, 'T2');

  const parsed = parse(row('Ann', 'Lee', 'ann'), row('Dana', 'Example', 'dana'));
  const diff = upload(connections, parsed, 'T3');
  assert.equal(diff.added.length, 0);
  assert.deepEqual(summarizeDiff(diff, parsed).connected, ['Dana']);
  assert.equal(person(connections, 'dana').source, 'connection');
  assert.equal(person(connections, 'dana').posts, true);
});
