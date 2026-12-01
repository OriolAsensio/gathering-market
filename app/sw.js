// Para que la web abra sin internet: guarda la propia app (HTML, JS, CSS, iconos, letras, dorsos).
// Primero intenta la red (así siempre sale la versión nueva) y, si no hay, usa lo guardado.
// Los datos (.json) no pasan por aquí: ya los guarda la app en el móvil (IndexedDB).
const CACHE = "gio-app";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin || url.pathname.endsWith(".json")) return;
  e.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    } catch (err) {
      const hit = await caches.match(req, { ignoreSearch: req.mode === "navigate" }) || (req.mode === "navigate" && await caches.match("./"));
      if (hit) return hit;
      throw err;
    }
  })());
});
