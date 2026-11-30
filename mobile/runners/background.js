// Tarea en segundo plano de la app de Android (@capacitor/background-runner).
// Cada ~30 min (cuando Android lo permite) mira si hay paquete nuevo y, si lo hay, avisa SIN abrir la app:
//  - de tus cartas que suben o bajan (>= 10 % y >= 0,50 €, la misma regla que los avisos de la app), y
//  - de los avisos generales nuevos (baneos, próximos anuncios de baneos, colecciones…).
// La app le pasa la lista de tus cartas con el evento "syncCollection" (aquí no hay acceso a IndexedDB).
// build-web.mjs cambia __PACK_URL__ por la dirección del paquete diario.
const PACK = "__PACK_URL__";
const ICON = "ic_stat_gm";

const kv = (k) => { try { return CapacitorKV.get(k)?.value || ""; } catch { return ""; } };
const euro = (c) => (c / 100).toFixed(2).replace(".", ",") + " €";
let nextId = Date.now() % 1e6;
// Estado de la última revisión, para verlo en la app (Avisos): si no cambia, Android no está dejando correr la tarea
const status = (s) => { try { CapacitorKV.set("status", JSON.stringify({ at: Date.now(), ...s })); } catch { /* nada */ } };
let sent = 0;
const notify = (title, body) => { sent++; return CapacitorNotifications.schedule([{ id: nextId++, title, body, scheduleAt: new Date(Date.now() + 1000), smallIcon: ICON }]); };

addEventListener("syncCollection", (resolve, reject, args) => {
  try {
    CapacitorKV.set("ids", JSON.stringify(args?.ids || []));   // ["<id>" normal, "<id>f" foil]
    CapacitorKV.set("names", JSON.stringify(args?.names || {}));
    CapacitorKV.set("wishes", JSON.stringify(args?.wishes || []));  // [{name, target, pis}] (pis: posiciones en prices.json)
    CapacitorKV.set("own", JSON.stringify(args?.own || []));        // [[clave, posición en prices.json, foil]]
    CapacitorKV.set("alert", JSON.stringify(args?.alert || { pct: 10, min: 50 }));
    CapacitorKV.set("cardsVersion", args?.cardsVersion || "");
    if (args?.day && !kv("lastDay")) CapacitorKV.set("lastDay", args.day);  // no avisar de lo que ya se ve al abrir
    // la app ya ha avisado (o enseñado) hasta este aviso: no repetirlo desde aquí
    if (args?.lastEvent != null) CapacitorKV.set("lastEvent", String(Math.max(+kv("lastEvent") || 0, +args.lastEvent || 0)));
    resolve();
  } catch (e) { reject(e); }
});

// Botón «Probar aviso» de la app: comprueba que la tarea y los permisos de notificación funcionan.
addEventListener("status", (resolve) => { try { resolve({ ...JSON.parse(kv("status") || "{}"), lastEvent: +kv("lastEvent") || 0 }); } catch { resolve({}); } });

addEventListener("testNotify", (resolve) => { notify("Avisos activados", "Así te llegará cuando una carta tuya suba o baje."); resolve(); });

addEventListener("checkPrices", async (resolve, reject) => {
  try {
    if (!PACK) return resolve();
    sent = 0;
    const version = await (await fetch(PACK + "version.json?t=" + Date.now())).json();
    // 1) Avisos generales nuevos (pueden llegar en la segunda vuelta del día, con el mismo "day")
    if (version.live_version && version.live_version !== kv("lastLive")) {
      const events = await (await fetch(PACK + "events.json?v=" + version.live_version)).json();
      const last = +kv("lastEvent") || 0;
      const fresh = events.filter((e) => e.id > last && e.kind !== "price").slice(0, 5);
      if (last) for (const e of fresh.reverse()) notify(String(e.title).replace(/^\p{Extended_Pictographic}️?\s*/u, ""), e.body || "");
      if (events.length) CapacitorKV.set("lastEvent", String(Math.max(last, ...events.map((e) => e.id))));
      CapacitorKV.set("lastLive", version.live_version);
    }
    // Cambio de fuente de precios (media de Cardmarket): se empieza de cero sin avisar, para no dar avisos falsos
    if (version.price_since && version.price_since !== kv("priceSince")) {
      CapacitorKV.set("priceSince", version.price_since);
      CapacitorKV.set("base", "{}");
    }
    // 2) Tus cartas, una vez por día de precios
    if (version.day && version.day !== kv("lastDay")) {
      const ids = JSON.parse(kv("ids") || "[]"), names = JSON.parse(kv("names") || "{}"), own = JSON.parse(kv("own") || "[]");
      const sameCards = version.cards_version === kv("cardsVersion");  // si cambian las cartas, las posiciones ya no valen
      let pr = null;
      const prices = async () => (pr ||= await (await fetch(PACK + "prices.json?d=" + version.day)).json());
      if (own.length && sameCards) {
        // Cada carta guarda un precio de referencia: avisa cuando se aleja tanto como pediste (aunque sea poco a poco,
        // día a día) y entonces la referencia pasa a ser el precio nuevo.
        const p = await prices(), base = JSON.parse(kv("base") || "{}"), { pct, min } = JSON.parse(kv("alert") || '{"pct":10,"min":50}');
        const hits = [];
        for (const [k, i, f] of own) {
          const now = (f ? p.eur_foil : p.eur)[i];
          if (now == null) continue;
          const old = base[k];
          if (old == null) { base[k] = now; continue; }
          if (old >= 10 && Math.abs(now - old) >= min && (Math.abs(now - old) * 100) / old >= pct && !(now > old * 10 && old < 100)) {
            hits.push({ name: names[k] || "Una carta tuya", old, now, pct: Math.round(((now - old) * 100) / old) });
            base[k] = now;
          }
        }
        CapacitorKV.set("base", JSON.stringify(base));
        hits.sort((a, b) => Math.abs(b.now - b.old) - Math.abs(a.now - a.old));
        const line = (h) => `${h.name} ${h.pct > 0 ? "+" : ""}${h.pct}% (${euro(h.old)} → ${euro(h.now)})`;
        if (hits.length && hits.length <= 3) for (const h of hits) notify(`${h.pct > 0 ? "Sube" : "Baja"} ${h.name}`, line(h));
        else if (hits.length) {
          const up = hits.filter((h) => h.pct > 0).length, down = hits.length - up;
          notify(`${up ? `${up} suben` : ""}${up && down ? " · " : ""}${down ? `${down} bajan` : ""} en tu colección`, hits.slice(0, 5).map(line).join("\n"));
        }
      } else if (ids.length) {  // sin posiciones válidas: los cambios de un día para otro
        const ch = (await (await fetch(PACK + "changes.json?d=" + version.day)).json()).c || {};
        const hits = ids.filter((k) => ch[k]).map((k) => {
          const [old, now] = ch[k];
          return { name: names[k] || "Una carta tuya", old, now, pct: Math.round(((now - old) * 100) / old) };
        }).sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct));
        const line = (h) => `${h.name} ${h.pct > 0 ? "+" : ""}${h.pct}% (${euro(h.old)} → ${euro(h.now)})`;
        if (hits.length && hits.length <= 3) {
          for (const h of hits) notify(`${h.pct > 0 ? "Sube" : "Baja"} ${h.name}`, line(h));
        } else if (hits.length) {
          const up = hits.filter((h) => h.pct > 0).length, down = hits.length - up;
          notify(`${up ? `${up} suben` : ""}${up && down ? " · " : ""}${down ? `${down} bajan` : ""} en tu colección`,
            hits.slice(0, 5).map(line).join("\n"));
        }
      }
      // Lista de deseos: la edición más barata ya está por debajo de tu precio objetivo
      const wishes = JSON.parse(kv("wishes") || "[]"), hit = JSON.parse(kv("wishHit") || "{}");
      if (wishes.length && sameCards) {
        const pr = await prices();
        for (const w of wishes) {
          const now = Math.min(...w.pis.map((i) => pr.eur[i]).filter((v) => v != null));
          if (!Number.isFinite(now)) continue;
          if (now <= w.target && !hit[w.name]) { notify(`${w.name} a ${euro(now)}`, `Ha bajado de tu precio objetivo (${euro(w.target)}).`); hit[w.name] = version.day; }
          else if (now > w.target) delete hit[w.name];
        }
        CapacitorKV.set("wishHit", JSON.stringify(hit));
      }
      CapacitorKV.set("lastDay", version.day);
      status({ day: version.day, cards: JSON.parse(kv("own") || "[]").length || JSON.parse(kv("ids") || "[]").length, sent });
    } else status({ day: version.day, cards: JSON.parse(kv("own") || "[]").length, sent, same: true });
    resolve();
  } catch (e) {
    status({ err: String(e?.message || e).slice(0, 200) });
    reject(e);
  }
});
