'use strict';
// Офлайн-оболочка приложения. По сети — всегда свежие файлы; если сети нет, отдаём то, что было в прошлый раз,
// чтобы вместо белого экрана открылось само приложение (а уже оно покажет «нет связи»).
const CACHE = 'lbx-v1';
const SHELL = ['/', 'index.html', 'style.css', 'app.js', 'viz.js', 'smart.js', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => { }).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
const timed = (p, ms) => new Promise(res => { const t = setTimeout(() => res(null), ms); p.then(r => { clearTimeout(t); res(r); }, () => { clearTimeout(t); res(null); }); });

self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.origin !== location.origin) return;
  if (u.pathname.startsWith('/api/') || u.pathname.startsWith('/m/')) return; // данные и звук — всегда из сети
  // проверили, как у приложения дела (жив ли компьютер)? отметка в кэше — страница по ней показывает «нет связи»
  const put = async (copy, ok) => { try { const c = await caches.open(CACHE); await c.put(copy, ok ? await fetch(copy, { cache: 'no-cache' }) : new Response('', { status: 503 })); } catch { } };
  if (r.mode === 'navigate') {
    e.respondWith((async () => {
      try { const res = await fetch(r); put('index.html', res.ok); return res; }
      catch { return (await caches.match('index.html')) || (await caches.match('/')) || new Response('Нет связи', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }); }
    })());
    return;
  }
  // оболочка (скрипты, стили, значок): сначала сеть, но не ждём дольше 4 с
  if (/.(?:js|css|webmanifest|png)$/.test(u.pathname) || u.pathname === '/') {
    e.respondWith((async () => {
      const net = await timed(fetch(r), 4000);
      if (net && net.ok) { const c = await caches.open(CACHE); c.put(r, net.clone()).catch(() => { }); return net; }
      return (await caches.match(r)) || net || new Response('', { status: 504 });
    })());
  }
});
