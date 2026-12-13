// Prepara mobile/www (lo que va dentro del APK) a partir de la app de ../app:
//  - copia la interfaz y el motor
//  - mete una copia del paquete de datos (para que funcione sin internet la primera vez)
//  - mete el lector de texto del escáner (Tesseract) para no depender de internet
//  - escribe config.js con la dirección del paquete diario en internet (GM_PACK_URL)
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { appVersion } from "../../pipeline/app_files.mjs";
const here = dirname(fileURLToPath(import.meta.url));
const mobile = join(here, "..");
const app = join(mobile, "..", "app");
const www = join(mobile, "www");
const nm = join(mobile, "node_modules");

rmSync(www, { recursive: true, force: true });
mkdirSync(www, { recursive: true });
// el historial (gráficas) se baja de internet solo cuando hace falta: no va en el APK
cpSync(app, www, { recursive: true, filter: (src) => !src.endsWith("config.js") && !/[\\/]pack[\\/]history/.test(src) });
if (!existsSync(join(www, "pack", "cards.json"))) {
  throw new Error("Falta app/pack: ejecuta antes  python pipeline/export_pack.py app/pack");
}

const tess = join(www, "vendor", "tesseract");
mkdirSync(join(tess, "core"), { recursive: true });
mkdirSync(join(tess, "lang"), { recursive: true });
for (const f of ["tesseract.min.js", "worker.min.js"]) cpSync(join(nm, "tesseract.js", "dist", f), join(tess, f));
for (const f of ["tesseract-core-lstm.wasm.js", "tesseract-core-simd-lstm.wasm.js", "tesseract-core-lstm.wasm", "tesseract-core-simd-lstm.wasm"]) {
  cpSync(join(nm, "tesseract.js-core", f), join(tess, "core", f));
}
// Descomprimido: Android quita la extensión .gz de los archivos del APK y Tesseract no lo encontraría.
for (const lang of ["eng", "spa", "fra", "jpn", "deu", "ita", "por", "rus", "kor", "chi_sim", "chi_tra"]) {
  writeFileSync(join(tess, "lang", `${lang}.traineddata`),
    gunzipSync(readFileSync(join(nm, "@tesseract.js-data", lang, "4.0.0_best_int", `${lang}.traineddata.gz`))));
}

const packUrl = process.env.GM_PACK_URL || "";
writeFileSync(join(www, "config.js"), `// Generado por mobile/scripts/build-web.mjs
window.GM_CONFIG = {
  packUrl: ${JSON.stringify(packUrl)},      // paquete diario en internet ("" = solo la copia del APK)
  bundledPackUrl: "pack/",                  // copia que va dentro del APK
  tesseractBase: "vendor/tesseract/",       // lector del escáner, sin internet
  appVersion: ${JSON.stringify(appVersion())},  // huella de app/: si la web publica otra, la app ofrece actualizarse
};
`);
// Código nativo propio (mobile/android no está en git): lector de texto del escáner (ML Kit), avisos, batería.
// Identificador de la app: app.gatherinone (antes app.gatheringmarket; el proyecto Android se pasa solo al nuevo).
const APP_ID = "app.gatherinone", OLD_ID = "app.gatheringmarket";
const javaRoot = join(mobile, "android", "app", "src", "main", "java", "app");
const javaDir = join(javaRoot, "gatherinone");
if (existsSync(join(mobile, "android", "app"))) {
  mkdirSync(javaDir, { recursive: true });
  rmSync(join(javaRoot, "gatheringmarket"), { recursive: true, force: true });
  for (const f of [join(mobile, "android", "app", "build.gradle"), join(mobile, "android", "app", "src", "main", "res", "values", "strings.xml")]) {
    const s = readFileSync(f, "utf8");
    if (s.includes(OLD_ID)) writeFileSync(f, s.split(OLD_ID).join(APP_ID));
  }
  for (const f of ["OcrPlugin.java", "BatteryPlugin.java", "AlertsPlugin.java", "AlertsWorker.java", "MainActivity.java"]) cpSync(join(mobile, "native", f), join(javaDir, f));
  // Permiso para pedir «batería sin restricciones» (avisos con la app cerrada)
  const manifest = join(mobile, "android", "app", "src", "main", "AndroidManifest.xml"), perm = '<uses-permission android:name="android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS" />';
  const mf = readFileSync(manifest, "utf8");
  if (!mf.includes(perm)) writeFileSync(manifest, mf.replace('<uses-permission android:name="android.permission.INTERNET" />', `<uses-permission android:name="android.permission.INTERNET" />
    ${perm}`));
  // Android anterior al 15: con el teclado abierto, la web se encoge (en el 15 lo hace MainActivity)
  const mf2 = readFileSync(manifest, "utf8");
  if (!mf2.includes("windowSoftInputMode")) writeFileSync(manifest, mf2.replace('android:launchMode="singleTask"', 'android:launchMode="singleTask" android:windowSoftInputMode="adjustResize"'));
  const gradle = join(mobile, "android", "app", "build.gradle");
  for (const dep of ['implementation "com.google.mlkit:text-recognition:16.0.1"', 'implementation "androidx.work:work-runtime:2.9.1"']) {
    const g = readFileSync(gradle, "utf8");
    if (!g.includes(dep)) writeFileSync(gradle, g.replace("implementation project(':capacitor-android')", `implementation project(':capacitor-android')
    ${dep}`));
  }
}
console.log(`www listo. Paquete en internet: ${packUrl || "(ninguno todavía)"}`);
