const CACHE = 'ryadom-v3';
const SHELL = ['./', 'index.html', 'app.js', 'ai.js', 'locales.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys()
  .then(ks => Promise.all(ks.filter(k => k.startsWith('ryadom-') && k !== CACHE).map(k => caches.delete(k))))
  .then(() => self.clients.claim())));
// GitHub Pages cannot send these headers, and without them the browser gives the AI model only one CPU thread.
function isolated(r) {
  const headers = new Headers(r.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers });
}
// Network first for own files, so updates arrive at once; cache only when offline.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy))); }
    return r.status === 200 ? isolated(r) : r;
  }).catch(async () => {
    const r = await caches.match(e.request, { ignoreSearch: true });
    return r ? isolated(r) : Response.error();
  }));
});
