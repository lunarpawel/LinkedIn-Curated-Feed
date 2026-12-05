const $ = (id) => document.getElementById(id);

const state = {
  settings: null,
  people: [],
  feed: { posts: { groups: [], next: null }, comments: { groups: [], next: null }, lastRunAt: null },
  // Refreshes shown per tab. The server's default is 2; each "Show earlier" adds one until reload.
  refreshesShown: { post: 2, comment: 2 },
  visible: [],
  pendingImport: null,
  refreshDone: 0,
  filter: 'followed',
  // People shown under Followed since the page loaded. Switching someone off keeps them
  // listed until the page is reloaded, so a slip is easy to undo.
  kept: new Set(),
};

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('aria') || key === 'role') node.setAttribute(key.replace(/[A-Z]/, (c) => `-${c.toLowerCase()}`), value);
    else node[key] = value;
  }
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

async function api(path, options = {}) {
  const response = await fetch(path, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error);
  return body;
}

const formatDate = (value) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const formatCount = (count) => count.toLocaleString('en-US');
const plural = (count, word, many = `${word}s`) => `${formatCount(count)} ${count === 1 ? word : many}`;

// So "zolc" finds "Żółć" and "lodz" finds "Łódź".
const foldName = (text) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').replace(/ł/g, 'l').replace(/Ł/g, 'L').toLowerCase();

/* Feed */

const REPOST_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M7 7h10v3l4-4-4-4v3H5v6h2zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2z"/></svg>';

const externalLink = (text, href) => el('a', { href, target: '_blank', rel: 'noopener noreferrer', textContent: text });

// Web addresses and hashtags typed as plain text.
const PLAIN_LINKS = /(https?:\/\/[^\s<>"']*[^\s<>"'.,;:!?)\]])|(?<=^|[^\p{L}\p{N}_&/])#([\p{L}\p{N}_]+)/gu;

function linkPlainText(text) {
  const nodes = [];
  let position = 0;
  for (const match of text.matchAll(PLAIN_LINKS)) {
    nodes.push(text.slice(position, match.index));
    const href = match[1] ?? `https://www.linkedin.com/feed/hashtag/${encodeURIComponent(match[2].toLowerCase())}/`;
    nodes.push(externalLink(match[0], href));
    position = match.index + match[0].length;
  }
  nodes.push(text.slice(position));
  return nodes;
}

// Links saved from the page are matched to their words in order; anything left over
// that looks like a web address or hashtag is linked too.
function richText(text, links = []) {
  const nodes = [];
  let position = 0;
  for (const link of links) {
    if (!/^https?:\/\//i.test(link.href)) continue;
    const index = text.indexOf(link.text, position);
    if (index < 0) continue;
    nodes.push(...linkPlainText(text.slice(position, index)), externalLink(link.text, link.href));
    position = index + link.text.length;
  }
  nodes.push(...linkPlainText(text.slice(position)));
  return el('p', { className: 'text' }, ...nodes.filter((node) => node !== ''));
}

const personLink = (item) => el('a', { className: 'person-name', href: item.personUrl, target: '_blank', rel: 'noopener', textContent: item.personName });
const openLink = (item) => el('a', { className: 'open', href: item.url, target: '_blank', rel: 'noopener', textContent: 'Open on LinkedIn' });

function renderImage(item) {
  if (!item.image) return null;
  const src = `/images/${item.image}`;
  return el('a', { href: src, target: '_blank' }, el('img', { src, alt: 'Post image', loading: 'lazy' }));
}

function renderRepost(item) {
  const banner = el('p', { className: 'repost-banner' }, personLink(item), ' reposted');
  banner.insertAdjacentHTML('afterbegin', REPOST_ICON);

  return el('article', { className: 'repost' },
    banner,
    el('div', { className: 'original' },
      el('p', { className: 'meta' }, el('strong', { textContent: item.author }), ` · originally posted ${formatDate(item.time)}`),
      richText(item.text, item.links),
      item.sharedText ? el('blockquote', {}, richText(item.sharedText, item.sharedLinks)) : null,
      renderImage(item)),
    openLink(item));
}

function renderPost(item) {
  const shared = item.sharedText
    ? el('div', { className: 'original' }, el('p', { className: 'meta', textContent: 'Shared post' }), richText(item.sharedText, item.sharedLinks))
    : null;

  return el('article', {},
    el('p', { className: 'meta' }, personLink(item), ` · Posted · ${formatDate(item.time)}`),
    richText(item.text, item.links),
    shared,
    renderImage(item),
    openLink(item));
}

function renderComment(item) {
  const target = item.postAuthor.includes('’s ') ? item.postAuthor : `${item.postAuthor}'s post`;
  const excerpt = item.postText?.length > 280 ? `${item.postText.slice(0, 280)}…` : item.postText;

  return el('article', {},
    el('p', { className: 'meta' }, personLink(item), ` · ${item.isReply ? 'Replied' : 'Commented'} on ${target} · ${formatDate(item.time)}`),
    excerpt ? el('blockquote', { textContent: excerpt }) : null,
    richText(item.text, item.links),
    openLink(item));
}

function renderItem(item) {
  if (item.kind === 'comment') return renderComment(item);
  return item.repost ? renderRepost(item) : renderPost(item);
}

function renderDivider({ runAt, latest, items }, name) {
  const count = items.length;
  let label = 'Earlier';
  if (runAt && latest) label = `New in latest refresh · ${formatDate(runAt)} · ${count ? plural(count, name) : `no new ${name}s`}`;
  else if (runAt) label = `Earlier · refresh on ${formatDate(runAt)} · ${plural(count, name)}`;
  return el('div', { className: `run-divider${latest ? ' latest' : ''}`, role: 'separator', ariaLabel: label }, el('span', { textContent: label }));
}

// The tab arrives as refreshes, newest first. Each starts with a divider, and a button at the
// end adds the next older refresh.
const groupNodes = (groups, name) => groups.flatMap((group) => [renderDivider(group, name), ...group.items.map(renderItem)]);

function showEarlierButton(tab, name) {
  if (!tab.next) return null;
  const when = tab.next.runAt ? `refresh on ${formatDate(tab.next.runAt)}` : 'earlier items';
  const button = el('button', { className: 'show-earlier', textContent: `Show earlier ${when} · ${plural(tab.next.count, name)}` });
  button.addEventListener('click', () => showEarlier(name, button));
  return button;
}

// Adds just the older refresh below what's there, so the page doesn't jump.
async function showEarlier(name, button) {
  button.disabled = true;
  state.refreshesShown[name] += 1;
  const shownBefore = state.feed[`${name}s`].groups.length;
  const { post, comment } = state.refreshesShown;
  state.feed = await api(`/api/feed?posts=${post}&comments=${comment}`);

  const tab = state.feed[`${name}s`];
  button.replaceWith(...groupNodes(tab.groups.slice(shownBefore), name), ...[showEarlierButton(tab, name)].filter(Boolean));
  $(`tab-${name}s`).textContent = `${name === 'post' ? 'Posts' : 'Comments'} (${formatCount(itemCount(tab))})`;
}

function renderPanel(panel, tab, name) {
  if (!tab.groups.length) {
    panel.replaceChildren(el('p', { className: 'muted', textContent: `No ${name}s yet. Turn people on in People, then press Refresh.` }));
    return;
  }
  panel.replaceChildren(...groupNodes(tab.groups, name), ...[showEarlierButton(tab, name)].filter(Boolean));
}

const itemCount = (tab) => tab.groups.reduce((sum, group) => sum + group.items.length, 0);

function renderFeed() {
  const { posts, comments, lastRunAt } = state.feed;
  $('tab-posts').textContent = `Posts (${formatCount(itemCount(posts))})`;
  $('tab-comments').textContent = `Comments (${formatCount(itemCount(comments))})`;
  $('last-run').textContent = lastRunAt ? `Last updated ${formatDate(lastRunAt)}` : 'Not refreshed yet';
  renderPanel($('panel-posts'), posts, 'post');
  renderPanel($('panel-comments'), comments, 'comment');
}

async function loadFeed() {
  const { post, comment } = state.refreshesShown;
  state.feed = await api(`/api/feed?posts=${post}&comments=${comment}`);
  renderFeed();
}

function showTab(name) {
  for (const tab of ['posts', 'comments']) {
    $(`tab-${tab}`).setAttribute('aria-selected', String(tab === name));
    $(`panel-${tab}`).hidden = tab !== name;
  }
  try {
    localStorage.setItem('feedTab', name);
  } catch {
    // The tab just won't be remembered.
  }
}

/* Refresh */

function refreshResultNodes(result) {
  const nodes = [];
  if (result.error) nodes.push(el('p', { className: 'problem', textContent: result.error }));
  else if (result.stopped) nodes.push(el('p', { textContent: `Stopped. ${plural(result.added, 'new item')} added.` }));
  else nodes.push(el('p', { textContent: `Done. ${plural(result.added, 'new item')} added.` }));

  if (result.failures.length) {
    nodes.push(el('p', { className: 'problem', textContent: 'These pages could not be read:' }));
    nodes.push(el('ul', {}, ...result.failures.map((failure) =>
      el('li', { textContent: `${failure.name} (${failure.kind}s): ${failure.message}` }))));
  }
  if (result.warnings.length) {
    nodes.push(el('ul', {}, ...result.warnings.map((text) => el('li', { textContent: text }))));
  }
  if (result.error || result.stopped || result.failures.length) {
    nodes.push(el('p', { textContent: 'Pages that were not read will catch up from their earlier date next time, so nothing is lost.' }));
  }
  return nodes;
}

function renderRefresh(status) {
  $('refresh').disabled = status.running || !state.settings?.chromeProfileDir;
  $('stop').hidden = !status.running;
  $('stop').disabled = status.stopping;

  if (status.running) {
    let text = 'Starting Chrome…';
    if (status.current) {
      const where = status.attached ? ' · in your open Chrome' : ' · in the Chrome window the app opened';
      text = `Reading ${status.done + 1} of ${status.total}: ${status.current.name} (${status.current.kind}s)${where}`;
    }
    if (status.waitingForHuman) text = 'LinkedIn wants a login or a check. Finish it in the Chrome window.';
    if (status.stopping) text = 'Stopping after this page…';
    $('refresh-status').replaceChildren(el('p', { textContent: text }));
  } else if (status.result) {
    $('refresh-status').replaceChildren(...refreshResultNodes(status.result));
  } else {
    $('refresh-status').replaceChildren();
  }
}

async function followRefresh() {
  const status = await api('/api/refresh');
  renderRefresh(status);

  // The feed only needs redrawing when a page has finished, so scrolling isn't disturbed.
  if (!status.running || status.done !== state.refreshDone) {
    state.refreshDone = status.done;
    if (status.running || status.result) await loadFeed();
  }
  if (status.running) setTimeout(followRefresh, 1000);
}

async function startRefresh() {
  try {
    renderRefresh(await api('/api/refresh', { method: 'POST' }));
    setTimeout(followRefresh, 1000);
  } catch (error) {
    $('refresh-status').replaceChildren(el('p', { className: 'problem', textContent: error.message }));
  }
}

/* People */

const isSelected = (person) => person.posts || person.comments;

const FILTERS = {
  followed: {
    label: 'Followed',
    match: (person) => isSelected(person) || state.kept.has(person.id),
    count: isSelected,
  },
  all: { label: 'All connections', match: () => true },
};

const isSearching = () => $('search').value.trim() !== '';

function renderFilters() {
  $('filters').hidden = isSearching();
  // Uploading and deleting live under All connections, and show anywhere while the list is empty.
  $('connections-tools').hidden = isSearching() || (state.filter !== 'all' && state.people.length > 0);
  const buttons = Object.entries(FILTERS).flatMap(([name, filter]) => {
    const count = state.people.filter(filter.count ?? filter.match).length;
    const button = el('button', { ariaPressed: String(state.filter === name), textContent: `${filter.label} (${formatCount(count)})` });
    button.addEventListener('click', () => {
      state.filter = name;
      renderPeople();
    });
    return [button];
  });
  $('filters').replaceChildren(...buttons);
}

function renderSummary() {
  const postCount = state.people.filter((person) => person.posts).length;
  const commentCount = state.people.filter((person) => person.comments).length;
  $('people-summary').textContent = `${formatCount(postCount)} posts on · ${formatCount(commentCount)} comments on`;
}

function setSwitch(person, name, value) {
  person[name] = value;
  if (isSelected(person)) state.kept.add(person.id);
  const row = document.querySelector(`[data-person="${person.id}"]`);
  if (row) {
    row.querySelector(`[data-switch="${name}"]`).checked = value;
    row.classList.toggle('off', !isSelected(person));
  }
  renderSummary();
  renderFilters();
}

async function saveSwitch(person, name, value) {
  setSwitch(person, name, value);
  const label = name === 'posts' ? 'Posts' : 'Comments';
  $('people-status').textContent = `${label} ${value ? 'on' : 'off'} for ${person.name}`;
  try {
    await api(`/api/people/${person.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ [name]: value }),
    });
  } catch (error) {
    setSwitch(person, name, !value);
    $('people-status').textContent = `Could not save that change: ${error.message}`;
  }
}

function renderSwitch(person, name, label) {
  const input = el('input', {
    type: 'checkbox',
    role: 'switch',
    checked: person[name],
    ariaLabel: `${label} from ${person.name}`,
  });
  input.dataset.switch = name;
  input.addEventListener('change', () => saveSwitch(person, name, input.checked));
  return el('label', { className: 'switch' }, input, el('span', { className: 'track' }));
}

function renderPerson(person, index) {
  const note = person.source === 'manual' ? el('span', { className: 'note', textContent: 'Not a connection, added by hand' }) : null;
  const classes = ['person', index === 0 && isSearching() ? 'first-match' : '', isSelected(person) ? '' : 'off'];
  const row = el('li', { className: classes.filter(Boolean).join(' ') },
    el('a', { className: 'name', href: person.url, target: '_blank', rel: 'noopener' }, person.name, note),
    renderSwitch(person, 'posts', 'Posts'),
    renderSwitch(person, 'comments', 'Comments'));
  row.dataset.person = person.id;
  return row;
}

function renderPeople() {
  const terms = foldName($('search').value).split(/\s+/).filter(Boolean);
  const startsAWord = (name, term) => name.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(term));
  const rank = (person) => {
    const name = foldName(person.name);
    return terms.every((term) => startsAWord(name, term)) ? 0 : 1;
  };

  // A search looks through every connection, so it's also how people get added.
  // Names with a word starting with the search come first, because Enter acts on the top row.
  // A pasted profile link finds that profile.
  const slug = profileSlug($('search').value);
  const pool = terms.length ? state.people : state.people.filter(FILTERS[state.filter].match);
  const matches = pool
    .filter((person) => {
      if (slug) return person.slug === slug;
      const name = foldName(person.name);
      return terms.every((term) => name.includes(term));
    });
  state.visible = terms.length ? matches.sort((a, b) => rank(a) - rank(b)) : matches;

  $('people-list').replaceChildren(...state.visible.map(renderPerson));
  $('people-empty').hidden = state.visible.length > 0;
  let empty = 'No one matches.';
  if (!state.people.length) empty = 'No connections yet. Upload your LinkedIn connections export above.';
  else if (!terms.length && state.filter === 'followed') empty = 'You are not following anyone yet. Search above to add people.';
  $('people-empty').textContent = empty;
  showAddPerson(terms.length > 0 && !state.visible.length);
  $('search').placeholder = `Search all ${formatCount(state.people.length)} connections to add someone`;
  $('delete-connections').disabled = !state.people.some((person) => !isSelected(person));
  renderSummary();
  renderFilters();
}

function profileSlug(text) {
  const match = text.trim().match(/linkedin\.com\/in\/([^/?#\s]+)/i);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]).toLowerCase();
  } catch {
    return match[1].toLowerCase();
  }
}

// The form fills itself from the search: a pasted link goes to the link field, anything else to the name.
function showAddPerson(visible) {
  const form = $('add-person');
  const wasHidden = form.hidden;
  form.hidden = !visible;
  if (!visible) return;

  const search = $('search').value.trim();
  const isLink = profileSlug(search) !== null;
  if (wasHidden || !$('add-name').dataset.edited) $('add-name').value = isLink ? '' : search;
  if (wasHidden || !$('add-url').dataset.edited) $('add-url').value = isLink ? search : '';
  if (wasHidden) {
    delete $('add-name').dataset.edited;
    delete $('add-url').dataset.edited;
    $('add-error').hidden = true;
  }
}

async function addPerson(event) {
  event.preventDefault();
  try {
    const person = await api('/api/people', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: $('add-name').value, url: $('add-url').value }),
    });
    state.people = state.people.filter((other) => other.id !== person.id);
    state.people.push(person);
    state.people.sort((a, b) => a.name.localeCompare(b.name));
    state.kept.add(person.id);
    $('search').value = '';
    state.filter = 'followed';
    renderPeople();
    $('people-status').textContent = `Added ${person.name} and switched on Posts.`;
  } catch (error) {
    $('add-error').textContent = error.message;
    $('add-error').hidden = false;
  }
}

async function loadPeople() {
  const { people } = await api('/api/people');
  state.people = people.sort((a, b) => a.name.localeCompare(b.name));
  state.people.filter(isSelected).forEach((person) => state.kept.add(person.id));
  renderPeople();
}

function handleSearchKeys(event) {
  if (event.key === 'Escape') {
    $('search').value = '';
    renderPeople();
  }
  if (event.key !== 'Enter' || !$('search').value.trim()) return;

  const [first] = state.visible;
  if (first) {
    saveSwitch(first, 'posts', !first.posts);
    $('search').select();
  }
}

/* Connections update */

function nameList(title, names) {
  if (!names.length) return null;
  return el('details', {},
    el('summary', { textContent: `${title}: ${formatCount(names.length)}` }),
    el('ul', {}, ...names.map((name) => el('li', { textContent: name }))));
}

function renderImportSummary(summary) {
  const connected = summary.connected ?? [];
  const changes = summary.added.length + connected.length;
  const ignored = summary.skipped + summary.duplicates;

  $('import-summary').replaceChildren(...[
    el('p', { textContent: `${plural(summary.inFile, 'connection')} in this file.` }),
    summary.added.length
      ? el('p', { textContent: `${plural(summary.added.length, 'new person', 'new people')} will be added, with switches off.` })
      : el('p', { textContent: 'Nothing new to add: everyone in this file is already in your list.' }),
    summary.existing ? el('p', { className: 'muted', textContent: `${plural(summary.existing, 'person', 'people')} already in your list stay as they are.` }) : null,
    ignored ? el('p', { className: 'muted', textContent: `Ignored ${[
      summary.skipped ? `${plural(summary.skipped, 'row')} without a profile link (hidden or closed accounts)` : '',
      summary.duplicates ? plural(summary.duplicates, 'duplicate') : '',
    ].filter(Boolean).join(' and ')}.` }) : null,
    nameList('New people', summary.added),
    nameList('Added by hand, now a connection', connected),
  ].filter(Boolean));

  $('import-apply').hidden = !changes;
  $('import-apply').textContent = summary.added.length ? `Add ${plural(summary.added.length, 'person', 'people')}` : 'Update';
  $('import-cancel').textContent = changes ? 'Cancel' : 'Close';
}

async function previewImport(file) {
  const text = await file.text();
  try {
    const summary = await api('/api/import/preview', { method: 'POST', headers: { 'Content-Type': 'text/csv' }, body: text });
    state.pendingImport = text;
    renderImportSummary(summary);
    $('import-dialog').showModal();
  } catch (error) {
    $('people-status').textContent = `Could not read that file: ${error.message}`;
  }
}

async function applyImport() {
  try {
    await api('/api/import/apply', { method: 'POST', headers: { 'Content-Type': 'text/csv' }, body: state.pendingImport });
    $('import-dialog').close();
    await loadPeople();
    $('people-status').textContent = 'Connections uploaded.';
  } catch (error) {
    $('import-dialog').close();
    $('people-status').textContent = `Could not update connections: ${error.message}`;
  }
}

/* Deleting connections */

function confirmDelete() {
  const remove = state.people.filter((person) => !isSelected(person)).length;
  const keep = state.people.length - remove;
  $('delete-summary').replaceChildren(
    el('p', { textContent: `${plural(remove, 'connection')} you don't follow will be deleted.` }),
    el('p', { textContent: `The ${plural(keep, 'person', 'people')} you follow stay, with their switches and their posts in the feed.` }),
    el('p', { className: 'muted', textContent: 'You can upload your connections again at any time.' }),
  );
  $('delete-apply').textContent = `Delete ${plural(remove, 'connection')}`;
  $('delete-dialog').showModal();
}

async function deleteAll() {
  try {
    const { deleted } = await api('/api/connections', { method: 'DELETE' });
    $('delete-dialog').close();
    await loadPeople();
    $('people-status').textContent = `Deleted ${plural(deleted, 'connection')}. Everyone you follow is still here.`;
  } catch (error) {
    $('delete-dialog').close();
    $('people-status').textContent = `Could not delete connections: ${error.message}`;
  }
}

/* Settings: the Chrome profile */

async function loadSettings() {
  state.settings = await api('/api/settings');
  renderSettings();
  renderProfileNotice();
}

function selectedMode() {
  return document.querySelector('input[name="profile-mode"]:checked').value;
}

// Suggests the new folder for "new", and leaves "existing" for the person to paste.
function fillProfileInput() {
  const input = $('profile-input');
  const mode = selectedMode();
  if (input.dataset.edited) return;
  input.value = mode === 'new' ? state.settings.suggestedProfileDir : '';
  input.placeholder = mode === 'new' ? '' : 'Paste the Profile Path from chrome://version';
}

function showProfileForm(changing) {
  $('profile-form').hidden = false;
  $('profile-current').hidden = true;
  $('profile-cancel').hidden = !changing;
  $('profile-error').hidden = true;
  delete $('profile-input').dataset.edited;
  fillProfileInput();
}

function renderSettings() {
  const { chromeProfileDir, profileExists, chromeOpen } = state.settings;
  $('settings-title').textContent = chromeProfileDir ? 'Chrome profile' : 'Before you start: choose a Chrome profile';

  if (!chromeProfileDir) {
    showProfileForm(false);
    return;
  }
  $('profile-form').hidden = true;
  $('profile-current').hidden = false;
  $('profile-path').textContent = chromeProfileDir;
  let note = 'Chrome is closed on this profile. Refresh opens it and leaves it open.';
  if (chromeOpen) note = 'Chrome is open on this profile, and refreshes use it.';
  if (!profileExists) note = "This folder doesn't exist any more. Choose a profile again.";
  $('profile-state').textContent = note;
  $('profile-state').className = profileExists ? 'muted' : 'problem';
  $('profile-open').disabled = !profileExists;
}

async function openChrome() {
  $('settings-status').textContent = 'Opening Chrome…';
  try {
    const { outcome } = await api('/api/chrome/open', { method: 'POST' });
    $('settings-status').textContent = outcome === 'already-open'
      ? 'Chrome is already open on this profile.'
      : 'Chrome is open on LinkedIn. Sign in there if you haven’t yet.';
  } catch (error) {
    $('settings-status').textContent = error.message;
  }
  await loadSettings();
}

async function saveProfile(event) {
  event.preventDefault();
  $('profile-save').disabled = true;
  try {
    state.settings = await api('/api/settings/profile', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: $('profile-input').value, mode: selectedMode() }),
    });
    renderSettings();
    renderProfileNotice();
    $('settings-status').textContent = 'Saved.';
    await openChrome();
    $('settings-status').textContent += ' Then add people in People and press Refresh in Feed.';
  } catch (error) {
    $('profile-error').textContent = error.message;
    $('profile-error').hidden = false;
  } finally {
    $('profile-save').disabled = false;
  }
}

async function removeProfile() {
  try {
    state.settings = await api('/api/settings/profile', { method: 'DELETE' });
    $('remove-profile-dialog').close();
    $('settings-status').textContent = 'The app no longer uses that profile.';
    renderSettings();
    renderProfileNotice();
  } catch (error) {
    $('remove-profile-dialog').close();
    $('settings-status').textContent = error.message;
  }
}

// On the Feed page: Refresh needs a profile.
function renderProfileNotice() {
  const missing = !state.settings?.chromeProfileDir;
  $('profile-notice').hidden = !missing;
  // The Stop button shows while a refresh runs.
  $('refresh').disabled = missing || !$('stop').hidden;
}

/* Navigation and start-up */

const VIEWS = ['feed', 'people', 'settings'];

function showView() {
  const name = VIEWS.find((view) => location.hash === `#${view}`) ?? 'feed';
  for (const view of VIEWS) {
    $(`view-${view}`).hidden = view !== name;
    $(`nav-${view}`).removeAttribute('aria-current');
  }
  $(`nav-${name}`).setAttribute('aria-current', 'page');
  if (name === 'feed') loadFeed();
  else if (name === 'people') loadPeople().then(() => $('search').focus());
  else loadSettings();
  $('settings-status').textContent = '';
}

async function start() {
  window.addEventListener('hashchange', showView);
  $('tab-posts').addEventListener('click', () => showTab('posts'));
  $('tab-comments').addEventListener('click', () => showTab('comments'));
  $('refresh').addEventListener('click', startRefresh);
  $('stop').addEventListener('click', () => api('/api/refresh/stop', { method: 'POST' }).then(renderRefresh));
  $('search').addEventListener('input', renderPeople);
  $('search').addEventListener('keydown', handleSearchKeys);
  $('import').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', (event) => {
    const [file] = event.target.files;
    event.target.value = '';
    if (file) previewImport(file);
  });
  $('import-cancel').addEventListener('click', () => $('import-dialog').close());
  $('add-person').addEventListener('submit', addPerson);
  for (const id of ['add-name', 'add-url']) {
    $(id).addEventListener('input', () => {
      $(id).dataset.edited = 'true';
    });
  }
  $('import-apply').addEventListener('click', applyImport);
  $('delete-connections').addEventListener('click', confirmDelete);
  $('delete-cancel').addEventListener('click', () => $('delete-dialog').close());
  $('delete-apply').addEventListener('click', deleteAll);

  $('profile-form').addEventListener('submit', saveProfile);
  $('profile-cancel').addEventListener('click', renderSettings);
  $('profile-change').addEventListener('click', () => showProfileForm(true));
  $('profile-open').addEventListener('click', openChrome);
  $('profile-input').addEventListener('input', () => {
    $('profile-input').dataset.edited = 'true';
  });
  for (const radio of document.querySelectorAll('input[name="profile-mode"]')) {
    radio.addEventListener('change', () => {
      delete $('profile-input').dataset.edited;
      fillProfileInput();
    });
  }
  $('profile-remove').addEventListener('click', () => {
    $('remove-profile-path').textContent = state.settings.chromeProfileDir;
    $('remove-profile-dialog').showModal();
  });
  $('remove-profile-cancel').addEventListener('click', () => $('remove-profile-dialog').close());
  $('remove-profile-apply').addEventListener('click', removeProfile);

  try {
    if (localStorage.getItem('feedTab') === 'comments') showTab('comments');
  } catch {
    // Start on Posts.
  }

  // Without a profile, the app opens on Settings so it can be chosen first.
  state.settings = await api('/api/settings');
  if (!state.settings.chromeProfileDir) history.replaceState(null, '', '#settings');
  showView();
  followRefresh();
}

start();
