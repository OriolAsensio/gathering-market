// Actualizar el APK sin pasar el APK: la app de Android baja de la web los archivos de la app (app/) cuando cambian.
//  - appVersion(): huella de app/ (sin el paquete de datos ni config.js). build-web.mjs la mete en el APK y el workflow
//    la publica en app-files.json: si no coinciden, la app ofrece actualizarse.
//  - node pipeline/app_files.mjs <carpeta de la web>  → escribe <carpeta>/app-files.json {version, size, files}
// Solo cambia la parte web: lo nativo (Java, plugins nuevos) sigue necesitando un APK nuevo.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const APP = join(dirname(fileURLToPath(import.meta.url)), "..", "app");
const SKIP = new Set(["pack", "config.js", "_headers", "sw.js"]);
const TEXT = /\.(js|css|html|json|svg|webmanifest|txt)$/;

export function appFiles(dir = APP) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name), rel = relative(dir, p).split("\\").join("/");
      if (SKIP.has(rel)) continue;
      if (statSync(p).isDirectory()) walk(p);
      else out.push(rel);
    }
  };
  walk(dir);
  return out;
}

export function appVersion(dir = APP) {
  const h = createHash("sha1");
  for (const f of appFiles(dir)) {
    let b = readFileSync(join(dir, f));
    if (TEXT.test(f)) b = Buffer.from(b.toString("utf8").replace(/\r\n/g, "\n"));  // igual en Windows (CRLF) que en GitHub
    h.update(f).update("\0").update(b);
  }
  return h.digest("hex").slice(0, 12);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const site = process.argv[2];
  if (!site) throw new Error("Uso: node pipeline/app_files.mjs <carpeta de la web>");
  const files = appFiles();
  const size = files.reduce((n, f) => n + statSync(join(site, f)).size, 0);
  // sizes: lo que pesa cada archivo publicado; la app comprueba que lo descargado pesa eso antes de pasarse a la versión nueva
  const sizes = Object.fromEntries(files.map((f) => [f, statSync(join(site, f)).size]));
  writeFileSync(join(site, "app-files.json"), JSON.stringify({ version: appVersion(), size, files, sizes }));
  console.log(`app-files.json: versión ${appVersion()}, ${files.length} archivos, ${(size / 1e6).toFixed(1)} MB`);
}
