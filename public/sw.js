// LibreTV Service Worker
// 策略：API/代理/视频流 network-only；导航 network-first（仅缓存首页作应用壳）；
// /_next/static/ cache-first；manifest/图标 stale-while-revalidate。
// 改动本文件时必须递增 SW_VERSION，否则旧缓存不会清理。
const SW_VERSION = "libretv-sw-v10";
const STATIC_CACHE = `${SW_VERSION}-static`;
const PAGE_CACHE = `${SW_VERSION}-pages`;
const ASSET_CACHE = `${SW_VERSION}-assets`;
const CURRENT_CACHES = new Set([STATIC_CACHE, PAGE_CACHE, ASSET_CACHE]);

const OFFLINE_PAGE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>LibreTV - 离线模式</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0b101a; color: #f8fafc; font-family: system-ui, -apple-system, sans-serif; padding: 24px; }
    .box { max-width: 420px; text-align: center; background: #131c2e; border: 1px solid rgba(255,255,255,0.12); border-radius: 16px; padding: 24px; }
    button { margin-top: 16px; padding: 10px 18px; border: 0; border-radius: 10px; background: #3b82f6; color: #fff; font-size: 14px; cursor: pointer; }
  </style>
</head>
<body>
  <div class="box">
    <h2>当前处于离线状态</h2>
    <p>无法连接网络。请检查网络后重试。</p>
    <button onclick="location.reload()">重试</button>
  </div>
</body>
</html>`;

const NEVER_CACHE_EXT = /\.(m3u8|ts|m4s|mp4|key|aac|mp3|flac)$/i;

function isNeverCache(url, request) {
  const path = url.pathname;
  if (path.startsWith("/api/") || path === "/proxy" || path.startsWith("/proxy/")) return true;
  if (NEVER_CACHE_EXT.test(path)) return true;
  if (request.headers.has("range")) return true;
  return false;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const pageCache = await caches.open(PAGE_CACHE);
      await pageCache.put(
        "/__offline.html",
        new Response(OFFLINE_PAGE_HTML, {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        })
      );
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const cacheKeys = await caches.keys();
      // 只清理自己旧版本的缓存，绝不能动 libretv-video-v1 / libretv-dl-v1
      await Promise.all(
        cacheKeys
          .filter((key) => key.startsWith("libretv-sw-") && !CURRENT_CACHES.has(key))
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (isNeverCache(url, request)) {
    event.respondWith(fetch(request));
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const networkRes = await fetch(request);
          // 只缓存首页作应用壳，避免缓存登录后页面与旧版本 HTML
          if (url.pathname === "/" && networkRes.ok && !networkRes.redirected) {
            const pageCache = await caches.open(PAGE_CACHE);
            try { await pageCache.put("/", networkRes.clone()); } catch {}
          }
          return networkRes;
        } catch {
          const pageCache = await caches.open(PAGE_CACHE);
          const shell = await pageCache.match("/");
          if (shell) return shell;
          const offline = await pageCache.match("/__offline.html");
          return offline || new Response(OFFLINE_PAGE_HTML, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } });
        }
      })()
    );
    return;
  }

  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      (async () => {
        const staticCache = await caches.open(STATIC_CACHE);
        const cached = await staticCache.match(request);
        if (cached) return cached;
        const fresh = await fetch(request);
        if (fresh.ok) {
          try { await staticCache.put(request, fresh.clone()); } catch {}
        }
        return fresh;
      })()
    );
    return;
  }

  if (
    url.pathname === "/manifest.webmanifest" ||
    url.pathname === "/favicon.ico" ||
    url.pathname.startsWith("/icons/")
  ) {
    event.respondWith(
      (async () => {
        const assetCache = await caches.open(ASSET_CACHE);
        const cached = await assetCache.match(request);
        const fetchPromise = fetch(request)
          .then(async (res) => {
            if (res.ok) { try { await assetCache.put(request, res.clone()); } catch {} }
            return res;
          })
          .catch(() => null);
        return cached || (await fetchPromise) || new Response("", { status: 504 });
      })()
    );
  }
});
