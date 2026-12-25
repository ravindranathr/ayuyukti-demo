/* Offline-first Service Worker for AyuYukti Demo PWA */
const CACHE_NAME = "ayuyukti-demo-pwa-v6";
const PRECACHE_URLS = [
  "./",
  "./index.html",
  "./styles.css",
  "./demo-data.js",
  "./medgemma-engine.js",
  "./app.js",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./assets/demo-chest-xray.png",
  "./assets/demo-chest-xray-clear.png",
  "./assets/demo-chest-ct.png",
  "./assets/demo-brain-mri.png",
  "./assets/demo-liver-us.png",
  "./assets/demo-thyroid-us.png",
  "./assets/demo-ecg-sinus.png",
  "./assets/demo-ecg-normal.png",
  "./assets/demo-ecg-ischemia.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request)
        .then((response) => {
          if (!response || response.status !== 200 || response.type !== "basic") {
            return response;
          }
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          return response;
        })
        .catch(() => caches.match("./index.html"));
    })
  );
});
