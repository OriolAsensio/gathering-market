// Para que la web abra sin internet y rápido: guarda la propia app (HTML, JS, CSS, iconos, letras, dorsos).
// - Archivos con versión (?v=…, cambia en cada publicación): del móvil directamente, sin esperar a la red.
// - Iconos, letras, maná y dorsos: del móvil al momento y se renuevan por detrás.
// - La página: primero la red (así siempre sale la versión nueva) y, si no hay, la guardada.
// Los datos (.json) no pasan por aquí: ya los guarda la app en el móvil (IndexedDB).
const CACHE = "gio-app";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

const save = (req, res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); } return res; };

self.addEventListener("fetch", (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin || url.pathname.endsWith(".json")) return;
  if (url.searchParams.has("v")) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => save(req, res))));
    return;
  }
  if (/\/(fonts|icons|mana|print-assets)\//.test(url.pathname)) {
    e.respondWith(caches.match(req).then((hit) => {
      const net = fetch(req).then((res) => save(req, res));
      if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
      return net;
    }));
    return;
  }
  e.respondWith(fetch(req).then((res) => save(req, res)).catch(async (err) => {
    const hit = await caches.match(req, { ignoreSearch: req.mode === "navigate" }) || (req.mode === "navigate" && await caches.match("./"));
    if (hit) return hit;
    throw err;
  }));
});
