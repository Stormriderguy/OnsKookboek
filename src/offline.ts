// Registers the service worker (service-worker.js, built into /sw.js by vite.config.ts). It keeps the app itself,
// the fonts and the photos on the device, so the app opens at once and also works without a connection.

/** Sent on `window` when a newer version of the app is ready; the cookbook then offers "Vernieuwen". */
export const NEW_VERSION_EVENT = "kookboek-nieuwe-versie";

export function registerServiceWorker() {
  // Not while developing: there the files change all the time and must never come from a cache.
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;

  const register = () => {
    navigator.serviceWorker
      .register("/sw.js")
      .then((reg) => {
        // An installed app can stay open for days: look for a new version whenever it comes back to the front.
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") reg.update().catch(() => {});
        });
      })
      .catch(() => {
        // No service worker (private mode, old browser): the app works as before, just without the head start.
      });
  };
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });

  // The first service worker taking over is not news; a later one means a new version was fetched.
  let controlled = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (controlled) window.dispatchEvent(new Event(NEW_VERSION_EVENT));
    controlled = true;
  });
}
