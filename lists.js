'use strict';
// Tier lists as the mod's list files hold them (see ListCodec.java), and the edits made to them. The rules
// mirror TierList.java: an entry may be combined into another, whose members are kept inside it.
// No page code in here, so selftest.html can check it.
const Lists = (() => {
  const COLORS = [0xFF7F7F, 0xFFBF7F, 0xFFDF7F, 0xFFFF7F, 0xBFFF7F, 0x7FFF7F,
                  0x7FFFFF, 0x7FBFFF, 0x7F7FFF, 0xFF7FFF, 0xBF7FBF, 0xCFCFCF];
  const KINDS = ['ITEM', 'MOB', 'MOD', 'OTHER'];
  const key = e => e.kind + '|' + e.id;

  function text(o, name, what) {
    if (typeof o[name] !== 'string') throw new Error('Missing "' + name + '"' + (what ? ' in ' + what : ''));
    return o[name];
  }

  function readEntry(o, seen) {
    if (!o || typeof o !== 'object') throw new Error('Expected an entry');
    if (!KINDS.includes(o.kind)) throw new Error('Unknown kind: ' + o.kind);
    const e = { kind: o.kind, id: text(o, 'id', 'an entry'), name: text(o, 'name', 'an entry'),
                note: typeof o.note === 'string' ? o.note : '', isNew: o.new === true,
                data: typeof o.data === 'string' ? o.data : null, members: [] };
    if (seen.has(key(e))) throw new Error('Listed twice: ' + e.id);
    seen.add(key(e));
    if (o.combined !== undefined) {
      if (!Array.isArray(o.combined)) throw new Error('"combined" should be a list');
      e.members = o.combined.map(m => readEntry(m, seen));
    }
    return e;
  }

  /** Throws an Error with a plain message when the text is not a list file. */
  function parse(json) {
    let o;
    try { o = JSON.parse(json); } catch (e) { throw new Error('Not valid JSON'); }
    if (!o || o.format !== 1) throw new Error('Unknown file format; it may be from a newer version');
    if (!Array.isArray(o.rows) || !Array.isArray(o.tray)) throw new Error('Not a tier list file');
    const seen = new Set();
    const ids = new Set();
    const list = { id: text(o, 'id'), title: text(o, 'title'), rows: [], tray: [],
                   rules: Array.isArray(o.rules) ? o.rules : [], removed: [] };
    for (const r of o.rows) {
      const id = text(r, 'id', 'a row');
      if (ids.has(id)) throw new Error('Two rows share an id');
      ids.add(id);
      if (!/^#[0-9a-fA-F]{6}$/.test(r.color || '')) throw new Error('Bad color: ' + r.color);
      if (!Array.isArray(r.entries)) throw new Error('Missing list "entries"');
      list.rows.push({ id, label: text(r, 'label', 'a row'), color: parseInt(r.color.slice(1), 16),
                       entries: r.entries.map(e => readEntry(e, seen)) });
    }
    list.tray = o.tray.map(e => readEntry(e, seen));
    for (const r of Array.isArray(o.removed) ? o.removed : []) {
      if (r && KINDS.includes(r.kind) && typeof r.id === 'string' && !seen.has(r.kind + '|' + r.id)) {
        list.removed.push({ kind: r.kind, id: r.id });
      }
    }
    return list;
  }

  function writeEntry(e) {
    const o = { kind: e.kind, id: e.id, name: e.name };
    if (e.note) o.note = e.note;
    if (e.isNew) o.new = true;
    if (e.data !== null && e.data !== undefined) o.data = e.data;
    if (e.members.length) o.combined = e.members.map(writeEntry);
    return o;
  }

  /** The file text. {@code title} replaces the list's own name in the file only. */
  function serialize(list, title) {
    return JSON.stringify({
      format: 1, id: list.id, title: title === undefined ? list.title : title,
      rows: list.rows.map(r => ({ id: r.id, label: r.label, color: '#' + r.color.toString(16).padStart(6, '0'),
                                  entries: r.entries.map(writeEntry) })),
      tray: list.tray.map(writeEntry), rules: list.rules, removed: list.removed,
    }, null, 2);
  }

  const copy = list => parse(serialize(list));

  function create(title) {
    const list = { id: crypto.randomUUID(), title, rows: [], tray: [], rules: [], removed: [] };
    ['S', 'A', 'B', 'C', 'D'].forEach((label, i) => addRow(list, label, COLORS[i]));
    return list;
  }

  // ---- reading ----
  const buckets = list => [...list.rows.map(r => r.entries), list.tray];
  const bucketOf = (list, rowId) => rowId === null ? list.tray : list.rows.find(r => r.id === rowId).entries;
  /** Where a top-level entry stands: its row's id (null for the tray) and place. */
  function whereIs(list, k) {
    for (const row of list.rows) {
      const i = row.entries.findIndex(e => key(e) === k);
      if (i >= 0) return { rowId: row.id, index: i };
    }
    const i = list.tray.findIndex(e => key(e) === k);
    return i >= 0 ? { rowId: null, index: i } : null;
  }
  /** Every entry standing on its own, rows from the top, then the tray. */
  const order = list => buckets(list).flat().map(key);
  const all = list => buckets(list).flat().flatMap(e => [e, ...e.members]);
  function find(list, k) { return all(list).find(e => key(e) === k) || null; }
  const contains = (list, k) => find(list, k) !== null;
  const top = (list, k) => buckets(list).flat().find(e => key(e) === k) || null;

  // ---- editing (each returns whether anything changed) ----
  function add(list, entry, rowId, index) {
    if (contains(list, key(entry))) return false;
    const b = bucketOf(list, rowId);
    b.splice(Math.max(0, Math.min(index === undefined ? b.length : index, b.length)), 0, { members: [], ...entry });
    list.removed = list.removed.filter(r => r.kind + '|' + r.id !== key(entry));
    return true;
  }

  function forget(list, e) {
    if (!list.removed.some(r => r.kind === e.kind && r.id === e.id)) list.removed.push({ kind: e.kind, id: e.id });
  }

  /** A combined entry takes all it holds with it; a member goes alone. */
  function remove(list, k) {
    const own = top(list, k);
    if (own) {
      for (const b of buckets(list)) { const i = b.indexOf(own); if (i >= 0) b.splice(i, 1); }
      [own, ...own.members].forEach(e => forget(list, e));
      return true;
    }
    for (const holder of buckets(list).flat()) {
      const i = holder.members.findIndex(m => key(m) === k);
      if (i >= 0) { forget(list, holder.members[i]); holder.members.splice(i, 1); return true; }
    }
    return false;
  }

  /** Moves entries standing on their own, in the order given, to just before {@code beforeKey} or the end. */
  function move(list, keys, rowId, beforeKey) {
    const lifted = [];
    for (const k of keys) {
      const own = top(list, k);
      if (!own || lifted.includes(own)) continue;
      for (const b of buckets(list)) { const i = b.indexOf(own); if (i >= 0) b.splice(i, 1); }
      lifted.push(own);
    }
    if (!lifted.length) return false;
    const target = bucketOf(list, rowId);
    let at = beforeKey === null || beforeKey === undefined ? -1 : target.findIndex(e => key(e) === beforeKey);
    if (at < 0) at = target.length;
    // Moving between rows means it has been seen; the tray keeps its "new" marks.
    target.splice(at, 0, ...lifted.map(e => rowId === null ? e : { ...e, isNew: false }));
    return true;
  }

  function combine(list, intoKey, others) {
    const into = top(list, intoKey);
    if (!into) return false;
    const taken = [];
    for (const k of others) {
      if (k === intoKey) continue;
      const e = top(list, k);
      if (!e) continue;
      for (const b of buckets(list)) { const i = b.indexOf(e); if (i >= 0) b.splice(i, 1); }
      taken.push({ ...e, members: [], isNew: false }, ...e.members);
    }
    into.members.push(...taken);
    return taken.length > 0;
  }

  function split(list, k) {
    for (const b of buckets(list)) {
      const i = b.findIndex(e => key(e) === k && e.members.length);
      if (i >= 0) { const members = b[i].members; b[i].members = []; b.splice(i + 1, 0, ...members); return true; }
    }
    return false;
  }

  function setNote(list, k, note) {
    const e = find(list, k);
    if (!e || e.note === note) return false;
    e.note = note;
    return true;
  }

  function addRow(list, label, color) {
    const row = { id: 'r' + crypto.randomUUID().replace(/-/g, '').slice(0, 8), label, color, entries: [] };
    list.rows.push(row);
    return row;
  }

  function editRow(list, rowId, label, color) {
    const row = list.rows.find(r => r.id === rowId);
    if (!row || (row.label === label && row.color === color)) return false;
    row.label = label; row.color = color;
    return true;
  }

  function moveRow(list, rowId, index) {
    const i = list.rows.findIndex(r => r.id === rowId);
    if (i < 0) return false;
    const [row] = list.rows.splice(i, 1);
    const at = Math.max(0, Math.min(index, list.rows.length));
    list.rows.splice(at, 0, row);
    return at !== i;
  }

  /** A deleted row's entries go to the tray. */
  function removeRow(list, rowId) {
    const i = list.rows.findIndex(r => r.id === rowId);
    if (i < 0) return false;
    list.tray.push(...list.rows[i].entries);
    list.rows.splice(i, 1);
    return true;
  }

  // ---- picking, as on the board in the game (Selection.java) ----
  function picker() {
    let keys = [];
    let anchor = null;
    const self = {
      get keys() { return keys; },
      get first() { return keys[0] || null; },
      has: k => keys.includes(k),
      clear() { keys = []; anchor = null; },
      only(k) { keys = [k]; anchor = k; },
      toggle(k) { keys = keys.includes(k) ? keys.filter(x => x !== k) : [...keys, k]; anchor = k; },
      /** Adds everything between the last pick and this one. */
      range(ord, k) {
        const from = ord.indexOf(anchor), to = ord.indexOf(k);
        if (from < 0 || to < 0) keys = keys.includes(k) ? keys : [...keys, k];
        else for (const x of ord.slice(Math.min(from, to), Math.max(from, to) + 1)) if (!keys.includes(x)) keys.push(x);
        anchor = k;
      },
      /** Exactly the stretch from the last single pick to this one. */
      span(ord, k) {
        const start = anchor;
        if (start === null || !ord.includes(start) || !ord.includes(k)) { self.only(k); return; }
        self.only(start);
        self.range(ord, k);
        anchor = start;
      },
      /** Forgets what is no longer there. */
      keep(present) { keys = keys.filter(k => present.includes(k)); if (!keys.includes(anchor)) anchor = keys[0] || null; },
    };
    return self;
  }

  return { COLORS, key, parse, serialize, copy, create, order, all, find, contains, top, whereIs,
           add, remove, move, combine, split, setNote, addRow, editRow, moveRow, removeRow, picker };
})();
