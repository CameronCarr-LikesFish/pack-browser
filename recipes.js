'use strict';
// Recipes: drawn from their slot data, over a picture where the recipe type draws more than slots.
// A full export has every recipe in recipes/<type>.json and, for each item, where it appears in
// uses/<item number / 256>.json. A test export has only crafting recipes and samples.

function json(name) {
  if (!data.jsons.has(name)) data.jsons.set(name, data.pack.json(name));
  return data.jsons.get(name);
}

/** One recipe. {@code background} is a picture's name or null; then every slot is drawn. */
function recipeBoard(recipe, background) {
  const room = Math.min(innerWidth, 760) - 24;
  const scale = Math.min(3, room / recipe.w);
  const box = el('div', { className: 'recipe' });
  box.style.width = recipe.w * scale + 'px';
  box.style.height = recipe.h * scale + 'px';
  if (background) {
    const image = el('img', { className: 'sample', alt: '' });
    picture(background).then(url => { image.src = url; }, () => {});
    box.append(image);
  }
  const choices = el('div', { className: 'choices', hidden: true });
  for (const [role, set, x, y, count, empty] of recipe.s) {
    // Over a picture, only the slots it left empty are filled in.
    if (background && !empty) continue;
    const takes = data.sets[set];
    const look = background ? 'slot clear' : role === 1 ? 'slot out' : 'slot';
    const slot = el('button', { className: look, title: data.items[takes[0]].n || '' },
      icon(takes[0]),
      count > 1 ? el('b', {}, String(count)) : null,
      takes.length > 1 ? el('i', {}, '+' + (takes.length - 1)) : null);
    Object.assign(slot.style, { left: x * scale + 'px', top: y * scale + 'px',
      width: 16 * scale + 'px', height: 16 * scale + 'px' });
    slot.onclick = () => {
      if (takes.length === 1) location.hash = '#item/' + takes[0];
      else {
        choices.replaceChildren(el('p', {}, 'Any one of ' + takes.length + ':'), endless(takes, n => itemRow(n), { count: 0 }, 30));
        choices.hidden = !choices.hidden;
      }
    };
    box.append(slot);
  }
  return el('div', { className: 'recipe-card' }, box, choices);
}

/** A recipe of a full export: its own picture, else the one its type shares. */
const fullRecipe = (type, recipe) => recipeBoard(recipe, recipe.p || type.bg || null);

// ---- an item's recipes ----
function recipesFor(n) {
  return data.full ? fullRecipesFor(n) : testRecipesFor(n);
}

function testRecipesFor(n) {
  const section = (title, list) => list.length ? el('div', {}, el('h3', {}, title + ' (' + list.length + ' crafting)'),
    endless(list, r => recipeBoard(data.crafting[r], null), { count: 0 }, 8)) : null;
  const made = data.madeBy.get(n) || [];
  const used = data.usedIn.get(n) || [];
  return el('div', {}, section('Made from', made), section('Used in', used),
    made.length || used.length ? null : el('p', { className: 'quiet-text' },
      'No crafting recipe. Other kinds of recipe come with the full export (/tierlist phoneexport).'));
}

function fullRecipesFor(n) {
  const holder = el('div', {}, el('p', { className: 'quiet-text' }, 'Looking for recipes…'));
  json('uses/' + (n >> 8) + '.json').then(shard => {
    const entries = shard[n] || [];
    const part = (title, role) => {
      const mine = entries.filter(e => e[1] === role);
      if (!mine.length) return null;
      return el('div', {}, el('h3', {}, title),
        ...mine.map(([type, , numbers, total]) => folded(data.types[type], type, numbers, total, mine.length === 1)));
    };
    const made = part('Made from', 1);
    const used = part('Used in', 0);
    holder.replaceChildren(...[made, used].filter(Boolean));
    if (!made && !used) holder.append(el('p', { className: 'quiet-text' }, 'No recipes use or make this.'));
  }, () => { holder.replaceChildren(el('p', { className: 'quiet-text' }, 'Recipes could not be read.')); });
  return holder;
}

/** One kind of recipe for an item, closed until tapped. */
function folded(type, number, numbers, total, openNow) {
  const body = el('div', {});
  const box = el('details', { className: 'recipes' }, el('summary', {}, type.title + ' (' + total + ') · ' + modName(type.id.split(':')[0])), body);
  box.addEventListener('toggle', () => {
    if (!box.open || body.childElementCount) return;
    json('recipes/' + number + '.json').then(all => {
      body.append(endless(numbers, r => fullRecipe(type, all[r]), { count: 0 }, 6));
      if (total > numbers.length) {
        body.append(el('p', { className: 'quiet-text' }, 'Showing the first ' + numbers.length + ' of ' + total + '.'));
      }
    });
  });
  if (openNow) box.open = true;
  return box;
}

// ---- recipe types ----
function typeList(query) {
  const wanted = query.toLowerCase().trim();
  return data.types.map((t, n) => [t, n])
    .filter(([t]) => !wanted || (t.title + ' ' + t.id).toLowerCase().includes(wanted))
    .sort((a, b) => a[0].title.localeCompare(b[0].title))
    .map(([t, n]) => el('a', { className: 'row', href: '#type/' + n },
      el('span', { className: 'grow' }, t.title, el('small', {}, modName(t.id.split(':')[0]))),
      el('small', {}, String(t.count))));
}

function typePage(n, page) {
  const t = data.types[n];
  if (!t) return [el('p', {}, 'No such recipe type.')];
  if (!data.full) {
    const samples = t.samples.map(s => recipeBoard(s, s.png));
    return [el('h2', {}, t.title), el('p', { className: 'quiet-text' }, t.count + ' recipes, ' + samples.length + ' samples here'), ...samples];
  }
  const holder = el('div', {}, el('p', { className: 'quiet-text' }, 'Loading…'));
  let shown = shownCounts.get(page);
  if (!shown) shownCounts.set(page, shown = { count: 0 });
  json('recipes/' + n + '.json').then(all => {
    holder.replaceChildren(endless(all, recipe => fullRecipe(t, recipe), shown, 8));
    scrollTo(0, scrolls.get('type/' + n) || 0);
  }, () => holder.replaceChildren(el('p', {}, 'These recipes were not exported.')));
  return [el('h2', {}, t.title), el('p', { className: 'quiet-text' }, t.count + ' recipes'), holder];
}
