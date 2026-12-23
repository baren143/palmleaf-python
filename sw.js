const V = '0b8678c74b', SHELL = 'palmleaf-' + V, PY = 'palmleaf-py', LIB = 'palmleaf-lib', FILES = ["./","app.js","worker.js","app.css","manifest.webmanifest","fonts/jb.woff2","fonts/is.woff2","icons/icon-192.png","icons/apple-180.png"], PYV = '314.0.8';
self.addEventListener('install', e => e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('palmleaf-') && ![SHELL, PY, LIB].includes(k)) await caches.delete(k);
  const c = await caches.open(PY); for (const r of await c.keys()) if (!r.url.includes('pv=' + PYV)) await c.delete(r);
  await self.clients.claim();
})()));
function iso(r) {
  if (!r || r.type === 'opaque' || r.status === 0) return r;
  const h = new Headers(r.headers); h.set('Cross-Origin-Opener-Policy', 'same-origin'); h.set('Cross-Origin-Embedder-Policy', 'require-corp'); h.set('Cross-Origin-Resource-Policy', 'cross-origin');
  if (r.url.endsWith('.wasm')) h.set('Content-Type', 'application/wasm');
  return new Response(r.status === 204 || r.status === 304 ? null : r.body, { status: r.status, statusText: r.statusText, headers: h });
}
async function keep(name, key, req) { const c = await caches.open(name), hit = await c.match(key); if (hit) return hit; const r = await fetch(req); if (r.ok) await c.put(key, r.clone()).catch(() => {}); return r; }
self.addEventListener('fetch', e => {
  const q = e.request, u = new URL(q.url), scope = new URL(self.registration.scope);
  if (q.method !== 'GET') return;
  if (u.origin === scope.origin && u.pathname.startsWith(scope.pathname)) {
    const rel = u.pathname.slice(scope.pathname.length);
    if (q.mode === 'navigate' && rel && rel !== 'index.html') return;
    if (rel.startsWith('py/')) return e.respondWith(keep(PY, scope.href + rel + '?pv=' + PYV, q).then(iso));
    return e.respondWith((async () => iso((await (await caches.open(SHELL)).match(q.mode === 'navigate' ? './' : q, { ignoreSearch: true })) || await fetch(q)))());
  }
  if (/(^|\.)jsdelivr\.net$/.test(u.hostname) || u.hostname === 'files.pythonhosted.org') return e.respondWith(keep(LIB, q.url, q));
  if (u.hostname === 'pypi.org') return e.respondWith(fetch(q).then(async r => { if (r.ok) (await caches.open(LIB)).put(q.url, r.clone()); return r; }).catch(async x => { const m = await caches.match(q.url); if (m) return m; throw x; }));
});
