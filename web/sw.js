// Service Worker：介面檔案離線可用；目錄資料「網路優先、失敗時用快取」。
// v3：目錄改成分片（top／index／search／d/<n>），版本號放在網址 ?v=；同一個檔案只留最新一版的快取。
// v4：同一個網域（github.io）下還有其他目錄網站，清舊快取時只刪本站的（shell-／data- 開頭）。
const VERSION = 'v5';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 't2s.json', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(`shell-${VERSION}`).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => /^(shell|data)-/.test(k) && !k.endsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // 縮圖等外部資源不快取
  if (url.pathname.includes('/data/')) {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          if (!res.ok) return res;
          const copy = res.clone();
          caches.open(`data-${VERSION}`).then(async (c) => {
            // 同路徑的舊版本（不同 ?v=）刪掉，避免快取越積越多
            for (const req of await c.keys()) if (new URL(req.url).pathname === url.pathname && req.url !== e.request.url) await c.delete(req);
            await c.put(e.request, copy);
          });
          return res;
        })
        .catch(async () => (await caches.match(e.request)) ?? (await caches.match(e.request, { ignoreSearch: true }))),
    );
    return;
  }
  // 介面：網路優先（更新立即生效），離線時用快取
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(`shell-${VERSION}`).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request)),
  );
});
