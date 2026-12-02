'use strict';
// The tier list pages: the lists, and one list as a board that is changed by tapping. The lists live in
// this phone's storage; a changed list goes back to the PC as a file (Save for PC).
let local = {};      // id -> { json, base, dirty }: the list as the file text, and the PC's text it came from
let current = null;  // the open board: { id, list, picker, undo, moving, ranging, multi }
const SWATCHES = Lists.COLORS;
const DOUBLE_TAP_MS = 400;
let lastTitleTap = 0;

async function loadLocal() {
  try { local = (await store('readonly', s => s.get('lists'))) || {}; } catch (e) { local = {}; }
}

function saveLocal() {
  return store('readwrite', s => s.put(local, 'lists'))
    .catch(e => say('The phone could not keep your lists: ' + (e && e.name || e)));
}

/** Takes in a list file's text from the PC. A list changed on this phone is never overwritten. */
function mergeIncoming(text) {
  const list = Lists.parse(text);
  const have = local[list.id];
  if (!have) { local[list.id] = { json: text, base: text, dirty: false }; return 'added'; }
  if (have.base === text) return 'same';
  if (!have.dirty) { local[list.id] = { json: text, base: text, dirty: false }; return 'updated'; }
  const copyId = list.id + '~pc';
  if (local[copyId] && local[copyId].base === text) return 'same';
  list.id = copyId;
  list.title += ' (PC)';
  local[copyId] = { json: Lists.serialize(list), base: text, dirty: false };
  return 'kept both';
}

/** The lists inside a new export. */
async function mergePackLists(opened) {
  const counts = {};
  for (const name of opened.pack.names().filter(n => n.startsWith('lists/'))) {
    try {
      const result = mergeIncoming(await (await opened.pack.blob(name)).text());
      counts[result] = (counts[result] || 0) + 1;
    } catch (e) { counts.broken = (counts.broken || 0) + 1; }
  }
  await saveLocal();
  return counts;
}

async function addListFile(file) {
  try {
    const result = mergeIncoming(await file.text());
    await saveLocal();
    say(result === 'same' ? 'That list is already here.' : 'List ' + result + '.', true);
  } catch (e) {
    say('That is not a list file: ' + (e.message || e));
  }
  show();
}

// ---- finding pictures for entries ----
const resolved = new Map();

/** The export's number for an entry's item, or null. */
function itemFor(e) {
  if (resolved.has(e.id)) return resolved.get(e.id);
  let n = data.byKey.get(e.id);
  if (n === undefined) {
    let registry = null;
    if (e.kind === 'MOD') registry = e.data;
    else if (e.kind === 'ITEM') {
      try { registry = JSON.parse(e.data).id; } catch (x) { /* none */ }
      if (!registry) { const m = /^[a-z0-9_.-]+:[a-z0-9_./-]+/.exec(e.id); registry = m && m[0]; }
    }
    n = registry ? data.byRegistry.get(registry) : undefined;
  }
  resolved.set(e.id, n === undefined ? null : n);
  return resolved.get(e.id);
}

function visual(e) {
  const n = itemFor(e);
  if (n !== null) return icon(n);
  if (e.kind === 'MOB') {
    const [ns, path] = e.id.includes(':') ? e.id.split(':') : ['minecraft', e.id];
    const file = 'mobs/' + ns + '/' + path + '.png';
    if (data.pack.has(file)) {
      const image = el('img', { alt: e.name });
      picture(file).then(url => { image.src = url; }, () => {});
      return image;
    }
  }
  return el('span', { className: 'ph' }, Array.from(e.name).slice(0, 3).join(''));
}

// ---- the lists page ----
function listsPage() {
  const ids = Object.keys(local).sort((a, b) => title(a).toLowerCase().localeCompare(title(b).toLowerCase()));
  const again = el('input', { type: 'file', hidden: true });
  again.onchange = () => again.files[0] && addListFile(again.files[0]);
  const rows = ids.map(id => {
    let count = 0;
    try { count = Lists.all(Lists.parse(local[id].json)).length; } catch (e) { /* shown as empty */ }
    return el('a', { className: 'row', href: '#list/' + encodeURIComponent(id) },
      el('span', {}, title(id), el('small', {}, count + ' entries' + (local[id].dirty ? ' · changed on this phone' : ''))));
  });
  return [
    el('h2', {}, 'Tier lists'),
    rows.length ? el('div', {}, ...rows)
      : el('p', {}, 'No lists yet. Lists come with the game\'s export, or choose a list file from the game\'s Export button, or start a new one.'),
    el('p', {}, el('button', { textContent: 'New list', onclick: newList }), ' ',
      el('label', { className: 'file' }, 'Add a list file', again)),
  ];
}

function title(id) {
  try { return JSON.parse(local[id].json).title || '?'; } catch (e) { return '?'; }
}

function newList() {
  const name = prompt('Name for the new list', 'Tier list');
  if (!name || !name.trim()) return;
  const list = Lists.create(name.trim());
  local[list.id] = { json: Lists.serialize(list), base: null, dirty: true };
  saveLocal();
  location.hash = '#list/' + encodeURIComponent(list.id);
}

// ---- one list ----
function boardPage(id) {
  const have = local[id];
  if (!have) return [el('p', {}, 'No such list.')];
  let list;
  try { list = Lists.parse(have.json); } catch (e) { return [el('p', {}, 'This list cannot be read: ' + e.message)]; }
  if (!current || current.id !== id) current = { id, list, picker: Lists.picker(), undo: [], moving: false, ranging: false, multi: false };
  else current.list = list;
  const holder = el('div', { id: 'board' });
  queueMicrotask(drawBoard);
  return [holder];
}

function leaveBoard() {
  current = null;
  $('actions').hidden = true;
  document.body.classList.remove('picking');
}

/** Every change goes through here, so it can be undone and is kept at once. */
function edit(change) {
  const c = current;
  const before = Lists.serialize(c.list);
  if (!change(c.list)) return false;
  c.undo.push(before);
  if (c.undo.length > 50) c.undo.shift();
  persist();
  c.picker.keep(Lists.order(c.list));
  drawBoard();
  return true;
}

function persist() {
  const c = current;
  const json = Lists.serialize(c.list);
  local[c.id].json = json;
  local[c.id].dirty = json !== local[c.id].base;
  saveLocal();
}

function undo() {
  const c = current;
  if (!c || !c.undo.length) return;
  c.list = Lists.parse(c.undo.pop());
  persist();
  c.picker.keep(Lists.order(c.list));
  drawBoard();
}

function hint() {
  const c = current;
  if (c.moving) return 'Tap a row to put them at its end, or tap an entry to put them just before it.';
  if (c.ranging) return 'Tap the last entry of the stretch you want.';
  if (c.multi) return 'Tap more entries to add or drop them.';
  const picked = c.picker.keys.length === 1 ? Lists.find(c.list, c.picker.first) : null;
  return picked ? picked.name + (picked.note ? ' — ' + picked.note : '') : '';
}

function cellFor(e) {
  const k = Lists.key(e);
  const cell = el('button', { className: 'cell' + (current.picker.has(k) ? ' picked' : ''), title: e.name },
    visual(e),
    e.members.length ? el('b', {}, '×' + (e.members.length + 1)) : null,
    e.note ? el('i', { className: 'note' }) : null,
    e.isNew ? el('i', { className: 'new' }) : null);
  cell.onclick = ev => { ev.stopPropagation(); tapCell(k); };
  return cell;
}

function band(row) {
  const c = current;
  const rowId = row ? row.id : null;
  const entries = row ? row.entries : c.list.tray;
  const label = el('button', { className: 'label' },
    el('span', { className: 'fit' }, el('span', { className: 'txt' }, row ? row.label : 'Unranked')));
  if (row) {
    label.style.background = '#' + row.color.toString(16).padStart(6, '0');
    label.onclick = ev => { ev.stopPropagation(); if (c.moving) moveTo(rowId, null); else rowDialog(row); };
  } else {
    label.className += ' tray';
    label.onclick = ev => { ev.stopPropagation(); if (c.moving) moveTo(null, null); };
  }
  const box = el('div', { className: 'band' + (c.moving ? ' target' : '') }, label, el('div', { className: 'cells' }, ...entries.map(cellFor)));
  box.onclick = () => { if (c.moving) moveTo(rowId, null); };
  return box;
}

function drawBoard() {
  const c = current;
  const holder = $('board');
  if (!c || !holder) return;
  const name = el('h2', { className: 'title' }, c.list.title);
  name.onclick = () => {
    const now = Date.now();
    if (now - lastTitleTap < DOUBLE_TAP_MS) {
      lastTitleTap = 0;
      const next = prompt('Name of this list', c.list.title);
      if (next && next.trim()) edit(l => { if (l.title === next.trim()) return false; l.title = next.trim(); return true; });
    } else lastTitleTap = now;
  };
  const undoButton = el('button', { textContent: 'Undo', disabled: !c.undo.length, onclick: undo });
  holder.replaceChildren(
    name,
    el('div', { className: 'toolbar' }, undoButton,
      el('button', { textContent: 'Add row', onclick: () => edit(l => { Lists.addRow(l, '?', 0xCFCFCF); return true; }) }),
      el('button', { textContent: 'Save for PC', onclick: saveForPc }),
      el('button', { textContent: 'Delete list', className: 'quiet', onclick: deleteList })),
    el('p', { className: 'hint', id: 'hint' }, hint() || 'Tap an entry to pick it. Double-tap the name to change it.'),
    ...c.list.rows.map(band),
    el('h3', {}, 'Unranked (' + c.list.tray.length + ')'),
    band(null));
  fitLabels(holder);
  drawActions();
}

/** The largest text size at which each row's name fits its box. */
function fitLabels(root) {
  for (const label of root.querySelectorAll('.label')) {
    const box = label.firstChild;
    const text = box.firstChild;
    let size = 30;
    label.style.fontSize = size + 'px';
    label.style.wordBreak = 'normal';
    while (size > 6 && (text.scrollWidth > box.clientWidth || text.offsetHeight > box.clientHeight)) {
      size -= 1;
      label.style.fontSize = size + 'px';
      // A single enormous word is broken rather than shrunk to nothing.
      if (size < 11) label.style.wordBreak = 'break-all';
    }
  }
}

// ---- tapping ----
function tapCell(k) {
  const c = current;
  if (c.moving) {
    if (c.picker.has(k)) return;
    const at = Lists.whereIs(c.list, k);
    if (at) moveTo(at.rowId, k);
    return;
  }
  const order = Lists.order(c.list);
  if (c.ranging) { c.picker.span(order, k); c.ranging = false; }
  else if (c.multi) c.picker.toggle(k);
  else if (c.picker.has(k) && c.picker.keys.length === 1) c.picker.clear();
  else c.picker.only(k);
  drawBoard();
}

function moveTo(rowId, beforeKey) {
  const c = current;
  const keys = c.picker.keys;
  c.moving = false;
  c.picker.clear();
  if (!edit(l => Lists.move(l, keys, rowId, beforeKey))) drawBoard();
}

function drawActions() {
  const c = current;
  const bar = $('actions');
  const keys = c.picker.keys;
  bar.hidden = keys.length === 0;
  document.body.classList.toggle('picking', keys.length > 0);
  if (!keys.length) { c.moving = c.ranging = c.multi = false; return; }
  const first = Lists.find(c.list, c.picker.first);
  const single = keys.length === 1 ? first : null;
  const button = (text, on, action, enabled = true) => el('button', {
    textContent: text, className: on ? 'on' : '', disabled: !enabled, onclick: action });
  bar.replaceChildren(
    el('span', { className: 'count' }, keys.length + ' picked'),
    button('Pick more', c.multi, () => { c.multi = !c.multi; c.ranging = c.moving = false; drawBoard(); }),
    button('Range', c.ranging, () => { c.ranging = !c.ranging; c.multi = c.moving = false; drawBoard(); }),
    button('Move', c.moving, () => { c.moving = !c.moving; c.multi = c.ranging = false; drawBoard(); }),
    button('Combine', false, combineSelected, keys.length > 1),
    button('Split', false, () => { const k = c.picker.first; edit(l => Lists.split(l, k)); },
      !!single && single.members.length > 0),
    button('Note', false, noteSelected, !!single),
    button('Details', false, detailsSelected, !!single && single.kind === 'ITEM' && itemFor(single) !== null),
    button('Remove', false, removeSelected),
    button('Clear', false, () => { c.picker.clear(); drawBoard(); }));
}

function combineSelected() {
  const c = current;
  const into = c.picker.first;
  const others = Lists.order(c.list).filter(k => c.picker.has(k));
  c.picker.only(into);
  edit(l => Lists.combine(l, into, others));
}

function noteSelected() {
  const c = current;
  const k = c.picker.first;
  const e = Lists.find(c.list, k);
  const note = prompt('Why does it sit here?', e.note);
  if (note !== null) edit(l => Lists.setNote(l, k, note.trim()));
}

function detailsSelected() {
  const n = itemFor(Lists.find(current.list, current.picker.first));
  if (n !== null) location.hash = '#item/' + n;
}

function removeSelected() {
  const keys = current.picker.keys;
  current.picker.clear();
  edit(l => keys.map(k => Lists.remove(l, k)).some(Boolean));
}

// ---- a row's name, colour, place ----
function rowDialog(row) {
  const c = current;
  let color = row.color;
  const input = el('input', { type: 'text', value: row.label, maxLength: 40 });
  const swatches = el('div', { className: 'swatches' }, ...SWATCHES.map(rgb => {
    const s = el('button', { className: 'swatch' + (rgb === color ? ' on' : '') });
    s.style.background = '#' + rgb.toString(16).padStart(6, '0');
    s.onclick = () => { color = rgb; swatches.querySelectorAll('.swatch').forEach(x => x.classList.toggle('on', x === s)); };
    return s;
  }));
  const index = c.list.rows.findIndex(r => r.id === row.id);
  const done = (change) => { close(); if (change) edit(change); };
  const close = modal(el('div', {},
    el('h3', {}, 'Row'), input, swatches,
    el('div', { className: 'buttons' },
      el('button', { textContent: 'Up', disabled: index === 0, onclick: () => done(l => Lists.moveRow(l, row.id, index - 1)) }),
      el('button', { textContent: 'Down', disabled: index === c.list.rows.length - 1,
                     onclick: () => done(l => Lists.moveRow(l, row.id, index + 1)) }),
      el('button', { textContent: 'Delete row', className: 'quiet', onclick: () => done(l => Lists.removeRow(l, row.id)) })),
    el('div', { className: 'buttons' },
      el('button', { textContent: 'Cancel', onclick: () => done(null) }),
      el('button', { textContent: 'Done', onclick: () => done(l => Lists.editRow(l, row.id, input.value.trim(), color)) }))));
  input.select();
}

/** A box over the page; returns the function that closes it. */
function modal(content) {
  const back = el('div', { className: 'modal' }, el('div', { className: 'dialog' }, content));
  const close = () => back.remove();
  back.onclick = ev => { if (ev.target === back) close(); };
  document.body.append(back);
  return close;
}

// ---- sending, deleting ----
function saveForPc() {
  const c = current;
  const name = c.list.title.endsWith(' (phone)') ? c.list.title : c.list.title + ' (phone)';
  const file = new Blob([Lists.serialize(c.list, name)], { type: 'application/json' });
  const link = el('a', { href: URL.createObjectURL(file), download: name.replace(/[^\w .()-]+/g, '_') + '.json' });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  say('Saved "' + name + '.json". Put it in the game\'s tierlists/exports folder, then press Import on the Tier lists screen.', true);
}

function deleteList() {
  const c = current;
  if (!confirm('Delete "' + c.list.title + '" from this phone? The game\'s own copy is not touched.')) return;
  delete local[c.id];
  saveLocal();
  leaveBoard();
  location.hash = '#lists';
}

// ---- adding an item from its page ----
function addToListDialog(n) {
  const item = data.items[n];
  const ids = Object.keys(local);
  const entry = {
    kind: 'ITEM', id: item.k || item.id, name: item.n || item.id, note: '', isNew: false, members: [],
    data: item.s || JSON.stringify({ id: item.id, count: 1 }),
  };
  const put = id => {
    close();
    const list = Lists.parse(local[id].json);
    const added = Lists.add(list, entry, null);
    if (added) {
      local[id].json = Lists.serialize(list);
      local[id].dirty = local[id].json !== local[id].base;
      saveLocal();
    }
    say(added ? 'Added to "' + list.title + '" (in Unranked).' : 'Already on "' + list.title + '".', true);
  };
  const close = modal(el('div', {},
    el('h3', {}, 'Add to which list?'),
    ...ids.map(id => el('button', { className: 'wide', textContent: title(id), onclick: () => put(id) })),
    el('button', { className: 'wide', textContent: 'New list...', onclick: () => {
      const name = prompt('Name for the new list', 'Tier list');
      if (!name || !name.trim()) return;
      const list = Lists.create(name.trim());
      local[list.id] = { json: Lists.serialize(list), base: null, dirty: true };
      put(list.id);
    } }),
    el('button', { className: 'wide quiet', textContent: 'Cancel', onclick: () => close() })));
}
