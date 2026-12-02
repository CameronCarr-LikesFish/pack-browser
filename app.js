'use strict';
const $ = id => document.getElementById(id);
const SHOWN = 100;
const RECIPES_SHOWN = 20;
let data = null;      // the opened export
let loadSeconds = 0;

// ---- keeping the file on the phone ----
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

async function open(file) {
  const pack = await openPack(file);
  const manifest = await pack.json('manifest.json');
  if (manifest.format !== 1 && manifest.format !== 2) throw new Error('This export is from a different version of the mod.');
  const [items, sets, crafting, types, report] = await Promise.all(
    ['items.json', 'sets.json', 'crafting.json', 'categories.json', 'report.json'].map(n => pack.json(n)));
  const search = items.map(i => ((i.n || '') + ' ' + (i.id || '')).toLowerCase());
  // How lists find their pictures: by the key the game gave each item, else by its plain id.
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
  return { pack, manifest, items, sets, crafting, types, report, search, byKey, byRegistry, madeBy, usedIn,
           size: file.size, pictures: new Map() };
}

/** Only a file that opens replaces the one already kept. */
async function loadExport(file) {
  const started = performance.now();
  say('Loading…');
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
  say(warning || (kinds ? 'Lists from the game: ' + kinds + '.' : ''), !warning);
  location.hash = '#about';
  show();
  return true;
}

function forget() {
  if (data) data.pictures.forEach(p => p.then(URL.revokeObjectURL, () => {}));
}

// ---- drawing ----
function say(text, good) {
  $('message').hidden = !text;
  $('message').classList.toggle('good', !!good);
  $('message').textContent = text;
}

function el(tag, attributes, ...children) {
  const e = document.createElement(tag);
  Object.assign(e, attributes);
  e.append(...children.filter(c => c !== null && c !== undefined));
  return e;
}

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

function row(item) {
  const i = data.items[item];
  return el('a', { className: 'row', href: '#item/' + item }, icon(item),
    el('span', {}, i.n || '?', el('small', {}, i.id || '')));
}

function results() {
  const words = $('search').value.toLowerCase().split(/\s+/).filter(Boolean);
  const found = [];
  let total = 0;
  data.items.forEach((item, n) => {
    const fits = words.every(w =>
      w.startsWith('@') ? (item.m || '').includes(w.slice(1))
      : w.startsWith('#') ? (item.t || []).some(t => t.includes(w.slice(1)))
      : data.search[n].includes(w));
    if (fits && total++ < SHOWN) found.push(row(n));
  });
  return [el('p', {}, total > SHOWN ? 'First ' + SHOWN + ' of ' + total : total + ' found'), ...found];
}

// A recipe's slots laid out on a box: all of them, or over a picture only those it left empty.
function recipeBoard(recipe, image) {
  const scale = Math.min(3, (document.querySelector('main').clientWidth - 16) / recipe.w);
  const box = el('div', { className: 'recipe' });
  box.style.width = recipe.w * scale + 'px';
  box.style.height = recipe.h * scale + 'px';
  if (image) box.append(image);
  const choices = el('div', { className: 'choices', hidden: true });
  for (const [role, set, x, y, count, empty] of recipe.s) {
    if (image && !empty) continue;
    const takes = data.sets[set];
    const look = image ? 'slot clear' : role === 1 ? 'slot out' : 'slot';
    const slot = el('button', { className: look, title: data.items[takes[0]].n || '' },
      icon(takes[0]),
      count > 1 ? el('b', {}, String(count)) : null,
      takes.length > 1 ? el('i', {}, '+' + (takes.length - 1)) : null);
    Object.assign(slot.style, { left: x * scale + 'px', top: y * scale + 'px',
      width: 16 * scale + 'px', height: 16 * scale + 'px' });
    slot.onclick = () => {
      if (takes.length === 1) location.hash = '#item/' + takes[0];
      else {
        choices.replaceChildren(el('p', {}, 'Any one of:'), ...takes.map(row));
        choices.hidden = false;
      }
    };
    box.append(slot);
  }
  return el('div', {}, box, choices);
}

const recipeView = r => recipeBoard(data.crafting[r]);

function recipeList(title, list) {
  const box = el('div', {}, el('h3', {}, title + ' (' + list.length + ' crafting)'));
  let shown = 0;
  const more = el('button', { textContent: 'Show more' });
  const add = () => {
    list.slice(shown, shown + RECIPES_SHOWN).forEach(r => more.before(recipeView(r)));
    shown += RECIPES_SHOWN;
    more.hidden = shown >= list.length;
  };
  more.onclick = add;
  box.append(more);
  add();
  return box;
}

function itemPage(n) {
  const item = data.items[n];
  if (!item) return [el('p', {}, 'No such item.')];
  const facts = Object.entries(item.d || {}).map(([k, v]) => k + ': ' + v).join(', ');
  return [
    el('div', { className: 'row' }, icon(n), el('span', {}, item.n || '?', el('small', {}, item.id || ''))),
    item.x && item.x.length ? el('div', { className: 'lines' }, item.x.join('\n')) : null,
    facts ? el('p', {}, facts) : null,
    el('div', { className: 'chips' }, ...(item.t || []).map(t => el('span', {}, '#' + t))),
    el('p', {}, el('button', { textContent: 'Add to a tier list', onclick: () => addToListDialog(n) })),
    recipeList('Made from', data.madeBy.get(n) || []),
    recipeList('Used in', data.usedIn.get(n) || []),
  ];
}

function typeList() {
  return data.types.map((t, n) => el('a', { className: 'row', href: '#type/' + n },
    el('span', {}, t.title, el('small', {}, t.id + ' · ' + t.count + ' recipes' +
      (t.varies ? ' · draws its own details' : '')))));
}

function typePage(n) {
  const t = data.types[n];
  if (!t) return [el('p', {}, 'No such recipe type.')];
  const samples = t.samples.map(s => {
    const image = el('img', { className: 'sample', alt: t.title + ' sample' });
    picture(s.png).then(url => { image.src = url; }, () => {});
    return recipeBoard(s, image);
  });
  return [el('h2', {}, t.title), el('p', {}, t.count + ' recipes, ' + samples.length + ' sample pictures'), ...samples];
}

const mb = bytes => (bytes / 1048576).toFixed(1) + ' MB';

async function aboutPage() {
  const r = data.report;
  const estimate = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null;
  const kept = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : false;
  const rows = [
    ['Estimated full export', mb(r.estimateBytes) + (r.fits ? ' (within the limit)' : ' (OVER the limit)')],
    ['Limit', mb(r.limitBytes)],
    ['Every recipe as a picture would be', mb(r.estimateAllPicturesBytes)],
    ['This test file', mb(data.size)],
    ['Items', String(r.listedItems)],
    ['Crafting recipes', String(r.craftingRecipes)],
    ['Other recipes', r.otherRecipes + ' in ' + r.recipeTypes + ' types'],
    ['Types that draw their own details', String(r.varyingTypes)],
    ['Recipes not measured', String(r.unmeasuredRecipes)],
    ['Export took', r.seconds + ' seconds'],
    ['Problems during export', String(r.failures)],
    ['Opened on this phone in', loadSeconds.toFixed(1) + ' seconds'],
    ['Phone storage', estimate ? mb(estimate.usage) + ' used of ' + mb(estimate.quota) + ' allowed' : 'unknown'],
    ['Protected from clean-up', kept ? 'yes' : 'no'],
    ['Ready without internet', navigator.serviceWorker && navigator.serviceWorker.controller ? 'yes' : 'not yet'],
  ];
  const again = el('input', { type: 'file', hidden: true });
  again.onchange = () => again.files[0] && loadExport(again.files[0]);
  return [
    el('table', {}, ...rows.map(([k, v]) => el('tr', {}, el('td', {}, k), el('td', {}, v)))),
    el('p', {}, el('label', { className: 'file' }, 'Choose another file', again)),
    r.firstFailures.length ? el('details', {}, el('summary', {}, 'First problems'),
      el('div', { className: 'lines' }, r.firstFailures.join('\n'))) : null,
  ];
}

let drawing = 0;
async function show() {
  const [page, argument] = (location.hash.slice(1) || 'items').split('/');
  $('header').hidden = !data;
  $('picker').hidden = !!data;
  if (!data) return;
  const turn = ++drawing;
  const tab = page === 'list' ? 'lists' : page === 'type' ? 'types' : page === 'item' ? 'items' : page;
  document.querySelectorAll('nav a').forEach(a => a.classList.toggle('on', a.dataset.tab === tab));
  if (page !== 'list') leaveBoard();
  $('search').hidden = page !== 'items';
  const content = page === 'item' ? itemPage(Number(argument))
    : page === 'lists' ? listsPage()
    : page === 'list' ? boardPage(decodeURIComponent(argument || ''))
    : page === 'types' ? typeList()
    : page === 'type' ? typePage(Number(argument))
    : page === 'about' ? await aboutPage()
    : results();
  if (turn !== drawing) return;
  $('view').replaceChildren(...content.filter(Boolean));
  scrollTo(0, 0);
}

window.addEventListener('hashchange', show);
$('search').addEventListener('input', show);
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
      say('Loading…');
      data = await open(kept);
      loadSeconds = (performance.now() - started) / 1000;
      say('');
    }
  } catch (e) {
    say('The kept file could not be opened: ' + (e.message || e));
  }
  show();
})();
