"use strict";
/* Vidas: contador de vidas a pantalla completa, al estilo de LifeTap. Al entrar: "¿Iniciar una nueva partida?".
 * En la mesa, una barra pequeña en el centro: ajustes (jugadores, vidas, cómo se reparte la mesa), dados, quién empieza,
 * reiniciar y salir. Tocar el nombre de un jugador: su perfil (nombre, color e imagen: el arte de una carta de Magic, una foto
 * hecha al momento o de la galería) y sus contadores (veneno, daño de comandante, energía, experiencia).
 * Perfiles y partida se guardan SOLO en este móvil (localStorage), no en la nube: así no se gasta el espacio gratis de Supabase.
 * Usa lo de app.js: $, esc, toast, store, api, openSheet, closeSheet, Sfx, views. */

const Life = (() => {
  const COLORS = ["#b8862b", "#2f6fb0", "#3c8c4a", "#a8322d", "#6b4aa0", "#3a3a3a", "#c25b8e", "#1f8a8a"];
  const LIVES = [20, 25, 30, 40];
  const LAYOUTS = [["side", "Alrededor"], ["face", "Enfrentados"]];
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { toast("No hay espacio en el móvil para guardar esto"); return false; } };
  const profiles = () => load("lifeProfiles", []);
  const rnd = (n) => { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; };
  const settings = () => { const s = { n: 2, start: 20, layout: "side", ...load("lifeSettings", {}) }; if (s.layout === "same") s.layout = "side"; return s; };
  let game = load("lifeGame", null), wake = null, el = null;

  // ---- sonidos y vibración (cortos: se pulsan mucho)
  const sfx = {
    up() { Sfx.play([[880, 0, 0.05, "sine", 0.05]]); },
    down() { Sfx.play([[440, 0, 0.06, "triangle", 0.06]]); Sfx.noise(0.04, 2400, 0.03); },
    big(d) { Sfx.play(d > 0 ? [[660, 0, 0.08, "sine", 0.07], [990, 0.06, 0.12, "sine", 0.07]] : [[300, 0, 0.12, "sawtooth", 0.05], [200, 0.05, 0.18, "triangle", 0.06]]); },
    dead() { Sfx.play([[220, 0, 0.3, "sawtooth", 0.06], [165, 0.2, 0.5, "sawtooth", 0.05], [110, 0.45, 0.8, "triangle", 0.07]]); },
    dice() { for (let i = 0; i < 6; i++) setTimeout(() => Sfx.noise(0.05, 1800 + rnd(1500), 0.08, 3), i * 70); },
    pick() { Sfx.play(Sfx.arp([523.3, 659.3, 784, 1046.5], 0.08, 0.4)); },
  };
  const buzz = (ms) => navigator.vibrate?.(ms);

  /** Imagen de perfil: foto reducida a 360 px (JPEG) para que ocupe poco en el móvil. */
  const shrink = (file) => new Promise((ok, ko) => {
    const im = new Image();
    im.onload = () => {
      const s = Math.min(1, 360 / Math.max(im.width, im.height)), c = document.createElement("canvas");
      c.width = Math.round(im.width * s); c.height = Math.round(im.height * s);
      c.getContext("2d").drawImage(im, 0, 0, c.width, c.height);
      ok(c.toDataURL("image/jpeg", 0.8)); URL.revokeObjectURL(im.src);
    };
    im.onerror = ko; im.src = URL.createObjectURL(file);
  });
  // Arte de una carta (Scryfall "art_crop": solo la ilustración)
  const artOf = (img) => String(img || "").replace("/normal/", "/art_crop/").replace("/large/", "/art_crop/");

  function newGame(keepSeats = true) {
    const s = settings(), ps = profiles(), old = game?.players || [];
    // monarch / initiative: índice del jugador que lo tiene (o null); day: "day" | "night" | null; turn: número de turno
    game = { start: s.start, layout: s.layout, cmdOn: s.cmdOn ?? s.start >= 30, started: Date.now(), turn: 1, monarch: null, initiative: null, day: null, players: Array.from({ length: s.n }, (_, i) => {
      const prev = keepSeats ? old[i] : null, p = ps.find((x) => x.id === prev?.pid);
      return { pid: p?.id || null, name: p?.name || prev?.name || `Jugador ${i + 1}`, color: p?.color || prev?.color || COLORS[i % COLORS.length], img: p?.img || prev?.img || null,
        life: s.start, poison: 0, energy: 0, exp: 0, rad: 0, cmd: {}, delta: 0 };
    }) };
    save("lifeGame", game);
  }

  // ---- al entrar en la pestaña
  function view() {
    $("#view").innerHTML = `<div class="lf-splash">${ico("heart")}</div>`;
    // La mesa siempre, y la pregunta encima: así nunca se queda la pantalla vacía (antes, si se abría otra ventana encima, pasaba)
    const had = !!game;
    if (!game) newGame();
    if (game.layout === "same") game.layout = "side";  // esa mesa ya no existe
    table();
    if (!had) return;
    const body = openSheet(`<div class="lf-ask"><div class="lf-ask-ico">${ico("heart")}</div><h3>¿Iniciar una nueva partida?</h3>
      <div class="sub">${game.players.length} jugadores · ${game.start} vidas</div>
      <div class="row-btns"><button class="btn" id="lf-no">No, seguir la de antes</button><button class="btn primary" id="lf-yes">Sí, nueva partida</button></div></div>`);
    // Cerrar la pregunta (X, atrás, tocar fuera) es no querer jugar: se vuelve a la pantalla de antes
    closeSheet.after = () => { leave(); location.hash = store("lastTab") || "collection"; };
    $("#lf-yes", body).onclick = () => { closeSheet.after = null; closeSheet(); newGame(); paint(); sfx.pick(); };
    $("#lf-no", body).onclick = () => { closeSheet.after = null; closeSheet(); };
  }

  // ---- la mesa
  // Giro de cada asiento según la mesa: enfrentados (los de arriba, del revés; los del medio, de lado), alrededor (columnas de lado)
  function rotations(n, layout) {
    const cols = n === 2 && layout !== "side" ? 1 : 2, rows = Math.ceil(n / cols), odd = n % 2 === 1 && cols === 2;
    return Array.from({ length: n }, (_, i) => {
      if (layout === "side") { if (odd && i === n - 1) return 0; return i % 2 === 0 ? 90 : 270; }
      if (cols === 1) return i === 0 ? 180 : 0;
      const row = odd ? (i === 0 ? 0 : 1 + Math.floor((i - 1) / 2)) : Math.floor(i / 2);
      if (row === 0) return 180;
      if (row === rows - 1) return 0;
      return (odd ? i - 1 : i) % 2 === 0 ? 90 : 270;
    });
  }
  function awake(on) {
    const K = window.Capacitor?.isNativePlatform?.() && window.Capacitor.Plugins?.KeepAwake;
    if (K) { (on ? K.keepAwake() : K.allowSleep()).catch(() => {}); return; }
    if (on) { if (!wake || wake.released) navigator.wakeLock?.request("screen").then((w) => (wake = w)).catch(() => {}); }
    else { wake?.release?.().catch(() => {}); wake = null; }
  }
  document.addEventListener("visibilitychange", () => { if (el?.isConnected && document.visibilityState === "visible") awake(true); });
  function table() {
    document.querySelector(".lf-table")?.remove();
    el = document.createElement("div");
    document.body.appendChild(el);
    // Con un contador abierto (− y +), tocar en cualquier otro sitio lo cierra (en captura: antes que los botones)
    el.addEventListener("pointerdown", (e) => {
      if (!openCtr || e.target.closest(".lf-ctr.open, .lf-cmdopen")) return;
      e.stopPropagation(); openCtr = null; clearTimeout(openTimer); paint();
    }, true);
    awake(true);
    paint();
  }
  addEventListener("resize", fit);  // una sola vez (antes se añadía cada vez que se entraba en Vidas)
  /** Al salir de Vidas (barra de abajo o atrás del móvil): fuera la mesa y la pantalla ya se puede apagar. */
  function leave() { el?.remove(); el = null; awake(false); }
  function fit() {  // los asientos de lado: el contenido gira 90° y se ajusta al hueco
    el?.querySelectorAll(".lf-seat").forEach((seat) => {
      const inner = seat.firstElementChild, r = +seat.dataset.rot, side = r === 90 || r === 270;
      inner.style.width = `${side ? seat.clientHeight : seat.clientWidth}px`;
      inner.style.height = `${side ? seat.clientWidth : seat.clientHeight}px`;
      inner.style.transform = `translate(-50%, -50%) rotate(${r}deg)`;
      const body = inner.querySelector(".lf-body");
      if (!body) return;
      body.style.transform = "";
      const cs = getComputedStyle(inner), h = inner.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - 4, w = inner.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 4;
      const k = Math.min(1, h / body.offsetHeight, w / body.scrollWidth);
      if (k < 1) body.style.transform = `scale(${k.toFixed(3)})`;
    });
  }
  const isDead = (pl) => !pl.immortal && (pl.life <= 0 || (pl.poison || 0) >= 10 || Object.values(pl.cmd).some((v) => v >= 21));
  // Quién acaba de morir: solo entonces sale la calavera con su animación (no cada vez que se vuelve a dibujar la mesa)
  const fresh = new Set();
  function paint() {
    const n = game.players.length, rot = rotations(n, game.layout), odd = n % 2 === 1 && n > 2;
    el.className = `lf-table n${n} ${game.layout} ${odd ? "odd" : ""} ${game.flip ? "flip" : ""}`;
    el.innerHTML = `${game.players.map((pl, i) => {
      const dead = isDead(pl);
      const bg = pl.img ? `background-image:linear-gradient(rgba(0,0,0,.25),rgba(0,0,0,.45)),url('${pl.img}')` : "";
      const span = odd && ((game.layout === "face" && i === 0) || (game.layout !== "face" && i === n - 1));
      return `<div class="lf-seat ${dead ? "dead" : ""} ${span ? "span" : ""}" data-rot="${rot[i]}" style="--c:${pl.color}">
        <div class="lf-in" style="background-color:${pl.color};${bg}">
          <button class="lf-tap up" data-i="${i}" data-d="1" aria-label="Más una vida"><span>+</span></button>
          <button class="lf-tap down" data-i="${i}" data-d="-1" aria-label="Menos una vida"><span>−</span></button>
          <div class="lf-delta ${pl.delta > 0 ? "up" : "down"}" id="lf-delta-${i}" style="animation:none" ${pl.delta && timers.has(i) ? "" : "hidden"}>${pl.delta > 0 ? "+" : ""}${pl.delta}</div>
          <div class="lf-body">
          <div class="lf-tokens">${game.monarch === i ? `<span class="tok monarch" title="Monarca">${ico("crown")}<i>Monarca</i></span>` : ""}${game.initiative === i ? `<span class="tok init" title="Iniciativa">${ico("sword")}<i>Iniciativa</i></span>` : ""}${pl.blessing ? `<span class="tok bless" title="Bendición de la ciudad">${ico("sparkle")}<i>Bendición</i></span>` : ""}${pl.immortal ? `<span class="tok immortal" title="No muere">${ico("heart")}<i>No muere</i></span>` : ""}</div>
          <button class="lf-name" data-who="${i}">${esc(pl.name)}</button>
          <div class="lf-life" id="lf-life-${i}">${pl.life}</div>
          <div class="lf-extra">${chips(pl, i)}${scuteChip(pl, i)}<button class="lf-ctr add" data-who="${i}" aria-label="Contadores">${ico("plus2")}</button></div>
          ${game.cmdOn && n > 1 ? `<div class="lf-cmdrow">${game.players.map((o, j) => (j === i ? "" : openCtr === `${i}:cmd${j}`
            ? `<span class="lf-cmdopen" style="--c:${o.color}"><button data-ck="cmd${j}" data-ci="${i}" data-cd="-1" aria-label="Quitar uno">−</button><i class="lf-cmdb" style="--c:${o.color};${o.img ? `background-image:url('${o.img}')` : ""}"><b>${pl.cmd[j] || 0}</b></i><button data-ck="cmd${j}" data-ci="${i}" data-cd="1" aria-label="Sumar uno">+</button></span>`
            : `<button class="lf-cmdb ${(pl.cmd[j] || 0) >= 15 ? "hot" : ""}" data-ci="${i}" data-cj="${j}" style="--c:${o.color};${o.img ? `background-image:url('${o.img}')` : ""}" aria-label="${t("Daño de comandante")}: ${esc(o.name)}"><b>${pl.cmd[j] || 0}</b></button>`)).join("")}</div>` : ""}
          </div>
          ${dead ? `<div class="lf-skull ${fresh.has(i) ? "pop" : ""}">${ico("skull")}</div>` : ""}
          <div class="lf-flash"></div>
        </div></div>`;
    }).join("")}
    <div class="lf-bar">
      <button data-act="exit" aria-label="Salir">${ico("close")}</button><button data-act="set" aria-label="Ajustes">${ico("gear")}</button>
      <button data-act="dice" aria-label="Dados">${ico("dice")}</button><button data-act="tools" aria-label="Herramientas">${ico("tools")}</button><button data-act="first" aria-label="Quién empieza">${ico("shuffle")}</button>
      ${game.day ? `<span class="lf-daynight ${game.day}" aria-label="${game.day === "day" ? "Día" : "Noche"}">${ico(game.day === "night" ? "moon" : "sun")}</span>` : ""}
      <button data-act="reset" aria-label="Reiniciar">${ico("reset")}</button><button data-act="flip" aria-label="Girar los menús hacia el otro lado">${ico("refresh")}</button>
    </div>
    <div class="lf-panel" id="lf-panel" hidden></div>`;
    fresh.clear();
    el.querySelectorAll(".lf-tap").forEach(bindTap);
    el.querySelectorAll("[data-ck]").forEach(bindCounter);
    el.querySelectorAll(".lf-cmdb").forEach(bindCmd);
    el.querySelectorAll(".lf-scute").forEach(bindScute);
    el.querySelectorAll("[data-who]").forEach((b) => (b.onclick = () => seatSheet(+b.dataset.who)));
    el.querySelectorAll("[data-act]").forEach((b) => (b.onclick = () => act(b.dataset.act)));
    fit();
  }

  // ---- contadores debajo de las vidas: tocar = +1; mantener = se abre con − y + (para cartas que quitan contadores)
  const CTRS = [["poison", "skull", "Veneno"], ["energy", "bolt", "Energía"], ["exp", "sparkle", "Experiencia"], ["rad", "warn", "Radiación"],
    ["speed", "fire", "Velocidad"], ["ticket", "coin", "Tickets"], ["ring", "target", "El Anillo te tienta"], ["dungeon", "torch", "Mazmorras completadas"]];
  const CAP = { speed: 4, ring: 4 };  // la velocidad llega a 4; el Anillo, 4 niveles
  let openCtr = null, openTimer = null;  // "asiento:contador" abierto con − y +
  function chips(pl, i) {
    const list = [...CTRS.filter(([k]) => pl[k] || pl.pin?.[k]).map(([k, ic]) => ({ k, ic, v: pl[k] || 0, cls: k === "poison" && pl.poison >= 7 ? "hot" : "" })),
      ...(game.cmdOn ? [] : Object.keys(pl.cmd).filter((j) => pl.cmd[j] || pl.pin?.[`cmd${j}`]).map((j) => ({ k: `cmd${j}`, ic: "sword", v: pl.cmd[j] || 0, cls: "cmd", c: game.players[+j]?.color })))];
    return list.map(({ k, ic, v, cls, c }) => (openCtr === `${i}:${k}`
      ? `<span class="lf-ctr open ${cls}" style="${c ? `--c:${c}` : ""}"><button data-ck="${k}" data-ci="${i}" data-cd="-1" aria-label="Quitar uno">−</button>${ico(ic)}<b>${v}</b><button data-ck="${k}" data-ci="${i}" data-cd="1" aria-label="Sumar uno">+</button></span>`
      : `<button class="lf-ctr ${cls}" style="${c ? `--c:${c}` : ""}" data-ck="${k}" data-ci="${i}">${ico(ic)}${v}</button>`)).join("");
  }
  const keepOpen = () => { clearTimeout(openTimer); openTimer = setTimeout(() => { openCtr = null; if (el) paint(); }, 5000); };
  function bumpCounter(i, k, d) {
    const pl = game.players[i], wasDead = isDead(pl);
    (pl.pin ||= {})[k] = true;  // ya usado en esta partida: se queda debajo de las vidas aunque vuelva a 0
    if (k.startsWith("cmd")) { const j = k.slice(3), old = pl.cmd[j] || 0, nv = Math.max(0, old + d); pl.life -= nv - old; pl.cmd[j] = nv; }
    else pl[k] = Math.max(0, Math.min(CAP[k] ?? Infinity, (pl[k] || 0) + d));
    d > 0 ? sfx.up() : sfx.down(); buzz(8);
    if (!wasDead && isDead(pl)) { fresh.add(i); sfx.dead(); buzz([60, 40, 120]); }
    save("lifeGame", game);
  }
  function bindCounter(b) {
    const i = +b.dataset.ci, k = b.dataset.ck, d = b.dataset.cd;
    if (d) { b.onclick = (e) => { e.stopPropagation(); bumpCounter(i, k, +d); keepOpen(); paint(); }; return; }
    let hold = null;
    b.onpointerdown = (e) => { e.stopPropagation(); hold = setTimeout(() => { hold = null; openCtr = `${i}:${k}`; buzz(25); keepOpen(); paint(); }, 450); };
    b.onpointerup = (e) => { e.stopPropagation(); if (hold) { clearTimeout(hold); hold = null; bumpCounter(i, k, 1); paint(); } };
    b.onpointerleave = b.onpointercancel = () => { clearTimeout(hold); hold = null; };
    b.oncontextmenu = (e) => e.preventDefault();
  }

  // Daño de comandante (como LifeTap): el icono de cada rival en tu asiento. Tocar = +1 de ese comandante (y −1 vida);
  // mantener = se abre con − y + en el propio icono (como los demás contadores).
  function bindCmd(b) {
    if (!b.dataset.cj) return;
    const i = +b.dataset.ci, j = b.dataset.cj;
    let hold = null;
    b.onpointerdown = (e) => { e.stopPropagation(); hold = setTimeout(() => { hold = null; openCtr = `${i}:cmd${j}`; buzz(25); keepOpen(); paint(); }, 450); };
    b.onpointerup = (e) => { e.stopPropagation(); if (hold) { clearTimeout(hold); hold = null; bumpCounter(i, `cmd${j}`, 1); paint(); } };
    b.onpointerleave = b.onpointercancel = () => { clearTimeout(hold); hold = null; };
    b.oncontextmenu = (e) => e.preventDefault();
  }

  // ---- herramientas: Scute Swarm. Cada tierra que entra (landfall), cada Scute Swarm crea un Insecto 1/1 o, con 6 tierras
  // o más, una copia de sí mismo: con 6+ tierras se duplican en cada tierra. Números enormes: BigInt (guardados como texto).
  const bigTxt = (s) => {
    const v = BigInt(s || 0);
    if (v < 1000000n) return Number(v).toLocaleString(document.documentElement.lang === "en" ? "en-GB" : "es-ES");
    const t = v.toString();
    return `${t[0]},${t.slice(1, 3)}×10<sup>${t.length - 1}</sup>`;
  };
  function scuteChip(pl, i) {
    const s = pl.scute;
    if (!s) return "";
    return `<button class="lf-ctr lf-scute ${s.lands >= 6 ? "hot" : ""}" data-si="${i}" aria-label="Scute Swarm: toca cuando entre una tierra; mantén para ajustar">${ico("bug")}<b>${bigTxt(s.n)}</b>${BigInt(s.ins || 0) > 0n ? `<small>+${bigTxt(s.ins)} ${ico("bug")}1/1</small>` : ""}<small class="lf-lands">${s.lands}${ico("land")}</small></button>`;
  }
  function landfall(i) {
    const s = game.players[i].scute, n = BigInt(s.n);
    s.lands += 1;
    if (s.lands >= 6) s.n = (n * 2n).toString();
    else s.ins = (BigInt(s.ins || 0) + n).toString();
    save("lifeGame", game); sfx.up(); buzz(12); paint();
    const b = el.querySelector(`.lf-scute[data-si="${i}"]`); b?.classList.add("bump"); setTimeout(() => b?.classList.remove("bump"), 250);
  }
  function bindScute(b) {
    const i = +b.dataset.si;
    let hold = null;
    b.onpointerdown = (e) => { e.stopPropagation(); hold = setTimeout(() => { hold = null; buzz(25); scuteSheet(i); }, 450); };
    b.onpointerup = (e) => { e.stopPropagation(); if (hold) { clearTimeout(hold); hold = null; landfall(i); } };
    b.onpointerleave = b.onpointercancel = () => { clearTimeout(hold); hold = null; };
    b.oncontextmenu = (e) => e.preventDefault();
  }
  function scuteSheet(i) {
    const pl = game.players[i], s = pl.scute;
    const body = openSheet(`<h3>${ico("bug")}Scute Swarm de ${esc(pl.name)}</h3>
      <div class="hint">Toca el bicho en tu asiento cada vez que entre una tierra: con 6 tierras o más, cada Scute Swarm crea una copia (se duplican); con menos, cada uno crea un Insecto 1/1.</div>
      <div class="lf-counters">
        <div class="lf-step"><span>${ico("bug")}Scute Swarm</span><button data-sk="n" data-d="-1">−</button><b>${bigTxt(s.n)}</b><button data-sk="n" data-d="1">+</button></div>
        <div class="lf-step"><span>${ico("land")}Tierras</span><button data-sk="lands" data-d="-1">−</button><b>${s.lands}</b><button data-sk="lands" data-d="1">+</button></div>
        <div class="lf-step"><span>${ico("bug")}Insectos 1/1</span><button data-sk="ins" data-d="-1">−</button><b>${bigTxt(s.ins)}</b><button data-sk="ins" data-d="1">+</button></div>
      </div>
      <div class="row-btns"><button class="btn" id="sc-reset">${ico("reset")}Empezar de nuevo</button><button class="btn" id="sc-off">${ico("close")}Quitar el contador</button></div>`);
    body.querySelectorAll("[data-sk]").forEach((b) => (b.onclick = () => {
      const k = b.dataset.sk, d = +b.dataset.d;
      if (k === "lands") s.lands = Math.max(0, s.lands + d);
      else { const v = BigInt(s[k] || 0) + BigInt(d); s[k] = (v < (k === "n" ? 1n : 0n) ? (k === "n" ? 1n : 0n) : v).toString(); }
      save("lifeGame", game); paint(); scuteSheet(i);
    }));
    $("#sc-reset", body).onclick = () => { pl.scute = { n: "1", ins: "0", lands: s.lands }; save("lifeGame", game); paint(); scuteSheet(i); };
    $("#sc-off", body).onclick = () => { delete pl.scute; save("lifeGame", game); paint(); closeSheet(); };
  }

  // Tocar: ±1. Mantener: ±10 y sigue sumando mientras no sueltes (como LifeTap).
  const timers = new Map();
  function bindTap(b) {
    const i = +b.dataset.i, d = +b.dataset.d;
    let hold = null, held = false;
    const stop = () => { clearTimeout(hold); clearInterval(hold); hold = null; };
    b.onpointerdown = (e) => {
      e.preventDefault(); held = false; stop();
      // si la mesa se redibuja mientras mantienes (p. ej. alguien muere), este botón desaparece y no le llega el soltar:
      // se para igual al soltar en cualquier sitio
      document.addEventListener("pointerup", stop, { once: true });
      document.addEventListener("pointercancel", stop, { once: true });
      hold = setTimeout(() => { held = true; change(i, d * 10); hold = setInterval(() => change(i, d * 10), 450); }, 420);
    };
    b.onpointerup = () => { if (hold && !held) change(i, d); stop(); };
    b.onpointerleave = b.onpointercancel = stop;
    b.oncontextmenu = (e) => e.preventDefault();
  }
  function change(i, d) {
    const pl = game.players[i], was = pl.life, wasDead = isDead(pl);
    if (!timers.has(i)) pl.delta = 0;  // empieza a contar de cero (no lo que quedó guardado)
    pl.life += d; pl.delta += d;
    const lifeEl = $(`#lf-life-${i}`, el), deltaEl = $(`#lf-delta-${i}`, el), seat = lifeEl.closest(".lf-in");
    lifeEl.textContent = pl.life;
    lifeEl.classList.remove("bump"); void lifeEl.offsetWidth; lifeEl.classList.add("bump");
    deltaEl.hidden = false; deltaEl.textContent = `${pl.delta > 0 ? "+" : ""}${pl.delta}`; deltaEl.className = `lf-delta ${pl.delta > 0 ? "up" : "down"}`;
    const flash = $(".lf-flash", seat); flash.className = `lf-flash ${d > 0 ? "up" : "down"}`; void flash.offsetWidth; flash.classList.add("go");
    Math.abs(d) >= 5 ? sfx.big(d) : d > 0 ? sfx.up() : sfx.down();
    buzz(Math.abs(d) >= 5 ? 25 : 8);
    if (!wasDead && isDead(pl)) { fresh.add(i); sfx.dead(); buzz([60, 40, 120]); setTimeout(paint, 300); }
    if (wasDead !== isDead(pl) && !isDead(pl)) setTimeout(paint, 50);
    void was;
    clearTimeout(timers.get(i));
    // el del momento, no deltaEl: si la mesa se ha redibujado entretanto, el número se quedaba fijo
    timers.set(i, setTimeout(() => { pl.delta = 0; timers.delete(i); const d2 = el && $(`#lf-delta-${i}`, el); if (d2) d2.hidden = true; save("lifeGame", game); }, 2000));  // el "-3" se junta y luego se va
    save("lifeGame", game);
  }

  // ---- dados y moneda a pantalla completa: el dado (con su forma) rueda, cae con un golpe y un destello.
  // Tocar fuera cierra; «Otra vez» vuelve a tirar el mismo.
  function roll(d) {
    const coin = d === "coin", faces = coin ? 2 : +d;
    el.querySelector(".lf-dice")?.remove();
    $("#lf-panel", el).hidden = true;  // que no se vea detrás
    const ov = document.createElement("div");
    ov.className = `lf-dice ${coin ? "coin" : `d${faces}`}`;
    ov.innerHTML = `<div class="lf-die-wrap rolling"><div class="lf-die"><b>${coin ? ico("coin") : "?"}</b></div></div>
      <div class="lf-dice-label">${coin ? "Moneda" : `d${faces}`}</div>
      <div class="lf-dice-btns"><button data-again="1">${ico("dice")}Otra vez</button><button data-close="1">Cerrar</button></div>`;
    el.appendChild(ov);
    const wrap = $(".lf-die-wrap", ov), out = $(".lf-die b", ov);
    sfx.dice();
    let k = 0;
    const spin = setInterval(() => { out.textContent = coin ? (k++ % 2 ? "Cara" : "Cruz") : 1 + rnd(faces); }, 60);
    setTimeout(() => {
      clearInterval(spin);
      if (!ov.isConnected) return;
      const r = rnd(faces);
      out.textContent = coin ? (r ? "Cara" : "Cruz") : `${1 + r}`;
      wrap.classList.remove("rolling");
      wrap.classList.add("land", ...(faces === 20 && r === 19 ? ["crit"] : faces === 20 && r === 0 ? ["fail"] : []));
      if (faces === 20 && (r === 19 || r === 0)) $(".lf-dice-label", ov).textContent = r ? "¡Crítico!" : "Pifia";
      buzz(r === 19 && faces === 20 ? [40, 40, 80] : 40); sfx.pick();
    }, 900);
    $("[data-again]", ov).onclick = (e) => { e.stopPropagation(); roll(d); };
    ov.onclick = () => ov.remove();
  }
  function bigResult(icon, text, color) {
    el.querySelector(".lf-dice")?.remove();
    const ov = document.createElement("div");
    ov.className = "lf-dice first";
    ov.innerHTML = `<div class="lf-die-wrap land"><div class="lf-die" style="--c:${color}"><b>${ico(icon)}</b></div></div><div class="lf-dice-label">${esc(text)}</div>`;
    el.appendChild(ov);
    ov.onclick = () => ov.remove();
    setTimeout(() => ov.remove(), 3500);
  }

  // ---- la barra del centro
  function act(a, again = false) {
    const panel = $("#lf-panel", el);
    panel.classList.toggle("instant", again);
    if (a === "exit") { leave(); location.hash = store("lastTab") || "collection"; return; }
    if (a === "flip") { game.flip = !game.flip; save("lifeGame", game); $("#lf-panel", el).hidden = true; el.classList.toggle("flip", game.flip); buzz(15); return; }
    if (!panel.hidden && panel.dataset.k === a) { panel.hidden = true; return; }
    panel.dataset.k = a; panel.hidden = false;
    if (a === "set") {
      const s = settings();
      panel.innerHTML = `<div class="lf-row"><span>Jugadores</span>${[2, 3, 4, 5, 6].map((n) => `<button data-n="${n}" class="${n === game.players.length ? "on" : ""}">${n}</button>`).join("")}</div>
        <div class="lf-row"><span>Vidas</span>${LIVES.map((l) => `<button data-l="${l}" class="${l === game.start ? "on" : ""}">${l}</button>`).join("")}<input type="number" id="lf-custom" min="1" max="999" placeholder="…" value="${LIVES.includes(game.start) ? "" : game.start}"></div>
        <div class="lf-row"><span>Mesa</span>${LAYOUTS.map(([k, n]) => `<button data-lay="${k}" class="${k === game.layout ? "on" : ""}">${n}</button>`).join("")}</div>
        <div class="lf-row"><span>Daño de comandante</span><button data-cmd="1" class="${game.cmdOn ? "on" : ""}">Sí</button><button data-cmd="0" class="${game.cmdOn ? "" : "on"}">No</button></div>
        <div class="lf-row"><button data-shuffle="1">${ico("shuffle")}Sortear asientos</button><button data-sound="1">${store("sounds") === "0" ? `${ico("mute")}Sonido` : `${ico("sound")}Sonido`}</button></div>`;
      const apply = (patch) => { save("lifeSettings", { ...s, n: game.players.length, start: game.start, layout: game.layout, ...patch }); newGame(); paint(); act("set", true); };
      panel.querySelectorAll("[data-n]").forEach((b) => (b.onclick = () => apply({ n: +b.dataset.n })));
      panel.querySelectorAll("[data-l]").forEach((b) => (b.onclick = () => apply({ start: +b.dataset.l })));
      $("#lf-custom", panel).onchange = (e) => { const v = Math.max(1, Math.min(999, +e.target.value || 20)); apply({ start: v }); };
      // volver a tocar la mesa elegida la quita (vuelve a enfrentados)
      panel.querySelectorAll("[data-lay]").forEach((b) => (b.onclick = () => { game.layout = b.dataset.lay; save("lifeSettings", { ...s, layout: game.layout }); save("lifeGame", game); paint(); act("set", true); }));
      panel.querySelectorAll("[data-cmd]").forEach((b) => (b.onclick = () => { game.cmdOn = b.dataset.cmd === "1"; save("lifeSettings", { ...s, cmdOn: game.cmdOn }); save("lifeGame", game); paint(); act("set", true); }));
      $("[data-shuffle]", panel).onclick = () => { for (let i = game.players.length - 1; i > 0; i--) { const j = rnd(i + 1); [game.players[i], game.players[j]] = [game.players[j], game.players[i]]; } game.monarch = game.initiative = null; save("lifeGame", game); sfx.dice(); paint(); };
      $("[data-sound]", panel).onclick = () => { store("sounds", store("sounds") === "0" ? "1" : "0"); panel.hidden = true; act("set", true); };
    } else if (a === "tools") {
      panel.innerHTML = `<div class="lf-row"><span>${ico("bug")}Scute Swarm</span>${game.players.map((p, i) => `<button data-scute="${i}" class="${p.scute ? "on" : ""}"><i class="lf-dot" style="background:${p.color}"></i>${esc(p.name)}</button>`).join("")}</div>
        <div class="lf-row lf-help">Elige quién lo tiene: le sale un bicho en su asiento. Tócalo cuando entre una tierra (con 6 o más, se duplican); mantenlo para ajustar el número, las tierras o quitarlo.</div>`;
      panel.querySelectorAll("[data-scute]").forEach((b) => (b.onclick = () => {
        const p = game.players[+b.dataset.scute];
        if (p.scute) delete p.scute; else p.scute = { n: "1", ins: "0", lands: 6 };
        save("lifeGame", game); paint(); act("tools", true); sfx.pick();
      }));
    } else if (a === "dice") {
      panel.innerHTML = `<div class="lf-row lf-dice-row">${[4, 6, 8, 10, 12, 20].map((d) => `<button data-d="${d}">d${d}</button>`).join("")}<button data-d="coin">${ico("coin")}Moneda</button></div>`;
      panel.querySelectorAll("[data-d]").forEach((b) => (b.onclick = () => roll(b.dataset.d)));
    } else if (a === "draw") {
      // Ruleta: el brillo pasa de asiento en asiento, cada vez más despacio, y se para en uno al azar
      panel.hidden = true;
      const seats = [...el.querySelectorAll(".lf-seat")], n = seats.length, win = rnd(n), steps = n * 3 + win;
      let k = 0;
      const tick = () => {
        seats.forEach((s, i) => s.classList.toggle("pick", i === k % n));
        Sfx.play([[600 + (k % n) * 80, 0, 0.05, "square", 0.03]]);
        if (k < steps) { k++; setTimeout(tick, 70 + k * 14); }
        else { sfx.pick(); buzz(40); bigResult("crown", `Empieza ${game.players[win].name}`, game.players[win].color); setTimeout(() => seats.forEach((s) => s.classList.remove("pick")), 2400); }
      };
      tick();
    } else if (a === "first" || a === "reset") {
      // Quién empieza y reiniciar: primero se pregunta; con «Sí», todo a cero y se sortea quién empieza; con «No», nada
      panel.innerHTML = `<div class="lf-row"><span>¿Reiniciar la partida? Todos vuelven a ${game.start} vidas y se sortea quién empieza.</span><button data-ok="1" class="on">Sí</button><button data-no="1">No</button></div>`;
      $("[data-ok]", panel).onclick = () => {
        // Estadísticas de los perfiles: partidas y quién ha ganado (si solo queda uno vivo)
        const all = profiles(), alive = game.players.filter((p) => !isDead(p));
        for (const p of game.players) { const x = all.find((y) => y.id === p.pid); if (x) x.games = (x.games || 0) + 1; }
        if (alive.length === 1) { const w = all.find((x) => x.id === alive[0].pid); if (w) w.wins = (w.wins || 0) + 1; }
        save("lifeProfiles", all);
        // Los mismos jugadores y perfiles; todo a cero y las vidas iniciales de esta partida (20, 40…)
        for (const p of game.players) {
          Object.assign(p, { life: game.start, cmd: {}, delta: 0, pin: {}, blessing: false, immortal: false });
          for (const [k] of CTRS) p[k] = 0;
          delete p.scute;
        }
        Object.assign(game, { monarch: null, initiative: null, day: null, turn: 1, started: Date.now() });
        save("lifeGame", game); paint(); act("draw");
      };
      $("[data-no]", panel).onclick = () => (panel.hidden = true);
    }
  }

  // ---- un asiento: perfil y contadores
  function seatSheet(i) {
    const pl = game.players[i], ps = profiles();
    const body = openSheet(`<h3>${esc(pl.name)}</h3>
      <h2>Perfil</h2>
      <div class="lf-profiles">${ps.map((p) => `<button class="lf-prof ${p.id === pl.pid ? "on" : ""}" data-pid="${p.id}"><span class="lf-avatar" style="background-color:${p.color}${p.img ? `;background-image:url('${p.img}')` : ""}"></span><span>${esc(p.name)}</span></button>`).join("")}
        <button class="lf-prof" data-pid="new"><span class="lf-avatar add">＋</span><span>Nuevo</span></button></div>
      ${pl.pid ? `<button class="btn block" id="lf-edit">${ico("edit")}Editar este perfil</button>` : ""}
      <h2>Contadores</h2>
      <div class="lf-counters">
        ${CTRS.map(([k, ic, n]) => `<div class="lf-step"><span>${ico(ic)}${n}</span><button data-k="${k}" data-d="-1">−</button><b>${pl[k] || 0}</b><button data-k="${k}" data-d="1">+</button></div>`).join("")}
      </div>
      <div class="hint">Los contadores que uses salen debajo de las vidas: tócalo para sumar 1; mantenlo para abrir − y +. Con 10 de veneno, pierde.</div>
      <h2>Designaciones</h2>
      <div class="lf-desig">
        <button data-des="monarch" class="${game.monarch === i ? "on" : ""}">${ico("crown")}Monarca</button>
        <button data-des="initiative" class="${game.initiative === i ? "on" : ""}">${ico("sword")}Iniciativa</button>
        <button data-des="blessing" class="${pl.blessing ? "on" : ""}">${ico("sparkle")}Bendición de la ciudad</button>
      </div>
      <h2>Día / noche</h2>
      <div class="lf-desig"><button data-day="" class="${game.day ? "" : "on"}">No</button><button data-day="day" class="${game.day === "day" ? "on" : ""}">${ico("sun")}Día</button><button data-day="night" class="${game.day === "night" ? "on" : ""}">${ico("moon")}Noche</button></div>
      <h2>¿Puede perder?</h2>
      <div class="lf-desig"><button data-imm="0" class="${pl.immortal ? "" : "on"}">${ico("skull")}Sí, como siempre</button><button data-imm="1" class="${pl.immortal ? "on" : ""}">${ico("heart")}No muere</button></div>
      <div class="hint">«No muere»: para cartas que te dejan seguir jugando con 0 vidas o menos (Platinum Angel, Phyrexian Unlife…).</div>
      ${game.players.length > 1 ? `<h2>Daño de comandante recibido</h2><div class="lf-counters">${game.players.map((o, j) => (j === i ? "" : `<div class="lf-step"><span><i class="lf-dot" style="background:${o.color}"></i>${esc(o.name)}</span><button data-k="cmd" data-j="${j}" data-d="-1">−</button><b>${pl.cmd[j] || 0}</b><button data-k="cmd" data-j="${j}" data-d="1">+</button></div>`)).join("")}</div>
        <div class="hint">El daño de comandante también quita vidas. Con 21 de un mismo comandante, pierde.</div>` : ""}`);
    body.querySelectorAll("[data-pid]").forEach((b) => (b.onclick = () => {
      if (b.dataset.pid === "new") return editProfile(null, i);
      const p = ps.find((x) => x.id === b.dataset.pid);
      Object.assign(pl, { pid: p.id, name: p.name, color: p.color, img: p.img });
      save("lifeGame", game); paint(); seatSheet(i); sfx.up();
    }));
    $("#lf-edit", body)?.addEventListener("click", () => editProfile(pl.pid, i));
    const redo = () => { save("lifeGame", game); paint(); const y = $("#sheet").scrollTop; seatSheet(i); $("#sheet").scrollTop = y; };
    body.querySelectorAll("[data-des]").forEach((b) => (b.onclick = () => {
      const k = b.dataset.des;
      if (k === "blessing") pl.blessing = !pl.blessing;
      else game[k] = game[k] === i ? null : i;  // monarca e iniciativa: solo uno en la mesa
      sfx.pick(); buzz(20); redo();
    }));
    body.querySelectorAll("[data-day]").forEach((b) => (b.onclick = () => { game.day = b.dataset.day || null; sfx.up(); redo(); }));
    body.querySelectorAll("[data-imm]").forEach((b) => (b.onclick = () => { pl.immortal = b.dataset.imm === "1"; sfx.up(); redo(); }));
    body.querySelectorAll("[data-k]").forEach((b) => (b.onclick = () => {
      const d = +b.dataset.d;
      if (b.dataset.k === "cmd") { const j = b.dataset.j, old = pl.cmd[j] || 0, nv = Math.max(0, old + d); pl.life -= nv - old; pl.cmd[j] = nv; }
      else pl[b.dataset.k] = Math.max(0, Math.min(CAP[b.dataset.k] ?? Infinity, (pl[b.dataset.k] || 0) + d));
      (pl.pin ||= {})[b.dataset.k === "cmd" ? `cmd${b.dataset.j}` : b.dataset.k] = true;
      d > 0 ? sfx.up() : sfx.down();
      redo();
    }));
  }

  function editProfile(id, seat) {
    const p = profiles().find((x) => x.id === id) || { id: `p${Date.now()}`, name: "", color: COLORS[profiles().length % COLORS.length], img: null, wins: 0, games: 0 };
    const body = openSheet(`<h3>${id ? "Editar perfil" : "Nuevo perfil"}</h3>
      <div class="lf-preview" id="lf-pv"><b></b><span class="sub"></span></div>
      <div class="field"><label>Nombre</label><input class="search" id="lf-name" maxlength="20" value="${esc(p.name)}" placeholder="Tu nombre de jugador"></div>
      <div class="field"><label>Color</label><div class="lf-swatches">${COLORS.map((c) => `<button class="lf-swatch" data-c="${c}" style="background:${c}" aria-label="${c}"></button>`).join("")}</div></div>
      <div class="field"><label>Imagen</label><div class="row-btns" style="margin-top:0">
        <button class="btn" id="lf-card">${ico("cards")}Carta de Magic</button>
        <label class="btn" for="lf-cam">${ico("cam")}Hacer foto</label><label class="btn" for="lf-gal">${ico("image")}Galería</label></div>
        <input type="file" id="lf-cam" accept="image/*" capture="user" hidden><input type="file" id="lf-gal" accept="image/*" hidden></div>
      <div id="lf-cardpick" hidden><input class="search" id="lf-cq" placeholder="Busca una carta por su nombre…"><div class="lf-arts" id="lf-arts"></div></div>
      ${p.img ? `<button class="btn block" id="lf-noimg">Quitar la imagen</button>` : ""}
      <div class="row-btns"><button class="btn primary" id="lf-save">Guardar</button>${id ? `<button class="btn" id="lf-del">Borrar</button>` : ""}</div>`);
    const paintPv = () => {
      const pv = $("#lf-pv", body);
      pv.style.cssText = `background-color:${p.color};${p.img ? `background-image:linear-gradient(rgba(0,0,0,.2),rgba(0,0,0,.45)),url('${p.img}')` : ""}`;
      $("b", pv).textContent = p.name || "…"; $(".sub", pv).textContent = id ? `${p.wins || 0} victorias · ${p.games || 0} partidas` : "";
      body.querySelectorAll("[data-c]").forEach((b) => b.classList.toggle("on", b.dataset.c === p.color));
    };
    paintPv();
    $("#lf-name", body).oninput = (e) => { p.name = e.target.value; paintPv(); };
    body.querySelectorAll("[data-c]").forEach((b) => (b.onclick = () => { p.color = b.dataset.c; paintPv(); }));
    for (const inp of ["#lf-cam", "#lf-gal"]) $(inp, body).onchange = async (e) => { const f = e.target.files[0]; if (f) { p.img = await shrink(f); paintPv(); } };
    $("#lf-card", body).onclick = () => { $("#lf-cardpick", body).hidden = false; $("#lf-cq", body).focus(); };
    let tq;
    $("#lf-cq", body).oninput = (e) => {
      clearTimeout(tq);
      tq = setTimeout(async () => {
        const q = e.target.value.trim(), box = $("#lf-arts", body);
        if (q.length < 2) { box.innerHTML = ""; return; }
        const res = await api(`/api/search?q=${encodeURIComponent(q)}`);
        box.innerHTML = res.slice(0, 9).filter((r) => r.image).map((r) => `<button class="lf-art" data-img="${esc(artOf(r.image))}"><img src="${esc(artOf(r.image))}" alt="${esc(r.name)}" loading="lazy"><span>${esc(r.name)}</span></button>`).join("") || `<div class="hint">No la encuentro.</div>`;
        box.querySelectorAll("[data-img]").forEach((b) => (b.onclick = () => { p.img = b.dataset.img; paintPv(); sfx.up(); }));
      }, 250);
    };
    $("#lf-noimg", body)?.addEventListener("click", () => { p.img = null; paintPv(); });
    $("#lf-save", body).onclick = () => {
      p.name = p.name.trim() || "Jugador";
      if (!save("lifeProfiles", [...profiles().filter((x) => x.id !== p.id), p])) return;
      if (seat != null) Object.assign(game.players[seat], { pid: p.id, name: p.name, color: p.color, img: p.img });
      for (const pl of game.players) if (pl.pid === p.id) Object.assign(pl, { name: p.name, color: p.color, img: p.img });
      save("lifeGame", game); paint(); sfx.pick();
      seat != null ? seatSheet(seat) : closeSheet();
    };
    $("#lf-del", body)?.addEventListener("click", () => {
      if (!confirm(t(`¿Borrar el perfil de ${p.name}?`))) return;
      save("lifeProfiles", profiles().filter((x) => x.id !== p.id));
      for (const pl of game.players) if (pl.pid === p.id) pl.pid = null;
      save("lifeGame", game); closeSheet(); paint();
    });
  }

  return { view, leave };
})();

views.life = () => Life.view();
