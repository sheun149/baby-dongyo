/* 아기 동요 50 — service worker (v14)
   v13까지는 캐시를 먼저 돌려주는 stale-while-revalidate 방식이라,
   곡 목록(assets/songs.js)을 고쳐도 휴대폰에 옛 목록이 계속 남았다.
   v14부터는 정적 자산도 네트워크 우선(Network-First)으로 받고,
   오프라인일 때만 캐시로 대신한다. */
const CACHE = "dongyo-2026-12-09-v14";
const ASSETS = [
  "./",
  "./index.html",
  "./assets/style.css",
  "./assets/songs.js",
  "./assets/chords.js",
  "./assets/app.js",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-512-maskable.png",
  "./icons/icon-180.png"
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.all(ASSETS.map((a) =>
        fetch(new Request(a, { cache: "reload" }))
          .then((res) => { if (res && res.ok) return c.put(a, res); })
          .catch(() => null)
      )))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // 유튜브 등 외부 요청은 그대로

  const isDoc = req.mode === "navigate";
  e.respondWith(
    fetch(req, { cache: "no-store" })
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() =>
        caches.match(req, { ignoreSearch: true })
          .then((hit) => hit || (isDoc ? caches.match("./index.html") : undefined))
          .then((hit) => hit || Response.error())
      )
  );
});
