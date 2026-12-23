// MY SUPPORT Service Worker（修正版）
//
// 変更点（旧版 my-support-v3 との違い）
// - ページ表示（navigate）は network-first：WiFiがあるときは新しい版を取得し、
//   通信できないとき・遅いとき（2.5秒でタイムアウト）はキャッシュ版を表示する。
//   これにより、index.html だけを更新しても WiFi で開き直せば新版になる。
// - アイコン等の静的ファイルは stale-while-revalidate：
//   キャッシュをすぐ返しつつ、裏で最新版に更新する。
// - エラー応答（404等）はキャッシュしない。
// - オフライン時の index.html フォールバックはページ表示のときだけ行う。
//
// 運用ルール
// - サイトを更新したら CACHE_NAME のバージョンを上げること（v4 → v5 …）。
//   network-first 化により index.html の更新は自動で反映されるが、
//   古いキャッシュの掃除と確実な切り替えのためにバージョン上げは維持する。

const CACHE_NAME = 'my-support-v4';
const PRECACHE_URLS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
];
const NAVIGATION_TIMEOUT_MS = 2500;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

// ページ側から即時更新を指示できるようにしておく（任意）
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

function isCacheable(response) {
  return response && response.ok && response.type === 'basic';
}

async function cacheIndex(response) {
  const cache = await caches.open(CACHE_NAME);
  // './' と './index.html' のどちらのURLで開いても同じ内容を返せるようにする
  await cache.put('./index.html', response.clone());
  await cache.put('./', response.clone());
}

// 通信が遅いWiFi（つながっているがインターネットに出られない等）で
// 朝の表示が固まらないよう、タイムアウト付きで取得する
function fetchWithTimeout(request, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(request, { signal: controller.signal }).finally(() =>
    clearTimeout(timer)
  );
}

async function handleNavigation(request) {
  try {
    const response = await fetchWithTimeout(request, NAVIGATION_TIMEOUT_MS);
    if (isCacheable(response)) {
      await cacheIndex(response.clone());
      return response;
    }
    throw new Error('Bad response: ' + response.status);
  } catch (error) {
    const cached =
      (await caches.match('./index.html')) || (await caches.match('./'));
    if (cached) return cached;
    throw error;
  }
}

async function handleStatic(request, event) {
  const cached = await caches.match(request);
  const network = fetch(request)
    .then(async (response) => {
      if (isCacheable(response)) {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(request, response.clone());
      }
      return response;
    })
    .catch(() => null);

  if (cached) {
    // 裏で更新を続ける（次回起動時に新しくなる）
    event.waitUntil(network);
    return cached;
  }
  const response = await network;
  if (response) return response;
  throw new Error('Offline and not cached: ' + request.url);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request));
  } else {
    event.respondWith(handleStatic(request, event));
  }
});
