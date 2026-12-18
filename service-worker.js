// Service worker of Ons Kookboek. vite.config.ts fills in the three __…__ values and writes the result to /sw.js.
//
// What it does:
// - keeps the app itself (page, script, styles, icons) on the device, so it opens without waiting for the network;
// - keeps photos and fonts that were shown once, so they are there at once the next time, also without a connection.
// It never touches /api, the database or the login: those always go straight to the network.
//
// Emergency stop: replace the contents of this file by
//   self.addEventListener("install", () => self.skipWaiting());
//   self.addEventListener("activate", (e) => e.waitUntil(self.registration.unregister()));
// and deploy; every device then drops the service worker the next time it opens the app.

const VERSION = "__VERSION__";
/** Every file of this build; "/" is index.html. */
const PRECACHE = __PRECACHE__;
/** Where the uploaded photos live (the Supabase project), e.g. "https://abc.supabase.co". */
const PHOTO_ORIGIN = "__PHOTO_ORIGIN__";
const FONT_CSS_ORIGIN = "https://fonts.googleapis.com";
const FONT_FILE_ORIGIN = "https://fonts.gstatic.com";

const SHELL = `kookboek-app-${VERSION}`;
const PHOTOS = "kookboek-fotos-v1";
const FONTS = "kookboek-fonts-v1";
const MAX_PHOTOS = 600;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      // Files in /assets have a fingerprint in their name and may come from the browser's own cache;
      // everything else is fetched fresh, so a new version never installs an old page.
      await cache.addAll(PRECACHE.map((url) => new Request(url, { cache: url.startsWith("/assets/") ? "default" : "reload" })));
      // Take over as soon as everything is in. The app is one script that is already running in open windows,
      // so they are not disturbed; they get the new version at their next start (or via "Vernieuwen").
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith("kookboek-app-") && name !== SHELL) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);

  if (url.origin === self.location.origin) {
    if (url.pathname.startsWith("/api/")) return;
    if (url.pathname === "/_vercel/image") return event.respondWith(cacheFirst(event, PHOTOS, false));
    if (request.mode === "navigate") {
      if (url.pathname === "/" || url.pathname === "/index.html") event.respondWith(fromShell("/", request));
      return;
    }
    if (PRECACHE.includes(url.pathname)) event.respondWith(fromShell(url.pathname, request));
    return;
  }
  if (url.origin === PHOTO_ORIGIN && url.pathname.startsWith("/storage/v1/object/public/")) {
    return event.respondWith(cacheFirst(event, PHOTOS, true));
  }
  if (url.origin === FONT_CSS_ORIGIN) return event.respondWith(staleWhileRevalidate(event, FONTS));
  if (url.origin === FONT_FILE_ORIGIN) return event.respondWith(cacheFirst(event, FONTS, false));
});

/** A file of the app: from this build's cache, otherwise from the network. */
async function fromShell(path, request) {
  const cache = await caches.open(SHELL);
  return (await cache.match(path)) || fetch(request);
}

/**
 * Photos and font files never change under the same address: once fetched, always from the device.
 * `readable` asks the other site for a response we are allowed to inspect, so that only good ones are kept;
 * if it refuses, the request goes out as the page made it and nothing is stored.
 */
async function cacheFirst(event, cacheName, readable) {
  const request = event.request;
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request.url, { ignoreVary: true });
  if (hit) return hit;
  let response;
  if (readable) {
    try {
      response = await fetch(request.url, { mode: "cors", credentials: "omit" });
    } catch {
      return fetch(request);
    }
  } else {
    response = await fetch(request);
  }
  if (response.ok) {
    const copy = response.clone();
    event.waitUntil(cache.put(request.url, copy).then(() => trim(cache, cacheName === PHOTOS ? MAX_PHOTOS : 60)).catch(() => {}));
  }
  return response;
}

/** The font stylesheet: at once from the device, and fetched again in the background for next time. */
async function staleWhileRevalidate(event, cacheName) {
  const request = event.request;
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request.url, { ignoreVary: true });
  const refresh = fetch(request.url, { mode: "cors", credentials: "omit" })
    .then((response) => {
      if (response.ok) return cache.put(request.url, response.clone()).then(() => response);
      return response;
    })
    .catch(() => null);
  if (hit) {
    event.waitUntil(refresh);
    return hit;
  }
  return (await refresh) || fetch(request);
}

/** Keeps a cache from growing without end: the oldest entries go first. */
async function trim(cache, max) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}
