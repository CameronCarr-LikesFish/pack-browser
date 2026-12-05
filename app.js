'use strict';
// Opening the export, moving between pages, items and the "More" page.
let data = null;      // the opened export
let loadSeconds = 0;
const scrolls = new Map();   // page -> how far down it was
const shownCounts = new Map();
const queries = new Map();   // page -> what was typed in its search box
let lastPage = null;

// ---- keeping things on the phone ----
function store(mode, action) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('packbrowser', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('files');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('files', mode);
      const request = action(tx.objectStore('files'));
      tx.oncomplete = () => { db.close(); resolve(request.result); };
      tx.onabort = tx.onerror = () => { db.close(); reject(tx.error); };
    };
  });
}

/** Small things (favourites, recently viewed). Losing them costs nothing. */
function remembered(name) {
  try { return JSON.parse(localStorage.getItem(name)) || []; } catch (e) { return []; }
}
function remember(name, value) {
  try { localStorage.setItem(name, JSON.stringify(value)); } catch (e) { /* full or private */ }
}

async function open(file) {
  const pack = await openPack(file);
  const manifest = await pack.json('manifest.json');
  if (![1, 2, 3].includes(manifest.format)) throw new Error('This export is from a newer version of the mod.');
  const full = manifest.format === 3;
  const [items, sets, types, report] = await Promise.all(
    ['items.json', 'sets.json', 'categories.json', 'report.json'].map(n => pack.json(n)));
  const crafting = full ? [] : await pack.json('crafting.json');
  const search = items.map(i => ((i.n || '') + ' ' + (i.id || '')).toLowerCase());
  const byKey = new Map();
  const byRegistry = new Map();
  items.forEach((i, n) => {
    if (i.k && !byKey.has(i.k)) byKey.set(i.k, n);
    if (i.id && !byRegistry.has(i.id)) byRegistry.set(i.id, n);
  });
  const madeBy = new Map();
  const usedIn = new Map();
  crafting.forEach((recipe, r) => {
    for (const [role, set] of recipe.s) {
      const index = role === 1 ? madeBy : usedIn;
      for (const item of sets[set]) {
        let list = index.get(item);
        if (!list) index.set(item, list = []);
        if (list[list.length - 1] !== r) list.push(r);
      }
    }
  });
  return { pack, manifest, full, items, sets, crafting, types, report, search, byKey, byRegistry, madeBy, usedIn,
           size: file.size, pictures: new Map(), jsons: new Map() };
}

/** Only a file that opens replaces the one already kept. */
async function loadExport(file) {
  const started = performance.now();
  say('Opening…', true);
  let opened;
  try {
    opened = await open(file);
  } catch (e) {
    say(e.message || String(e));
    return false;
  }
  forget();
  data = opened;
  resolved.clear();
  scrolls.clear();
  shownCounts.clear();
  let warning = '';
  const merged = await mergePackLists(opened);
  const kinds = Object.entries(merged).map(([k, v]) => v + ' ' + k).join(', ');
  try {
    await store('readwrite', s => s.put(file, 'export'));
    if (navigator.storage && navigator.storage.persist) await navigator.storage.persist();
  } catch (e) {
    warning = 'The phone could not keep this file (' + (e && e.name || e) + '). It works until you close the app.';
  }
  loadSeconds = (performance.now() - started) / 1000;
  say(warning || 'Ready. ' + (kinds ? 'Lists from the game: ' + kinds + '.' : ''), !warning);
  if (location.hash === '#more') show();
  else location.hash = '#more';
  return true;
}

function forget() {
  if (data) data.pictures.forEach(p => p.then(URL.revokeObjectURL, () => {}));
}

// ---- items ----
function picture(name) {
  if (!data.pictures.has(name)) {
    data.pictures.set(name, data.pack.blob(name, 'image/png').then(URL.createObjectURL));
  }
  return data.pictures.get(name);
}

function icon(item) {
  const e = el('span', { className: 'icon' });
  const per = data.manifest.perRow;
  const within = item % (per * per);
  e.style.backgroundPosition = (within % per) / (per - 1) * 100 + '% ' + Math.floor(within / per) / (per - 1) * 100 + '%';
  picture('icons/' + Math.floor(item / (per * per)) + '.png')
    .then(url => { e.style.backgroundImage = 'url(' + url + ')'; }, () => {});
  return e;
}

const modName = ns => (data.manifest.mods && data.manifest.mods[ns]) || ns || '?';
const itemKey = n => data.items[n].k || data.items[n].id || String(n);
const itemByKey = k => data.byKey.has(k) ? data.byKey.get(k) : data.byRegistry.get(k);

function itemRow(n, extra) {
  const i = data.items[n];
  return el('a', { className: 'row', href: '#item/' + n }, icon(n),
    el('span', { className: 'grow' }, i.n || '?', el('small', {}, modName(i.m))), extra);
}

/** The items matching what was typed: words, @mod and #tag. */
function matching(text, among) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const test = n => {
    const item = data.items[n];
    return words.every(w =>
      w.startsWith('@') ? (item.m || '').includes(w.slice(1)) || modName(item.m).toLowerCase().includes(w.slice(1))
      : w.startsWith('#') ? (item.t || []).some(t => t.includes(w.slice(1)))
      : data.search[n].includes(w));
  };
  if (among) return among.filter(test);
  const found = [];
  for (let n = 0; n < data.items.length; n++) if (test(n)) found.push(n);
  return found;
}

function results(found, page) {
  let shown = shownCounts.get(page);
  if (!shown) shownCounts.set(page, shown = { count: 0 });
  return [el('p', { className: 'quiet-text' }, found.length + ' found'), endless(found, n => itemRow(n), shown)];
}

let modsCache = null;
function mods() {
  if (modsCache && modsCache.of === data) return modsCache.list;
  const counts = new Map();
  data.items.forEach(i => counts.set(i.m, (counts.get(i.m) || 0) + 1));
  const list = [...counts].filter(([ns]) => ns).sort((a, b) => modName(a[0]).localeCompare(modName(b[0])));
  modsCache = { of: data, list };
  return list;
}

function iconStrip(title, keys) {
  const found = keys.map(itemByKey).filter(n => n !== undefined);
  if (!found.length) return null;
  return el('div', {}, el('h3', {}, title), el('div', { className: 'strip' }, ...found.map(n =>
    el('a', { href: '#item/' + n, title: data.items[n].n || '' }, icon(n), el('small', {}, data.items[n].n || '?')))));
}

function itemsHome() {
  return [
    iconStrip('Favourites', remembered('favourites')),
    iconStrip('Recently viewed', remembered('recent')),
    el('h3', {}, 'Browse by mod'),
    ...mods().map(([ns, count]) => el('a', { className: 'row', href: '#mod/' + encodeURIComponent(ns) },
      el('span', { className: 'grow' }, modName(ns)), el('small', {}, String(count)))),
  ];
}

function textBlock(title, lines) {
  if (!lines || !lines.length) return null;
  return el('div', {}, title ? el('h3', {}, title) : null, el('div', { className: 'lines' }, lines.join('\n')));
}

/** What is known about an item: its tooltip, relic abilities and stats. */
function itemText(n) {
  const item = data.items[n];
  const tooltip = (item.x || []).filter((line, i) => !(i === 0 && line === item.n) && line.trim() !== '');
  const facts = Object.entries(item.d || {}).map(([k, v]) => k + ' ' + v).join(' · ');
  return [
    textBlock(null, tooltip),
    item.gd ? textBlock(item.gs || 'Guide', [item.gd]) : null,
    textBlock('Relic abilities', item.r),
    textBlock('Gear Balancer', item.g),
    facts ? el('p', { className: 'quiet-text' }, facts) : null,
  ];
}

function itemPage(n) {
  const item = data.items[n];
  if (!item) return [el('p', {}, 'No such item.')];
  const k = itemKey(n);
  remember('recent', [k, ...remembered('recent').filter(x => x !== k)].slice(0, 24));
  const favourite = () => remembered('favourites').includes(k);
  const star = el('button', { className: 'star', title: 'Favourite' });
  const paint = () => { star.textContent = favourite() ? '★' : '☆'; star.classList.toggle('on', favourite()); };
  star.onclick = () => {
    remember('favourites', favourite() ? remembered('favourites').filter(x => x !== k) : [k, ...remembered('favourites')]);
    paint();
  };
  paint();
  return [
    el('div', { className: 'item-head' }, icon(n),
      el('div', { className: 'grow' }, el('h2', {}, item.n || '?'), el('small', {}, item.id || '')), star),
    el('div', { className: 'buttons' },
      el('button', { textContent: 'Add to a tier list', onclick: () => addToListDialog(n) }),
      item.m ? el('a', { className: 'button quiet', href: '#mod/' + encodeURIComponent(item.m) }, 'More from ' + modName(item.m)) : null),
    ...itemText(n),
    recipesFor(n),
    item.t && item.t.length ? el('details', {}, el('summary', {}, 'Tags (' + item.t.length + ')'),
      el('div', { className: 'chips' }, ...item.t.map(t => el('button', { textContent: '#' + t, onclick: () => {
        queries.set('items', '#' + t);
        location.hash = '#items';
      } })))) : null,
  ];
}

// ---- more ----
const mb = bytes => (bytes / 1048576).toFixed(1) + ' MB';

async function morePage() {
  const r = data.report;
  const estimate = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null;
  const kept = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : false;
  const offline = !!(navigator.serviceWorker && navigator.serviceWorker.controller);
  const rows = [
    ['Works without internet', offline ? 'yes' : 'not yet: close the app and open it again'],
    ['Export', (data.full ? 'full, every recipe' : 'quick: crafting recipes and samples') +
      (data.manifest.created ? ', ' + new Date(data.manifest.created).toLocaleString() : '')],
    ['Items', String(r.listedItems)],
    ['Recipes', data.full ? String(r.recipes) : r.craftingRecipes + ' crafting; ' + r.otherRecipes + ' others not included'],
    ['File', mb(data.size) + ', opened in ' + loadSeconds.toFixed(1) + ' s'],
    ['Phone storage', estimate ? mb(estimate.usage) + ' used' : 'unknown'],
    ['Protected from clean-up', kept ? 'yes' : 'no'],
    ['Problems during export', String(r.failures)],
  ];
  const another = el('input', { type: 'file', hidden: true });
  another.onchange = () => another.files[0] && loadExport(another.files[0]);
  const restore = el('input', { type: 'file', hidden: true });
  restore.onchange = () => restore.files[0] && restoreBackup(restore.files[0]);
  return [
    el('table', {}, ...rows.map(([k, v]) => el('tr', {}, el('td', {}, k), el('td', {}, v)))),
    el('h3', {}, 'Your lists'),
    el('button', { className: 'wide', textContent: 'Save every changed list for the PC', onclick: saveAllForPc }),
    el('button', { className: 'wide quiet', textContent: 'Back up all lists to a file', onclick: backUp }),
    el('label', { className: 'button wide quiet' }, 'Restore from a backup', restore),
    el('h3', {}, 'Export'),
    el('label', { className: 'button wide quiet' }, 'Choose a different export file', another),
    r.firstFailures && r.firstFailures.length ? el('details', {}, el('summary', {}, 'First problems'),
      el('div', { className: 'lines' }, r.firstFailures.join('\n'))) : null,
  ];
}

// ---- pages ----
let drawing = 0;
async function show() {
  const hash = location.hash.slice(1) || 'items';
  const [page, ...rest] = hash.split('/');
  const argument = decodeURIComponent(rest.join('/'));
  $('picker').hidden = !!data;
  $('tabs').hidden = !data;
  $('top').hidden = true;
  if (!data) return;
  if (lastPage !== null && lastPage !== hash) scrolls.set(lastPage, scrollY);
  lastPage = hash;
  const turn = ++drawing;
  const tab = { item: 'items', mod: 'items', type: 'recipes', list: 'lists', rank: 'lists', add: 'lists' }[page] || page;
  document.querySelectorAll('#tabs a').forEach(a => a.classList.toggle('on', a.dataset.tab === tab));
  if (page !== 'list') hideBoardBars();

  let content;
  if (page === 'item') content = itemPage(Number(argument));
  else if (page === 'mod') content = searchable(hash, 'Search in ' + modName(argument), q => {
    const mine = [];
    data.items.forEach((x, n) => { if (x.m === argument) mine.push(n); });
    return [el('h2', {}, modName(argument)), ...results(matching(q, mine), hash + ':' + q)];
  });
  else if (page === 'recipes') content = searchable(hash, 'Search recipe kinds', typeList);
  else if (page === 'type') content = typePage(Number(argument), hash);
  else if (page === 'lists') content = listsPage();
  else if (page === 'list') content = boardPage(argument);
  else if (page === 'rank') content = rankPage(argument);
  else if (page === 'add') content = addPage(argument, hash);
  else if (page === 'more') content = await morePage();
  else content = searchable('items', 'Search items, @mod, #tag', q => q.trim() ? results(matching(q), 'items:' + q) : itemsHome());
  if (turn !== drawing) return;
  $('view').replaceChildren(...content.filter(Boolean));
  afterShow(page);
  scrollTo(0, scrolls.get(hash) || 0);
}

/** A page with a search box that stays at the top and redraws what is under it. */
function searchable(page, placeholder, draw) {
  const holder = el('div', {});
  const box = $('search');
  const redraw = () => holder.replaceChildren(...draw(box.value).filter(Boolean));
  $('top').hidden = false;
  box.placeholder = placeholder;
  box.value = queries.get(page) || '';
  box.oninput = () => {
    queries.set(page, box.value);
    redraw();
    scrollTo(0, 0);
  };
  $('clear').onclick = () => { box.value = ''; box.oninput(); box.focus(); };
  redraw();
  return [holder];
}

history.scrollRestoration = 'manual';
addEventListener('hashchange', show);
$('file').addEventListener('change', () => $('file').files[0] && loadExport($('file').files[0]));

(async () => {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (!('DecompressionStream' in window)) {
    say('This browser is too old to open the export. Use an up-to-date Chrome.');
    return;
  }
  try {
    await loadLocal();
    const kept = await store('readonly', s => s.get('export'));
    if (kept) {
      const started = performance.now();
      say('Opening…', true);
      data = await open(kept);
      loadSeconds = (performance.now() - started) / 1000;
      say('');
    }
  } catch (e) {
    say('The kept file could not be opened: ' + (e.message || e));
  }
  show();
})();
