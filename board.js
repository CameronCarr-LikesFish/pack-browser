'use strict';
// The tier list pages: the lists, one list as a board (tap to pick, hold to drag), ranking one entry at a
// time, and adding items. Lists live in this phone's storage; a changed one goes back to the PC as a file.
let local = {};      // id -> { json, base, dirty }: the list as file text, and the PC's text it came from
let current = null;  // the open list: { id, list, picker, undo, ranging, multi, find, skipped }
const HOLD_MS = 320;
const SLOP = 10;
let drag = null;
let swallowClick = false;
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
      const image = el('img', { alt: e.name, draggable: false });
      picture(file).then(url => { image.src = url; }, () => {});
      return image;
    }
  }
  return el('span', { className: 'ph' }, Array.from(e.name).slice(0, 3).join(''));
}

const hex = rgb => '#' + rgb.toString(16).padStart(6, '0');
const title = id => { try { return JSON.parse(local[id].json).title || '?'; } catch (e) { return '?'; } };

// ---- the lists page ----
function listsPage() {
  const ids = Object.keys(local).sort((a, b) => title(a).toLowerCase().localeCompare(title(b).toLowerCase()));
  const again = el('input', { type: 'file', hidden: true });
  again.onchange = () => again.files[0] && addListFile(again.files[0]);
  const cards = ids.map(id => {
    let list = null;
    try { list = Lists.parse(local[id].json); } catch (e) { /* shown as unreadable */ }
    const total = list ? Lists.order(list).length : 0;
    const ranked = list ? total - list.tray.length : 0;
    const bar = el('span', { className: 'progress' }, el('span', {}));
    bar.firstChild.style.width = total ? ranked / total * 100 + '%' : '0';
    return el('div', { className: 'card' },
      el('a', { href: '#list/' + encodeURIComponent(id) }, el('strong', {}, title(id)),
        el('small', {}, list ? ranked + ' of ' + total + ' ranked' + (local[id].dirty ? ' · changed here' : '') : 'cannot be read'), bar),
      el('button', { className: 'more', textContent: '⋯', onclick: () => listMenu(id) }));
  });
  return [
    el('h2', {}, 'Tier lists'),
    cards.length ? el('div', {}, ...cards)
      : el('p', {}, 'No lists yet. They come with the game’s export, or choose a list file from the game’s Export button, or start a new one.'),
    el('button', { className: 'wide', textContent: 'New list', onclick: newList }),
    el('label', { className: 'button wide quiet' }, 'Add a list file from the PC', again),
  ];
}

function listMenu(id) {
  menu(title(id), [
    ['Rename', async () => {
      const name = await ask('Name of this list', title(id));
      if (!name || !name.trim()) return;
      const list = Lists.parse(local[id].json);
      list.title = name.trim();
      keep(id, list);
      show();
    }],
    ['Duplicate', () => {
      const list = Lists.parse(local[id].json);
      list.id = crypto.randomUUID();
      list.title += ' copy';
      local[list.id] = { json: Lists.serialize(list), base: null, dirty: true };
      saveLocal();
      show();
    }],
    ['Save for the PC', () => saveForPc(Lists.parse(local[id].json))],
    ['Delete from this phone', () => deleteList(id), 'quiet'],
  ]);
}

function keep(id, list) {
  local[id].json = Lists.serialize(list);
  local[id].dirty = local[id].json !== local[id].base;
  saveLocal();
}

async function newList() {
  const name = await ask('Name for the new list', 'Tier list');
  if (!name || !name.trim()) return;
  const list = Lists.create(name.trim());
  local[list.id] = { json: Lists.serialize(list), base: null, dirty: true };
  saveLocal();
  location.hash = '#list/' + encodeURIComponent(list.id);
}

function deleteList(id) {
  menu('Delete "' + title(id) + '" from this phone? The game’s own copy is not touched.', [
    ['Delete it', () => {
      delete local[id];
      saveLocal();
      if (current && current.id === id) current = null;
      if (location.hash === '#lists') show();
      else location.hash = '#lists';
    }, 'danger'],
  ]);
}

// ---- sending and keeping safe ----
function saveForPc(list) {
  const name = list.title.endsWith(' (phone)') ? list.title : list.title + ' (phone)';
  saveFile(name + '.json', Lists.serialize(list, name));
  say('Saved "' + name + '.json" to Downloads. On the PC: put it in your import folder (tierlists/exports unless you changed it), then press Import.', true);
}

async function saveAllForPc() {
  const changed = Object.keys(local).filter(id => local[id].dirty);
  if (!changed.length) { say('No list has been changed on this phone.', true); return; }
  for (const id of changed) {
    saveForPc(Lists.parse(local[id].json));
    // Phones drop downloads fired all at once.
    await new Promise(r => setTimeout(r, 700));
  }
  say(changed.length + ' list files saved to Downloads.', true);
}

function backUp() {
  saveFile('tier-lists-backup-' + new Date().toISOString().slice(0, 10) + '.json', JSON.stringify({ backup: 1, lists: local }));
  say('Backup saved to Downloads.', true);
}

async function restoreBackup(file) {
  try {
    const kept = JSON.parse(await file.text());
    if (kept.backup !== 1) throw new Error('not a backup');
    let added = 0;
    for (const record of Object.values(kept.lists)) {
      const list = Lists.parse(record.json);
      // What is on the phone now is never replaced; the backup's version comes in beside it.
      if (local[list.id] && local[list.id].json === record.json) continue;
      if (local[list.id]) { list.id = crypto.randomUUID(); list.title += ' (backup)'; }
      local[list.id] = { json: Lists.serialize(list), base: null, dirty: true };
      added++;
    }
    await saveLocal();
    say(added + ' lists restored.', true);
  } catch (e) {
    say('That is not a backup file.');
  }
}

// ---- the open list ----
function openList(id) {
  const have = local[id];
  if (!have) return null;
  let list;
  try { list = Lists.parse(have.json); } catch (e) { return null; }
  if (!current || current.id !== id) {
    current = { id, list, picker: Lists.picker(), undo: [], ranging: false, multi: false, find: '', skipped: new Set(), back: null, notedOnly: false };
  } else current.list = list;
  return current;
}

/** Every change goes through here, so it can be undone and is kept at once. */
function edit(change) {
  const c = current;
  const before = Lists.serialize(c.list);
  if (!change(c.list)) return false;
  c.undo.push(before);
  if (c.undo.length > 100) c.undo.shift();
  keep(c.id, c.list);
  c.picker.keep(Lists.order(c.list));
  return true;
}

function undo() {
  const c = current;
  if (!c || !c.undo.length) return false;
  c.list = Lists.parse(c.undo.pop());
  keep(c.id, c.list);
  c.picker.keep(Lists.order(c.list));
  return true;
}

function boardPage(id) {
  if (!openList(id)) return [el('p', {}, 'No such list.')];
  const holder = el('div', { id: 'board' });
  wire(holder);
  return [holder];
}

function afterShow(page) {
  if (page === 'list' && current) drawBoard();
}

function hideBoardBars() {
  $('actions').hidden = true;
  document.body.classList.remove('picking');
}

function cellFor(e) {
  const k = Lists.key(e);
  const cell = el('button', { className: 'cell', title: e.name },
    visual(e),
    e.members.length ? el('b', {}, '×' + (e.members.length + 1)) : null,
    e.note ? el('i', { className: 'note' }) : null,
    e.isNew ? el('i', { className: 'new' }) : null);
  cell.dataset.k = k;
  return cell;
}

const hasNote = e => !!e.note || e.members.some(m => m.note);

/** An entry in the notes view: its icon with what was written beside it. */
function notedLine(e) {
  const notes = [e, ...e.members].filter(x => x.note)
    .map(x => el('span', {}, el('strong', {}, x.name), ' ', x.note));
  return el('div', { className: 'noted' }, cellFor(e), el('div', { className: 'grow' }, ...notes));
}

function band(row) {
  const every = row ? row.entries : current.list.tray;
  const entries = current.notedOnly ? every.filter(hasNote) : every;
  // The notes view leaves out rows with nothing written in them.
  if (current.notedOnly && !entries.length) return null;
  const label = el('button', { className: row ? 'label' : 'label tray' },
    el('span', { className: 'fit' }, el('span', { className: 'txt' }, row ? row.label : 'Un­ranked')));
  if (row) {
    label.style.background = hex(row.color);
    label.onclick = () => rowSheet(row);
  }
  const box = el('div', { className: 'band' }, label,
    el('div', { className: 'cells' }, ...entries.map(current.notedOnly ? notedLine : cellFor)));
  box.dataset.row = row ? row.id : '';
  return box;
}

function drawBoard() {
  const c = current;
  const holder = $('board');
  if (!c || !holder) return;
  const name = el('h2', { className: 'title' }, c.list.title);
  name.onclick = () => {
    const now = Date.now();
    if (now - lastTitleTap < 400) renameCurrent();
    lastTitleTap = now;
  };
  const find = el('input', { type: 'search', placeholder: 'Find on this list', value: c.find, enterKeyHint: 'search' });
  find.oninput = () => { c.find = find.value; applyFind(true); };
  const noted = Lists.order(c.list).filter(k => hasNote(Lists.top(c.list, k))).length;
  holder.replaceChildren(...[
    el('div', { className: 'board-head' },
      el('div', { className: 'title-line' }, el('a', { href: '#lists', className: 'back' }, '‹'), name,
        el('button', { className: 'more', textContent: '⋯', onclick: boardMenu })),
      el('div', { className: 'toolbar' },
        el('a', { className: 'button', href: '#rank/' + encodeURIComponent(c.id) }, 'Rank (' + c.list.tray.length + ')'),
        el('a', { className: 'button', href: '#add/' + encodeURIComponent(c.id) }, 'Add'),
        el('button', { textContent: 'Notes (' + noted + ')', className: c.notedOnly ? 'on' : 'quiet',
                       onclick: () => { c.notedOnly = !c.notedOnly; drawBoard(); scrollTo(0, 0); } }),
        el('button', { textContent: 'Undo', id: 'undo', disabled: !c.undo.length, onclick: () => { if (undo()) redraw(); } })),
      find),
    ...c.list.rows.map(band),
    el('p', { className: 'quiet-text' }, c.notedOnly
      ? (noted ? 'Showing only entries with a note.' : 'Nothing has a note yet. Pick an entry, then tap Note.')
      : 'Unranked: ' + c.list.tray.length + '. Tap to pick, hold to drag.'),
    band(null)].filter(Boolean));
  fitLabels(holder);
  applyFind(false);
  paintSelection();
}

/** Draws the board again without losing the place. */
function redraw() {
  const y = scrollY;
  drawBoard();
  scrollTo(0, y);
}

function applyFind(jump) {
  const c = current;
  const words = c.find.toLowerCase().split(/\s+/).filter(Boolean);
  const byKey = new Map(Lists.all(c.list).map(e => [Lists.key(e), e]));
  let first = null;
  for (const cell of document.querySelectorAll('#board .cell')) {
    const e = byKey.get(cell.dataset.k);
    const text = e ? [e, ...e.members].map(x => (x.name + ' ' + x.id + ' ' + x.note).toLowerCase()).join(' ') : '';
    const fits = words.every(w => text.includes(w));
    cell.classList.toggle('dim', words.length > 0 && !fits);
    cell.classList.toggle('found', words.length > 0 && fits);
    if (words.length && fits && !first) first = cell;
  }
  if (jump && first) first.scrollIntoView({ block: 'center' });
}

/** The largest text size at which each row's name fits its box. */
function fitLabels(root) {
  for (const label of root.querySelectorAll('.label')) {
    const box = label.firstChild;
    const text = box.firstChild;
    let size = label.classList.contains('tray') ? 15 : 28;
    label.style.fontSize = size + 'px';
    label.style.wordBreak = 'normal';
    while (size > 7 && (text.scrollWidth > box.clientWidth || text.offsetHeight > box.clientHeight)) {
      size -= 1;
      label.style.fontSize = size + 'px';
      // A single enormous word is broken rather than shrunk to nothing.
      if (size < 11) label.style.wordBreak = 'break-all';
    }
  }
}

async function renameCurrent() {
  const next = await ask('Name of this list', current.list.title);
  if (next && next.trim() && edit(l => { if (l.title === next.trim()) return false; l.title = next.trim(); return true; })) redraw();
}

function boardMenu() {
  menu(current.list.title, [
    ['Rename', renameCurrent],
    ['Add a row', () => { edit(l => { Lists.addRow(l, '?', 0xCFCFCF); return true; }); redraw(); }],
    ['Save for the PC', () => saveForPc(current.list)],
    ['Delete from this phone', () => deleteList(current.id), 'quiet'],
  ]);
}

// ---- picking ----
function tapCell(k) {
  const c = current;
  const order = Lists.order(c.list);
  if (c.ranging) { c.picker.span(order, k); c.ranging = false; }
  else if (c.multi) c.picker.toggle(k);
  else if (c.picker.has(k) && c.picker.keys.length === 1) c.picker.clear();
  else c.picker.only(k);
  paintSelection();
}

function clearSelection() {
  current.picker.clear();
  current.multi = current.ranging = false;
  paintSelection();
}

/** Shows what is picked and the bar of things to do with it, without redrawing the board. */
function paintSelection() {
  const c = current;
  const keys = c.picker.keys;
  const picked = new Set(keys);
  for (const cell of document.querySelectorAll('#board .cell')) cell.classList.toggle('picked', picked.has(cell.dataset.k));
  const undoButton = $('undo');
  if (undoButton) undoButton.disabled = !c.undo.length;
  const bar = $('actions');
  bar.hidden = keys.length === 0;
  document.body.classList.toggle('picking', keys.length > 0);
  if (!keys.length) {
    c.multi = c.ranging = false;
    // The back button was set up to clear the picks; that is no longer needed.
    if (c.back) { const done = c.back; c.back = null; done(); }
    return;
  }
  if (!c.back) c.back = openWithBack(() => { if (current === c && c.back) { c.back = null; clearSelection(); } });
  const first = Lists.find(c.list, c.picker.first);
  const single = keys.length === 1 ? first : null;
  const button = (text, on, action, enabled = true) => el('button', {
    textContent: text, className: on ? 'on' : '', disabled: !enabled, onclick: action });
  const chip = (label, color, rowId) => {
    const b = el('button', { className: 'chip', textContent: label || ' ', onclick: () => moveTo(keys, rowId, null) });
    b.style.background = color;
    return b;
  };
  const status = c.ranging ? 'Tap the other end of the stretch.' : c.multi ? keys.length + ' picked. Tap more.'
    : single ? single.name + (single.note ? ' — ' + single.note : '') : keys.length + ' picked';
  bar.replaceChildren(
    el('div', { className: 'status' }, el('span', { className: 'grow' }, status),
      el('button', { className: 'quiet', textContent: '✕', onclick: clearSelection })),
    el('div', { className: 'chips-row' }, ...c.list.rows.map(r => chip(r.label, hex(r.color), r.id)),
      chip('Unranked', '#9999aa', null)),
    el('div', { className: 'actions-grid' },
      button('Pick more', c.multi, () => { c.multi = !c.multi; c.ranging = false; paintSelection(); }),
      button('Range', c.ranging, () => { c.ranging = !c.ranging; c.multi = false; paintSelection(); }),
      button('Combine', false, combineSelected, keys.length > 1),
      button('Split', false, () => { const k = c.picker.first; edit(l => Lists.split(l, k)); redraw(); }, !!single && single.members.length > 0),
      button('Note', false, noteSelected, !!single),
      button('Info', false, () => infoSheet(c.picker.first), !!single),
      button('Remove', false, removeSelected)));
}

function moveTo(keys, rowId, beforeKey) {
  const c = current;
  edit(l => Lists.move(l, keys, rowId, beforeKey));
  c.picker.clear();
  redraw();
}

function combineSelected() {
  const c = current;
  const into = c.picker.first;
  const others = Lists.order(c.list).filter(k => c.picker.has(k));
  c.picker.only(into);
  c.multi = false;
  edit(l => Lists.combine(l, into, others));
  redraw();
}

async function noteSelected() {
  const k = current.picker.first;
  const note = await ask('Note', Lists.find(current.list, k).note, 500);
  if (note !== null && edit(l => Lists.setNote(l, k, note.trim()))) redraw();
}

function removeSelected() {
  const keys = current.picker.keys;
  current.picker.clear();
  edit(l => keys.map(k => Lists.remove(l, k)).some(Boolean));
  redraw();
  say(keys.length + ' removed. Undo brings them back.', true);
}

/** What an entry is, without leaving the list. */
function infoSheet(k) {
  const e = Lists.find(current.list, k);
  const n = itemFor(e);
  const close = sheet(
    el('div', { className: 'item-head' }, visual(e), el('div', { className: 'grow' }, el('h2', {}, e.name), el('small', {}, e.id))),
    e.note ? textBlock('Note', [e.note]) : null,
    e.members.length ? textBlock('Combined with', e.members.map(m => m.name)) : null,
    ...(n === null ? [] : itemText(n)),
    n === null ? null : el('button', { className: 'wide', textContent: 'Recipes and more',
      onclick: async () => { await close(); location.hash = '#item/' + n; } }),
    el('button', { className: 'wide quiet', textContent: 'Close', onclick: () => close() }));
}

function rowSheet(row) {
  const c = current;
  let color = row.color;
  const input = el('input', { type: 'text', value: row.label, maxLength: 40, enterKeyHint: 'done' });
  const swatches = el('div', { className: 'swatches' }, ...Lists.COLORS.map(rgb => {
    const s = el('button', { className: 'swatch' + (rgb === color ? ' on' : '') });
    s.style.background = hex(rgb);
    s.onclick = () => { color = rgb; swatches.querySelectorAll('.swatch').forEach(x => x.classList.toggle('on', x === s)); };
    return s;
  }));
  const index = c.list.rows.findIndex(r => r.id === row.id);
  const done = async change => { await close(); if (change && edit(change)) redraw(); };
  const close = sheet(
    el('h3', {}, 'Row'), input, swatches,
    el('div', { className: 'buttons' },
      el('button', { textContent: 'Up', disabled: index === 0, onclick: () => done(l => Lists.moveRow(l, row.id, index - 1)) }),
      el('button', { textContent: 'Down', disabled: index === c.list.rows.length - 1,
                     onclick: () => done(l => Lists.moveRow(l, row.id, index + 1)) }),
      el('button', { textContent: 'Delete row', className: 'quiet', onclick: () => done(l => Lists.removeRow(l, row.id)) })),
    el('div', { className: 'buttons' },
      el('button', { textContent: 'Cancel', className: 'quiet', onclick: () => done(null) }),
      el('button', { textContent: 'Done', onclick: () => done(l => Lists.editRow(l, row.id, input.value.trim(), color)) })));
}

// ---- holding and dragging ----
function wire(holder) {
  holder.addEventListener('click', event => {
    // In the notes view, tapping the writing picks the entry too.
    const line = event.target.closest('.noted');
    const cell = event.target.closest('.cell') || line && line.querySelector('.cell');
    if (swallowClick) { swallowClick = false; return; }
    if (cell) tapCell(cell.dataset.k);
  });
  holder.addEventListener('contextmenu', event => event.preventDefault());
  holder.addEventListener('pointerdown', event => {
    const cell = event.target.closest('.cell');
    swallowClick = false;
    if (!cell || !event.isPrimary) return;
    drag = { cell, k: cell.dataset.k, x: event.clientX, y: event.clientY, held: false, moved: false, ghost: null, over: null };
    drag.timer = setTimeout(() => {
      drag.held = true;
      if (navigator.vibrate) navigator.vibrate(15);
      drag.cell.classList.add('held');
    }, HOLD_MS);
  });
  // Until an entry is held, the finger scrolls the page as usual.
  holder.addEventListener('touchmove', event => { if (drag && drag.held) event.preventDefault(); }, { passive: false });
}

addEventListener('pointermove', event => {
  if (!drag) return;
  const far = Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > SLOP;
  if (!drag.held) {
    if (far) endDrag();
    return;
  }
  if (!drag.moved && !far) return;
  if (!drag.moved) {
    drag.moved = true;
    const count = current.picker.has(drag.k) ? current.picker.keys.length : 1;
    drag.ghost = el('div', { className: 'ghost' }, visual(Lists.find(current.list, drag.k)), count > 1 ? el('b', {}, String(count)) : null);
    document.body.append(drag.ghost);
    scrollNearEdges();
  }
  drag.at = { x: event.clientX, y: event.clientY };
  drag.ghost.style.left = event.clientX + 'px';
  drag.ghost.style.top = event.clientY + 'px';
  markUnder();
});

function markUnder() {
  if (!drag || !drag.at) return;
  const under = document.elementFromPoint(drag.at.x, drag.at.y);
  const target = under && (under.closest('#board .cell') || under.closest('#board .band'));
  if (drag.over === target) return;
  if (drag.over) drag.over.classList.remove('over');
  drag.over = target;
  if (target) target.classList.add('over');
}

/** A finger held near the top or bottom scrolls, so any row can be reached. */
function scrollNearEdges() {
  if (!drag || !drag.moved) return;
  if (drag.at) {
    const top = 90;
    const bottom = innerHeight - 110;
    if (drag.at.y < top) scrollBy(0, -Math.ceil((top - drag.at.y) / 5));
    else if (drag.at.y > bottom) scrollBy(0, Math.ceil((drag.at.y - bottom) / 5));
    markUnder();
  }
  requestAnimationFrame(scrollNearEdges);
}

addEventListener('pointerup', () => {
  if (!drag) return;
  const { held, moved, k, over } = drag;
  const right = over && over.classList.contains('cell') && drag.at
    && drag.at.x > over.getBoundingClientRect().left + over.offsetWidth / 2;
  endDrag();
  if (!held) return;
  swallowClick = true;
  setTimeout(() => { swallowClick = false; }, 400);
  const c = current;
  if (!moved) {
    // Held and let go: start picking several.
    c.multi = true;
    c.ranging = false;
    if (!c.picker.has(k)) c.picker.toggle(k);
    paintSelection();
    return;
  }
  if (!over) return;
  const keys = c.picker.has(k) ? c.picker.keys : [k];
  if (over.classList.contains('cell')) {
    const target = over.dataset.k;
    if (keys.includes(target)) return;
    const place = Lists.whereIs(c.list, target);
    const row = place.rowId === null ? c.list.tray : c.list.rows.find(r => r.id === place.rowId).entries;
    // Dropping on the right half means after that one.
    let before = target;
    if (right) {
      const next = row.slice(place.index + 1).find(e => !keys.includes(Lists.key(e)));
      before = next ? Lists.key(next) : null;
    }
    moveTo(keys, place.rowId, before);
  } else {
    moveTo(keys, over.dataset.row || null, null);
  }
});

addEventListener('pointercancel', endDrag);

function endDrag() {
  if (!drag) return;
  clearTimeout(drag.timer);
  drag.cell.classList.remove('held');
  if (drag.over) drag.over.classList.remove('over');
  if (drag.ghost) drag.ghost.remove();
  drag = null;
}

// ---- ranking one at a time ----
function rankPage(id) {
  if (!openList(id)) return [el('p', {}, 'No such list.')];
  const holder = el('div', {});
  const draw = () => {
    const c = current;
    const waiting = c.list.tray.filter(e => !c.skipped.has(Lists.key(e)));
    const total = Lists.order(c.list).length;
    const head = el('div', { className: 'title-line' },
      el('a', { href: '#list/' + encodeURIComponent(id), className: 'back' }, '‹'),
      el('strong', { className: 'grow' }, c.list.title),
      el('small', {}, c.list.tray.length + ' of ' + total + ' left'));
    if (!waiting.length) {
      holder.replaceChildren(head, el('p', {}, c.list.tray.length ? 'Only skipped ones are left.' : 'Everything is ranked.'),
        c.skipped.size ? el('button', { className: 'wide', textContent: 'Go through the skipped ones', onclick: () => { c.skipped.clear(); draw(); } }) : null,
        el('button', { className: 'wide quiet', textContent: 'Undo last', disabled: !c.undo.length, onclick: () => { undo(); draw(); } }));
      return;
    }
    const e = waiting[0];
    const k = Lists.key(e);
    const n = itemFor(e);
    const choose = el('div', { className: 'rank-rows' }, ...c.list.rows.map(row => {
      const b = el('button', { textContent: row.label || ' ', onclick: () => { edit(l => Lists.move(l, [k], row.id, null)); draw(); scrollTo(0, 0); } });
      b.style.background = hex(row.color);
      // Long names get smaller letters rather than being broken mid-word.
      if (row.label.length > 12) b.style.fontSize = '12px';
      return b;
    }));
    holder.replaceChildren(head,
      el('div', { className: 'rank-card' }, visual(e), el('h2', {}, e.name),
        el('small', {}, n === null ? e.id : modName(data.items[n].m)),
        e.members.length ? el('p', {}, '×' + (e.members.length + 1) + ' combined') : null,
        e.note ? el('p', {}, e.note) : null),
      el('div', { className: 'rank-text' }, ...(n === null ? [] : itemText(n))),
      el('div', { className: 'rank-bar' }, choose,
        el('div', { className: 'buttons' },
          el('button', { textContent: 'Undo', className: 'quiet', disabled: !c.undo.length, onclick: () => { undo(); draw(); } }),
          el('button', { textContent: 'Note', className: 'quiet', onclick: async () => {
            const note = await ask('Note', e.note, 500);
            if (note !== null) { edit(l => Lists.setNote(l, k, note.trim())); draw(); }
          } }),
          n === null ? null : el('a', { className: 'button quiet', href: '#item/' + n }, 'Recipes'),
          el('button', { textContent: 'Skip', onclick: () => { c.skipped.add(k); draw(); scrollTo(0, 0); } }))));
  };
  draw();
  return [holder];
}

// ---- adding items ----
function addPage(id, page) {
  if (!openList(id)) return [el('p', {}, 'No such list.')];
  return searchable(page, 'Add to ' + current.list.title + ': search, @mod, #tag', query => {
    const head = el('div', { className: 'title-line' },
      el('a', { href: '#list/' + encodeURIComponent(id), className: 'back' }, '‹'), el('strong', { className: 'grow' }, 'Back to the list'));
    if (!query.trim()) return [head, el('p', {}, 'Type a name, @mod or #tag. Tap + to add one.')];
    const found = matching(query);
    const row = n => {
      const entry = entryFor(n);
      const has = () => Lists.contains(current.list, Lists.key(entry));
      const button = el('button', { className: 'plus' });
      const paint = () => { button.textContent = has() ? '✓' : '+'; button.classList.toggle('on', has()); };
      button.onclick = event => {
        event.preventDefault();
        if (has()) return;
        edit(l => Lists.add(l, entryFor(n), null));
        paint();
      };
      paint();
      return itemRow(n, button);
    };
    const all = found.length > 1 && found.length <= 1000 ? el('button', { className: 'wide', textContent: 'Add all ' + found.length, onclick: () => {
      let added = 0;
      edit(l => { for (const n of found) if (Lists.add(l, entryFor(n), null)) added++; return added > 0; });
      say(added + ' added to Unranked.', true);
      show();
    } }) : null;
    return [head, el('p', { className: 'quiet-text' }, found.length + ' found'), all, endless(found, row)];
  });
}

/** The list entry for an item of the export, as the game would make it. */
function entryFor(n) {
  const item = data.items[n];
  // Fluids, spell parts and the like are their own sort of entry.
  if (item.o && item.k) return { kind: 'OTHER', id: item.k, name: item.n || item.id, note: '', isNew: false,
                                 members: [], data: null };
  return { kind: 'ITEM', id: item.k || item.id, name: item.n || item.id, note: '', isNew: false, members: [],
           data: item.s || JSON.stringify({ id: item.id, count: 1 }) };
}

function addToListDialog(n) {
  const entry = entryFor(n);
  const put = id => {
    const list = Lists.parse(local[id].json);
    const added = Lists.add(list, entry, null);
    if (added) keep(id, list);
    say(added ? 'Added to "' + list.title + '" (in Unranked).' : 'Already on "' + list.title + '".', true);
  };
  menu('Add to which list?', [
    ...Object.keys(local).sort((a, b) => title(a).localeCompare(title(b))).map(id => [title(id), () => put(id)]),
    ['New list…', async () => {
      const name = await ask('Name for the new list', 'Tier list');
      if (!name || !name.trim()) return;
      const list = Lists.create(name.trim());
      local[list.id] = { json: Lists.serialize(list), base: null, dirty: true };
      put(list.id);
    }, 'quiet'],
  ]);
}
