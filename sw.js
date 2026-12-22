/* 온기 플레이어 서비스 워커 — 앱 껍데기만 캐시(오프라인 대비). mp3(중계 Worker)와 외부 라디오는 건드리지 않는다. */
const CACHE = 'onggi-shell-v24';
const ASSETS = [
  './',
  './index.html',
  './styles.css?v=22',
  './app.js?v=22',
  './privacy.html',
  './terms.html',
  './legal.css?v=1',
  './manifest.json',
  './data/tracks.json',
  './data/characters.json',
  './img/characters/eiden-default.jpg',
  './img/characters/haru-default.jpg',
  './img/characters/gangsan-default.jpg',
  './img/characters/hanseoa-default.jpg',
  './img/characters/eiden-lyrics-bg.jpg',
  './img/characters/haru-lyrics-bg.jpg',
  './img/characters/gangsan-lyrics-bg.jpg',
  './img/characters/hanseoa-lyrics-bg.jpg',
  './vendor/hls.min.js',
  './vendor/qrcode-generator.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/favicon-32.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;   // 중계 Worker(음원·KBS)·외부 라디오 API·스트림은 그대로 통과
  if (url.pathname.includes('/audio/')) return; // 옛 mp3 경로는 캐시하지 않고 그대로 통과
  if (url.pathname.includes('/audio-token')) return;

  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req).then((r) => r || caches.match('./index.html')))
  );
});
