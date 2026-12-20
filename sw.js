const CACHE_NAME = "hicks-budget-pwa-v44";
const APP_SHELL_ASSETS = [
  "./",
  "./index.html",
  "./firebase-config.js",
  "./manifest.webmanifest",
  "./css/themes.css",
  "./css/app.css",
  "./js/app.js",
  "./js/rewards.js",
  "./js/seed-data.js",
  "./js/scheduler.js",
  "./js/store.js",
  "./js/sync-adapter.js",
  "./js/csv-importer.js",
  "./js/simplefin-sync.js",
  "./js/charts.js",
  "./vendor/chart.umd.min.js",
  "./vendor/icons.js",
  "./assets/icon-192.svg",
  "./assets/icon-512.svg",
  "./sample-data/hicks-sample-statement.csv"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.all(
          APP_SHELL_ASSETS.map((url) =>
            fetch(new Request(url, { cache: "reload" })).then((res) => {
              if (res && res.ok) return cache.put(url, res);
            })
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.protocol !== "http:" && url.protocol !== "https:") return;

  // Never intercept live Firestore / Google OAuth / reCAPTCHA / SimpleFIN Worker API streams
  if (
    url.hostname.includes("googleapis.com") ||
    url.hostname.includes("firebaseio.com") ||
    url.hostname.includes("firebaseapp.com") ||
    url.hostname.includes("accounts.google.com") ||
    url.hostname.includes("recaptcha.net") ||
    url.hostname.endsWith(".workers.dev") ||
    (url.hostname.includes("google.com") && url.pathname.includes("recaptcha")) ||
    url.pathname.includes("/__/auth/")
  ) {
    return;
  }

  // Cache-First for immutable Firebase SDK ESM files from gstatic.com so cold offline boot works!
  if (url.hostname === "www.gstatic.com" && url.pathname.includes("/firebasejs/")) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request)
          .then((res) => {
            if (res && res.ok) {
              const clone = res.clone();
              event.waitUntil(caches.open(CACHE_NAME).then((c) => c.put(request, clone)));
            }
            return res;
          })
          .catch(() => new Response("// Offline", { status: 503, headers: { "Content-Type": "text/javascript" } }));
      })
    );
    return;
  }

  // Network-First for navigation, JS, and CSS so deploys apply immediately on first refresh
  if (
    request.mode === "navigate" ||
    url.pathname.endsWith(".js") ||
    url.pathname.endsWith(".css")
  ) {
    const cacheKey = request.mode === "navigate" ? "./index.html" : request;
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === "basic") {
            const clone = response.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, clone)));
          }
          return response;
        })
        .catch(() =>
          caches.match(cacheKey).then(
            (cached) =>
              cached ||
              (request.mode === "navigate"
                ? caches.match("./index.html").then(
                    (shell) => shell || new Response("Offline", { status: 503, headers: { "Content-Type": "text/plain" } })
                  )
                : new Response("Offline asset unavailable", { status: 503 }))
          )
        )
    );
    return;
  }

  // Stale-While-Revalidate for remaining local static assets (images/icons/sample CSV)
  event.respondWith(
    caches.match(request).then((cached) => {
      const fetchPromise = fetch(request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.ok && networkResponse.type === "basic") {
            const clone = networkResponse.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(request, clone)));
          }
          return networkResponse;
        })
        .catch(() => cached || new Response("Offline asset unavailable", { status: 503 }));
      return cached || fetchPromise;
    })
  );
});
