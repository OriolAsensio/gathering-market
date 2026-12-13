// Para que la web abra sin internet y rápido: guarda la propia app (HTML, JS, CSS, iconos, letras, dorsos).
// - Archivos con versión (?v=…, cambia en cada publicación): del móvil directamente, sin esperar a la red.
// - Iconos, letras, maná y dorsos: del móvil al momento y se renuevan por detrás.
// - La página: primero la red (así siempre sale la versión nueva) y, si no hay, la guardada.
// Los datos (.json) no pasan por aquí: ya los guarda la app en el móvil (IndexedDB).
const CACHE = "gio-app";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

// Nunca se guarda una respuesta vacía: un día GitHub sirvió app.js con 0 bytes y, guardado para siempre, la app no abría
const good = async (res) => !!res && res.ok && (await res.clone().blob()).size > 0;
const save = (req, res) => { const copy = res.clone(); good(copy).then((ok) => ok && caches.open(CACHE).then((c) => c.put(req, copy))).catch(() => {}); return res; };
// Si llega vacía (de la red o de la caché del navegador), se pide otra vez sin caché
const fresh = async (req) => { const res = await fetch(req); return (await good(res)) ? res : fetch(req, { cache: "reload" }); };

self.addEventListener("fetch", (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin || url.pathname.endsWith(".json")) return;
  if (url.searchParams.has("v")) {
    e.respondWith((async () => {
      const hit = await caches.match(req);
      if (hit && (await good(hit))) return hit;
      return save(req, await fresh(req));
    })());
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
