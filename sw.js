/* Richart 權益聰明切 Pro — Service Worker v2.2.0
 * 策略：所有 HTML / JS / CSS / JSON 一律採用 Network-First（有網路永遠優先抓最新版，沒網路才退回離線快取），
 * 字型與圖示採用 Cache-First，徹底解決 iPhone Safari / 主畫面 App 卡在舊版快取的問題。
 */
const CACHE_NAME = 'richart-pro-v2.2.0';
const ASSETS = [
  './',
  './index.html',
  './version.json',
  './manifest.webmanifest',
  './assets/css/style.css',
  './js/engine.js',
  './js/app.js',
  './data/rules.json',
  './data/holidays.json',
  './data/nccc.json',
  './fonts/barlow-700.woff2',
  './icons/favicon-32.png',
  './icons/favicon-96.png',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('message', event => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // 字型與圖示不常變動：快取優先
  if (/\.(woff2?|png|ico|svg)$/i.test(url.pathname)) {
    event.respondWith(
      caches.match(event.request).then(cached => cached || fetch(event.request).then(res => {
        if (res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(event.request, clone));
        }
        return res;
      }))
    );
    return;
  }

  // HTML、JS、CSS、JSON：一律網路優先（確保每次重整都是最新版），斷網時自動使用快取
  event.respondWith(
    fetch(event.request, { cache: 'no-cache' })
      .then(res => {
        if (res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(event.request, clone));
        }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});
