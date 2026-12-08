// Avisos (events.json) también en inglés y catalán, con las mismas traducciones de la app (app/i18n.js):
// así la tarea de Android (AlertsWorker.java) manda la notificación en el idioma de la app aunque esté cerrada.
// Uso: node pipeline/translate_events.mjs <carpeta del paquete>   → añade "t": {"en": [título, texto], "ca": [...]}
import { readFileSync, writeFileSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = process.argv[2] || join(root, "app", "pack");
const ctx = { window: {}, localStorage: { getItem: () => "es" }, navigator: { language: "es" }, console };
vm.createContext(ctx);
vm.runInContext(readFileSync(join(root, "app", "i18n.js"), "utf8") + "\n;globalThis.__tr = tr;", ctx);
const tr = ctx.__tr;

// Como trLoose() de la app, pero para un idioma dado: frase entera, sin el emoji del principio, frase a frase y trozos sueltos
function trLoose(s, lang) {
  if (!s) return s;
  let out = tr(s, lang, false);
  if (out !== s) return out;
  const m = /^([^\p{L}\d"¿¡(]+)(.+)$/u.exec(s);
  if (m && (out = tr(m[2], lang, false)) !== m[2]) return m[1] + out;
  if (/[.:!?] \S/.test(s)) {
    const parts = s.split(/(?<=[.:!?]) (?=\S)/);
    const done = parts.map((p) => tr(p, lang, false));
    if (done.some((p, i) => p !== parts[i])) return done.join(" ");
  }
  return tr(s, lang);
}

const file = join(dir, "events.json");
const events = JSON.parse(readFileSync(file, "utf8"));
for (const e of events) e.t = Object.fromEntries(["en", "ca"].map((l) => [l, [trLoose(e.title, l), trLoose(e.body || "", l)]]));
writeFileSync(file, JSON.stringify(events));
// el tamaño cambia: version.json lo usa para la barra de carga
try {
  const vf = join(dir, "version.json"), v = JSON.parse(readFileSync(vf, "utf8"));
  if (v.sizes?.["events.json"] != null) { v.sizes["events.json"] = statSync(file).size; writeFileSync(vf, JSON.stringify(v)); }
} catch { /* sin version.json */ }
if (process.argv.includes("--check")) for (const e of events) console.log(e.t.en.join(" | "), "\n  ", e.t.ca.join(" | "));
console.log(`Avisos traducidos: ${events.length}`);
