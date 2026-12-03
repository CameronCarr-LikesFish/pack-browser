'use strict';
// Small page helpers: building elements, dialogs the back button closes, short messages.
const $ = id => document.getElementById(id);

function el(tag, attributes, ...children) {
  const e = document.createElement(tag);
  Object.assign(e, attributes);
  e.append(...children.filter(c => c !== null && c !== undefined && c !== false));
  return e;
}

// ---- things the back button closes ----
const backStack = [];

/** Registers something open. Returns a function that closes it as if Back had been pressed. */
function openWithBack(onClose) {
  backStack.push(onClose);
  history.pushState({ depth: backStack.length }, '');
  return () => new Promise(resolve => {
    if (!backStack.includes(onClose)) { resolve(); return; }
    addEventListener('popstate', () => resolve(), { once: true });
    history.back();
  });
}

addEventListener('popstate', event => {
  const depth = event.state && event.state.depth || 0;
  while (backStack.length > depth) backStack.pop()();
});

/** A sheet from the bottom of the screen. Returns its close function. */
function sheet(...content) {
  const back = el('div', { className: 'sheet-back' }, el('div', { className: 'sheet' }, ...content));
  document.body.append(back);
  const close = openWithBack(() => back.remove());
  back.onclick = event => { if (event.target === back) close(); };
  return close;
}

/** A list of actions: [label, action, className]. */
function menu(title, actions) {
  const close = sheet(el('h3', {}, title), ...actions.filter(Boolean).map(([label, action, kind]) =>
    el('button', { className: 'wide ' + (kind || ''), textContent: label, onclick: async () => { await close(); action(); } })));
}

/** Asks for a line of text; resolves to null when dismissed. */
function ask(title, value, longest = 80) {
  return new Promise(resolve => {
    let answer = null;
    const input = el('input', { type: 'text', value: value || '', maxLength: longest, enterKeyHint: 'done' });
    const back = el('div', { className: 'sheet-back top' }, el('div', { className: 'sheet' },
      el('h3', {}, title), input,
      el('div', { className: 'buttons' },
        el('button', { textContent: 'Cancel', className: 'quiet', onclick: () => close() }),
        el('button', { textContent: 'OK', onclick: () => { answer = input.value; close(); } }))));
    document.body.append(back);
    const close = openWithBack(() => { back.remove(); resolve(answer); });
    input.onkeydown = e => { if (e.key === 'Enter') { answer = input.value; close(); } };
    input.focus();
    input.select();
  });
}

let toastTimer = null;
/** A message that goes away by itself; a problem stays until tapped. */
function say(text, good) {
  const box = $('toast');
  clearTimeout(toastTimer);
  box.hidden = !text;
  box.textContent = text;
  box.className = good ? 'good' : '';
  box.onclick = () => { box.hidden = true; };
  if (good) toastTimer = setTimeout(() => { box.hidden = true; }, 3500);
}

/** Rows that appear as the page is scrolled to them. {@code shown} remembers how far one had got. */
function endless(values, make, shown = { count: 0 }, chunk = 60) {
  const box = el('div', {});
  const end = el('div', { className: 'sentinel' });
  box.append(end);
  let made = 0;
  const upTo = target => {
    for (; made < Math.min(target, values.length); made++) end.before(make(values[made], made));
    shown.count = made;
  };
  upTo(Math.max(chunk, shown.count));
  const watcher = new IntersectionObserver(seen => {
    if (seen.some(s => s.isIntersecting)) {
      upTo(made + chunk);
      if (made >= values.length) watcher.disconnect();
    }
  }, { rootMargin: '600px' });
  watcher.observe(end);
  return box;
}

function saveFile(name, text, type = 'application/json') {
  const link = el('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name.replace(/[^\w .()-]+/g, '_') });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}
