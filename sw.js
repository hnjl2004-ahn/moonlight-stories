/* 달빛 이야기극장 단독 PWA Service Worker (v1.1.0 통합 도서관).
 * - 셸(index.html·manifest·아이콘)과 책 목록(books/index.json)만 미리 캐시한다. (가볍고 빠른 설치)
 * - books/<id>.json · audio/*.mp3 · images/*.webp 는 '요청 시 저장'하는 온디맨드 캐시.
 *   -> 책 데이터는 열 때(또는 미리 받기)만 받아오고, 앞으로 책이 늘어도 초기 설치 용량은 거의 그대로다.
 * - 버전을 올리면 이전 캐시는 자동 삭제된다. */
const SW_VERSION = 'pwa-moonlight-v1.1.0-20261225';
const CACHE_PREFIX = 'pwa-moonlight-';
const PRECACHE_URLS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./books/index.json",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-512-maskable.png",
  "./icons/apple-touch-icon-180.png"
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SW_VERSION)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== SW_VERSION).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

async function serveRange(full, rangeHeader) {
  if (!rangeHeader) return full;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader).trim());
  if (!m) return full;
  const buf = await full.arrayBuffer();
  const total = buf.byteLength;
  let start, end;
  if (m[1]) {
    start = parseInt(m[1], 10);
    end = m[2] ? parseInt(m[2], 10) : total - 1;
  } else if (m[2]) {
    start = Math.max(0, total - parseInt(m[2], 10));
    end = total - 1;
  } else {
    return full;
  }
  start = Math.max(0, Math.min(start, total - 1));
  end = Math.max(start, Math.min(end, total - 1));
  const chunk = buf.slice(start, end + 1);
  const headers = {
    'Content-Type': full.headers.get('content-type') || 'application/octet-stream',
    'Content-Range': 'bytes ' + start + '-' + end + '/' + total,
    'Content-Length': String(chunk.byteLength),
    'Accept-Ranges': 'bytes',
  };
  return new Response(chunk, { status: 206, statusText: 'Partial Content', headers });
}

// 책 대본 · 오디오 · 이미지: 캐시 우선 → 없으면 전체를 받아 저장(요청 시 저장) → Range 요청엔 206으로 잘라 응답
async function onDemand(req, url) {
  const cache = await caches.open(SW_VERSION);
  const hit = await cache.match(url.href);
  if (hit) return serveRange(hit, req.headers.get('range'));
  try {
    const fresh = await fetch(url.href, { cache: 'no-store' });
    if (fresh && fresh.status === 200) {
      const isRangeable = /\.mp3$/i.test(url.pathname);
      // 저장용 응답은 Range 없는 전체 200 본문 복사본
      const stored = fresh.clone();
      cache.put(url.href, stored).catch(() => {});
      if (isRangeable) {
        return serveRange(fresh, req.headers.get('range'));
      }
      return fresh;
    }
    return fresh;
  } catch (err) {
    return new Response('Offline', { status: 503, statusText: 'Offline' });
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 페이지 이동(HTML)은 네트워크 우선 → 실패 시 캐시 폴백
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        if (fresh && fresh.ok) {
          const cache = await caches.open(SW_VERSION);
          cache.put(req, fresh.clone()).catch(() => {});
        }
        return fresh;
      } catch (err) {
        const cache = await caches.open(SW_VERSION);
        const hit = (await cache.match(req, { ignoreSearch: true }))
          || (await cache.match(new URL('./index.html', self.registration.scope).href));
        if (hit) return hit;
        throw err;
      }
    })());
    return;
  }

  // 책 대본(books/<id>.json) · 오디오 · 이미지: 요청 시 저장하는 온디맨드 캐시
  if (/\/books\/.+\.json$/i.test(url.pathname) || /\/(audio|images)\//.test(url.pathname)) {
    event.respondWith(onDemand(req, url));
    return;
  }

  // 그 외 정적 자원(아이콘·매니페스트·셸)은 캐시 우선 → 없으면 네트워크
  event.respondWith((async () => {
    const cache = await caches.open(SW_VERSION);
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    try {
      const fresh = await fetch(req);
      if (fresh && fresh.ok) cache.put(req, fresh.clone()).catch(() => {});
      return fresh;
    } catch (err) {
      return new Response('Offline', { status: 503, statusText: 'Offline' });
    }
  })());
});
