const assert = require('node:assert');
const { test } = require('node:test');
const { reachedCutoff, selectRecent, listPages, startingCutoff, pageCutoff } = require('../scraper');

const CUTOFF = 1000;
const post = (id, time, repost = false) => ({ id, time, repost });

test('comments are filtered by date', () => {
  const items = [{ id: 'a', time: 2000 }, { id: 'b', time: 500 }];
  assert.deepEqual(selectRecent(items, 'comment', CUTOFF).map((item) => item.id), ['a']);
  assert.equal(reachedCutoff(items, 'comment', CUTOFF), true);
});

test('posts stop at the cutoff', () => {
  const items = [post('new', 2000), post('old', 500), post('older', 400)];
  assert.deepEqual(selectRecent(items, 'post', CUTOFF).map((item) => item.id), ['new']);
  assert.equal(reachedCutoff(items, 'post', CUTOFF), true);
});

test('an old-dated repost above a recent item was reposted recently, so it is kept', () => {
  const items = [post('new', 3000), post('repost', 300, true), post('recent', 2000), post('old', 500)];
  const selected = selectRecent(items, 'post', CUTOFF);
  assert.deepEqual(selected.map((item) => item.id), ['new', 'repost', 'recent']);
  assert.deepEqual(selected.map((item) => item.sortTime), [3000, 2000, 2000]);
});

test('with a previous read, reposts above anything it saw are new, whatever their date', () => {
  const items = [post('repost-new', 100, true), post('repost-new-2', 200, true), post('seen', 300, true), post('old', 500)];
  const selected = selectRecent(items, 'post', CUTOFF, new Set(['seen', 'old']));
  assert.deepEqual(selected.map((item) => item.id), ['repost-new', 'repost-new-2']);
  assert.ok(selected.every((item) => item.sortTime >= CUTOFF));
});

test('with a previous read, reposts below what it saw are not new', () => {
  const items = [post('new', 2000), post('seen', 1500), post('repost-old', 100, true), post('old', 500)];
  assert.deepEqual(selectRecent(items, 'post', CUTOFF, new Set(['seen'])).map((item) => item.id), ['new', 'seen']);
});

test('old-dated reposts with nothing recent below them are left out', () => {
  const items = [post('repost', 300, true), post('old', 500)];
  assert.deepEqual(selectRecent(items, 'post', CUTOFF), []);
});

test('reposts alone do not end the list', () => {
  assert.equal(reachedCutoff([post('repost', 300, true)], 'post', CUTOFF), false);
});

test('only people with a switch on get pages, one per switch', () => {
  const people = [
    { name: 'Off', posts: false, comments: false },
    { name: 'Posts', posts: true, comments: false },
    { name: 'Both', posts: true, comments: true },
  ];
  assert.deepEqual(listPages(people).map((page) => `${page.person.name}/${page.kind}`), ['Posts/post', 'Both/post', 'Both/comment']);
});

test('the first refresh looks back 48 hours, later ones start at the last refresh', () => {
  const now = Date.parse('2026-11-06T10:00:00Z');
  assert.equal(startingCutoff({ lastRunAt: null }, { firstRunHoursBack: 48 }, now), Date.parse('2026-11-04T10:00:00Z'));
  assert.equal(startingCutoff({ lastRunAt: '2026-11-05T08:00:00Z' }, { firstRunHoursBack: 48 }, now), Date.parse('2026-11-05T08:00:00Z'));
});

test('a page that was not read last time catches up from its earlier date', () => {
  const entry = { person: { id: 'p1' }, kind: 'post' };
  assert.equal(pageCutoff({ pages: {} }, entry, 5000), 5000);
  assert.equal(pageCutoff({ pages: { 'p1:post': { retryFrom: 3000 } } }, entry, 5000), 3000);
  assert.equal(pageCutoff({ pages: { 'p1:comment': { retryFrom: 3000 } } }, entry, 5000), 5000);
});
