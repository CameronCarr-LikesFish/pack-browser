// Keeps the app itself on the phone so it opens with no connection. Raise the number after a change.
const CACHE = 'packbrowser-10';
const FILES = ['./', 'index.html', 'ui.js', 'app.js', 'recipes.js', 'board.js', 'lists.js', 'pack.js', 'manifest.webmanifest'];

self.addEventListener('install', event => {
  // 'reload' fetches fresh copies; the browser's own cache could otherwise hand back the old ones.
  event.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(names => Promise.all(names.filter(n => n !== CACHE).map(n => caches.delete(n))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  // Opening from the home screen may add to the address; it is still the same page.
  event.respondWith(caches.match(event.request, { ignoreSearch: true }).then(kept => kept || fetch(event.request)));
});
