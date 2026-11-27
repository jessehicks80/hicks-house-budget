const CACHE_NAME = "hicks-budget-pwa-v3";
const APP_SHELL_ASSETS = [
  "./",
  "./index.html",
  "./firebase-config.js",
  "./manifest.webmanifest",
  "./css/themes.css",
  "./css/app.css",
  "./js/app.js",
  "./js/seed-data.js",
  "./js/scheduler.js",
  "./js/store.js",
  "./js/sync-adapter.js",
  "./js/csv-importer.js",
  "./js/charts.js",
  "./vendor/chart.umd.min.js",
  "./vendor/icons.js",
  "./assets/icon-192.svg",
  "./assets/icon-512.svg",
  "./sample-data/hicks-sample-statement.csv"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);

  // Never intercept live Firestore / Google OAuth streams
  if (
    url.hostname.includes("googleapis.com") ||
    url.hostname.includes("firebaseio.com") ||
    url.hostname.includes("firebaseapp.com") ||
    url.hostname.includes("accounts.google.com") ||
    url.pathname.includes("/__/auth/")
  ) {
    return;
  }

  // Network-first for firebase-config.js & HTML so config updates apply immediately, fallback to cache offline
  if (url.pathname.endsWith("firebase-config.js") || request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          return response;
        })
        .catch(() => caches.match(request).then((cached) => cached || caches.match("./index.html")))
    );
    return;
  }

  // Stale-while-revalidate for local static assets
  event.respondWith(
    caches.match(request).then((cached) => {
      const fetchPromise = fetch(request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const clone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return networkResponse;
        })
        .catch(() => cached);
      return cached || fetchPromise;
    })
  );
});
