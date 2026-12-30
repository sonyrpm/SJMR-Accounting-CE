const CACHE = "sjmr-books-v7";

const PRECACHE = [
  "/",
  "/login",
  "/favicon.ico",
  "/sjmr-icon.png",
  "/logo.png",
  "/stamp.png",
  "/signature.png",
  "/fonts/NotoSans-Regular.ttf",
  "/fonts/NotoSans-Bold.ttf",
  "/fonts/NotoNaskhArabic-Regular.ttf",
  "/fonts/NotoNaskhArabic-Bold.ttf",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(PRECACHE).catch(() => undefined)),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))),
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  // Fix 283: the live answers of the main PC (status, heartbeat, actions) are never cached or replayed stale; only the program files are
  if (url.pathname.startsWith("/__desktop/") || url.pathname === "/sjmr-desktop.json") return;
  if (url.searchParams.get("install") === "1") return;

  const isViteDev =
    url.pathname.startsWith("/@") ||
    url.pathname.startsWith("/node_modules/") ||
    url.pathname.startsWith("/src/") ||
    url.pathname.includes("@vite") ||
    url.pathname.includes("vite/client") ||
    url.searchParams.has("t");

  if (isViteDev) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      try {
        const fresh = await fetch(req);
        if (fresh.ok) cache.put(req, fresh.clone());
        return fresh;
      } catch {
        const cached = await cache.match(req);
        if (cached) return cached;
        if (req.mode === "navigate") {
          return (await cache.match("/login")) || (await cache.match("/")) || Response.error();
        }
        throw new Error("offline");
      }
    })(),
  );
});
