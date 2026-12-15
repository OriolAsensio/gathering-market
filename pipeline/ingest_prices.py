"""Descarga diaria de cartas y precios desde Scryfall y los guarda en SQLite.

Uso:  python pipeline/ingest_prices.py          (salta si el día ya está guardado)
      python pipeline/ingest_prices.py --force  (vuelve a descargar el día)

Scryfall actualiza sus ficheros masivos una vez al día; ejecutar esto más de
una vez al día no aporta nada. También detecta baneos/desbaneos en Pauper.

Precio en euros: la media de venta de Cardmarket (su guía de precios pública, por idProduct = cardmarket_id de Scryfall).
Scryfall da la «tendencia» de Cardmarket, que en ediciones que se venden poco se dispara (Eagles of the North de HOC:
tendencia 4,60 €, media de venta 0,73 €). Si una impresión no está en la guía, se usa la de Scryfall.
"""
import gzip
import json
import sys
import urllib.request
from datetime import datetime, timezone

from db import add_event, connect

HEADERS = {"User-Agent": "MTGPriceTracker/0.1", "Accept": "application/json"}
BULK_INDEX = "https://api.scryfall.com/bulk-data"


def fetch_json(url: str):
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.load(resp)


def cents(value):
    return round(float(value) * 100) if value else None


# Formatos con legalidad propia (además de pauper/commander/estándar): un carácter por formato, en este orden.
# La app (engine.js, LEGAL_FMTS) usa la misma lista: si se cambia aquí, cambiarla allí.
LEGAL_FMTS = ["pioneer", "modern", "legacy", "vintage", "premodern", "oldschool", "penny", "duel", "paupercommander",
              "predh", "oathbreaker", "brawl", "standardbrawl", "gladiator", "timeless", "historic"]
LEGAL_CODE = {"legal": "1", "banned": "2", "restricted": "3"}


def legal_string(c: dict) -> str:
    leg = c.get("legalities") or {}
    return "".join(LEGAL_CODE.get(leg.get(f), "0") for f in LEGAL_FMTS)


def card_row(c: dict):
    faces = c.get("card_faces") or []
    oracle_text = c.get("oracle_text")
    if oracle_text is None and faces:
        oracle_text = "\n//\n".join(f.get("oracle_text", "") for f in faces)
    images = c.get("image_uris") or (faces[0].get("image_uris") if faces else None) or {}
    return (
        # Cartas reversibles (Secret Lair «X // X»): sin tipo ni oracle_id arriba, solo en cada cara; sin esto se quedaban fuera
        c["id"], c.get("oracle_id") or (faces[0].get("oracle_id") if faces else None), c["name"], c["set"], c.get("set_name"),
        c.get("collector_number"), c.get("rarity"), c.get("type_line") or (faces[0].get("type_line") if faces else None), oracle_text,
        c.get("mana_cost") or (faces[0].get("mana_cost") if faces else None), c.get("cmc"),
        "".join(c.get("color_identity", [])), ",".join(c.get("keywords", [])),
        c.get("released_at"), c.get("edhrec_rank"), int(bool(c.get("reprint"))),
        images.get("normal"), c.get("legalities", {}).get("pauper"),
        c["name"].split(" // ")[0], int(is_variant(c)),
        int(bool(c.get("reserved"))), c.get("legalities", {}).get("commander"),
        c.get("legalities", {}).get("standard"), int(bool(c.get("game_changer"))), legal_string(c),
    )


VARIANT_FRAMES = {"showcase", "extendedart", "inverted", "etched", "shatteredglass"}


def is_variant(c: dict) -> bool:
    """Versión especial (promo, sin borde, showcase...) y no la carta normal de la colección."""
    basic = (c.get("type_line") or "").startswith("Basic")
    return bool(
        c.get("promo") or c.get("border_color") == "borderless"
        or VARIANT_FRAMES & set(c.get("frame_effects") or [])
        or (c.get("full_art") and not basic)
        or not str(c.get("collector_number", "")).isdigit())


# Formatos de los que se avisa si banean (o restringen) una carta. Nombre como se ve en la app.
BAN_FORMATS = {"standard": "Estándar", "pioneer": "Pioneer", "modern": "Modern", "legacy": "Legacy",
               "vintage": "Vintage", "pauper": "Pauper", "commander": "Commander"}


def legal_status(conn):
    """{(carta, formato): legal/banned/restricted} guardado de la última vez."""
    conn.execute("CREATE TABLE IF NOT EXISTS legal_status (name TEXT, format TEXT, status TEXT, PRIMARY KEY (name, format)) WITHOUT ROWID")
    return {(n, f): s for n, f, s in conn.execute("SELECT name, format, status FROM legal_status")}


PRICE_GUIDE = "https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_1.json"
PRODUCTS = "https://downloads.s3.cardmarket.com/productCatalog/productList/products_singles_1.json"


def market_avg(g, foil=False):
    """Media de venta de Cardmarket (o, si falta, la de 7 o 30 días, o la tendencia)."""
    sfx = "-foil" if foil else ""
    for k in ("avg", "avg7", "avg30", "trend"):
        v = g.get(k + sfx)
        if v:
            return v
    return None


ECB = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml"


def usd_per_eur():
    """Cambio del día del Banco Central Europeo (dólares por euro); si no responde, uno aproximado."""
    import re
    try:
        req = urllib.request.Request(ECB, headers={"User-Agent": HEADERS["User-Agent"]})
        with urllib.request.urlopen(req, timeout=30) as resp:
            m = re.search(rb"currency='USD' rate='([\d.]+)'", resp.read())
        return float(m.group(1))
    except Exception as e:  # noqa: BLE001
        print(f"Cambio del BCE no disponible ({e}): 1,10 $/€.")
        return 1.10


def base_number(num: str) -> str:
    """'1535★' -> '1535': la misma carta en otra versión (foil arcoíris, †…) lleva un símbolo detrás del número."""
    import re
    return re.sub(r"[^0-9A-Za-z-]+$", "", num or "")


assert base_number("1535★") == "1535" and base_number("12a") == "12a"


# Foils especiales: en Cardmarket son una carta aparte (y en Scryfall, su propia impresión). Nombre que se enseña.
FOIL_KINDS = {"fracturefoil": "Fracture Foil", "rainbowfoil": "Rainbow Foil", "surgefoil": "Surge Foil", "galaxyfoil": "Galaxy Foil",
              "textured": "Textured Foil", "halofoil": "Halo Foil", "confettifoil": "Confetti Foil", "doublerainbow": "Double Rainbow Foil",
              "oilslick": "Oil Slick Foil", "stepandcompleat": "Step-and-Compleat Foil", "neonink": "Neon Ink Foil", "gilded": "Gilded Foil",
              "serialized": "Serialized", "ripplefoil": "Ripple Foil", "raisedfoil": "Raised Foil", "manafoil": "Mana Foil",
              "dragonscalefoil": "Dragonscale Foil", "silverfoil": "Silver Foil", "cosmicfoil": "Cosmic Foil", "invisibleink": "Invisible Ink Foil",
              "firstplacefoil": "First Place Foil", "chocobotrackfoil": "Chocobo Track Foil", "singularityfoil": "Singularity Foil"}


def foil_kind(c: dict) -> str:
    for t in c.get("promo_types") or []:
        if t in FOIL_KINDS:
            return FOIL_KINDS[t]
        if t.endswith("foil"):  # los nuevos que vayan saliendo
            return t[:-4].replace("-", " ").title() + " Foil"
    fin = c.get("finishes") or []
    return "Etched Foil" if "etched" in fin and "foil" not in fin else ""  # grabada: su «foil» es la versión etched


assert foil_kind({"promo_types": ["fracturefoil"]}) == "Fracture Foil" and foil_kind({"finishes": ["etched"]}) == "Etched Foil"


def load_guide():
    try:
        return {x["idProduct"]: x for x in fetch_json(PRICE_GUIDE)["priceGuides"]}
    except Exception as e:  # noqa: BLE001 - sin guía, precios de Scryfall como antes
        print(f"Guía de precios de Cardmarket no disponible ({e}): se usan los de Scryfall.")
        return {}


def etched_twins(wanted, mapped, products, guide):
    """Cardmarket vende la versión grabada de una carta normal+etched como OTRO producto (Fellwar Stone SLD 708:
    687428 normal, 687472 grabada) y Scryfall solo enlaza el normal. Gemelo = mismo nombre y expansión, sin carta de
    Scryfall que lo use y con precio foil. Devuelve {id de carta: precio}; si hay 0 o varios candidatos, nada."""
    info = {p["idProduct"]: (p.get("name"), p.get("idExpansion")) for p in products}
    by = {}
    for pid, ne in info.items():
        if pid not in mapped:
            by.setdefault(ne, []).append(pid)
    out = {}
    for cid, cm in wanted:
        twins = [t for t in by.get(info.get(cm), []) if guide.get(t) and market_avg(guide[t], True)]
        if len(twins) == 1:
            out[cid] = market_avg(guide[twins[0]], True)
    return out


assert etched_twins([("c", 1)], {1, 3}, [{"idProduct": i, "name": "X", "idExpansion": 9} for i in (1, 2, 3)],
                    {2: {"avg7-foil": 21.85}, 3: {"avg-foil": 11.6}}) == {"c": 21.85}


def main(force: bool = False):
    bulk = next(b for b in fetch_json(BULK_INDEX)["data"] if b["type"] == "default_cards")
    day = bulk["updated_at"][:10]
    url = bulk["jsonl_download_uri"]

    conn = connect()
    # (se repite si faltan las legalidades de los formatos: columna nueva del 2026-11-25)
    missing_legal = conn.execute("SELECT 1 FROM cards WHERE legal IS NULL OR legal = '' LIMIT 1").fetchone()
    conn.execute("CREATE TABLE IF NOT EXISTS card_foil (card_id TEXT PRIMARY KEY, kind TEXT)")
    missing_legal = missing_legal or not conn.execute("SELECT 1 FROM card_foil LIMIT 1").fetchone()  # tabla nueva (2026-12-14): llenarla ya
    # cartas reversibles guardadas sin tipo (antes del arreglo del 2026-12-15): volver a bajar el día para completarlas
    missing_legal = missing_legal or conn.execute("SELECT 1 FROM cards WHERE type_line IS NULL LIMIT 1").fetchone()
    if not force and not missing_legal and conn.execute("SELECT 1 FROM ingests WHERE day = ?", (day,)).fetchone():
        print(f"El día {day} ya está guardado. Usa --force para repetirlo.")
        return

    before = legal_status(conn)
    now_status = {}
    guide = load_guide()
    print(f"Guía de precios de Cardmarket: {len(guide)} productos.")
    print(f"Descargando {url} ({bulk['compressed_size'] // 1_000_000} MB comprimido)...")
    cards = priced = 0
    card_batch, price_batch = [], []
    # Impresiones sin precio en euros (p. ej. Secret Lair «1535★», solo foil: Cardmarket la vende dentro del producto de la
    # normal y Scryfall no le da euros). Se estiman al final: 1) la misma carta de la colección en Cardmarket; 2) dólares.
    cm_of, no_eur, foils, etched, mapped = {}, [], [], [], set()
    rate_now = usd_per_eur()

    def flush():
        conn.executemany(
            "INSERT OR REPLACE INTO cards VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", card_batch)
        conn.executemany(
            "INSERT OR REPLACE INTO prices VALUES (?,?,?,?,?,?)", price_batch)
        card_batch.clear()
        price_batch.clear()

    req = urllib.request.Request(url, headers=HEADERS)
    with conn, urllib.request.urlopen(req, timeout=120) as resp, gzip.GzipFile(fileobj=resp) as gz:
        for line in gz:
            line = line.strip().rstrip(b",")
            if not line or line in (b"[", b"]"):
                continue
            c = json.loads(line)
            if c.get("digital") and not c.get("prices", {}).get("eur"):
                continue  # cartas solo de Arena/MTGO sin precio en papel
            cards += 1
            card_batch.append(card_row(c))
            if not c.get("digital"):
                for fmt in BAN_FORMATS:
                    st = (c.get("legalities") or {}).get(fmt)
                    if st in ("legal", "banned", "restricted"):
                        now_status[(c["name"], fmt)] = st
            p = c.get("prices", {})
            g = guide.get(c.get("cardmarket_id")) if guide else None
            eur = market_avg(g) if g and p.get("eur") else p.get("eur")  # solo donde Scryfall también tiene precio normal
            eur_foil = market_avg(g, True) if g and p.get("eur_foil") else p.get("eur_foil")
            fin = c.get("finishes") or []
            if c.get("cardmarket_id"):
                mapped.add(c["cardmarket_id"])
            if not eur_foil and "etched" in fin and "foil" not in fin:
                # normal + grabada: de momento en dólares; abajo se cambia por el producto gemelo de Cardmarket.
                # (El foil del producto normal NO vale: son 4 anuncios mal puestos, 9,25 € frente a 21,85 €.)
                eur_foil = float(p["usd_etched"]) / rate_now if p.get("usd_etched") else None
                if c.get("cardmarket_id") and "nonfoil" in fin:
                    etched.append((c["id"], c["cardmarket_id"]))
            row = (c["id"], day, cents(eur or p.get("eur")), cents(eur_foil or p.get("eur_foil")),
                   cents(p.get("usd")), cents(p.get("usd_foil")))
            fk = foil_kind(c)
            if fk:
                foils.append((c["id"], fk))
            key = (c["set"], c["name"], base_number(c.get("collector_number")))
            if c.get("cardmarket_id") and key not in cm_of:
                cm_of[key] = c["cardmarket_id"]
            if row[2] is None and row[3] is None and not c.get("digital"):
                no_eur.append((c["id"], key, c.get("finishes") or [], row[4], row[5] or cents(p.get("usd_etched"))))  # grabadas (etched): como foil
            if any(v is not None for v in row[2:]):
                priced += 1
                price_batch.append(row)
            if len(card_batch) >= 5000:
                flush()
        flush()
        if etched and guide:
            try:
                twin = etched_twins(etched, mapped, fetch_json(PRODUCTS)["products"], guide)
                conn.executemany("UPDATE prices SET eur_foil = ? WHERE card_id = ? AND day = ?",
                                 [(cents(v), cid, day) for cid, v in twin.items()])
                print(f"Grabadas con su propio producto de Cardmarket: {len(twin)} de {len(etched)}.")
            except Exception as e:  # noqa: BLE001 - sin catálogo se quedan con el precio en dólares
                print(f"Catálogo de Cardmarket no disponible ({e}).")

        conn.execute("DELETE FROM card_foil")
        conn.executemany("INSERT OR REPLACE INTO card_foil VALUES (?,?)", foils)
        print(f"Foils especiales: {len(foils)} impresiones (fracture, rainbow, etched…).")

        # Precios estimados (la app los marca con «≈»)
        conn.execute("CREATE TABLE IF NOT EXISTS price_est (card_id TEXT PRIMARY KEY, day TEXT, src TEXT)")
        rate, est = rate_now, []
        def guess(g, foil, usd_c):  # cada acabado por separado: hay cartas normal+foil con solo usd_foil
            v = market_avg(g, foil) if g else None
            return (cents(v), "cardmarket") if v else ((cents(usd_c / 100 / rate), "usd") if usd_c else (None, None))
        for cid, key, finishes, usd, usd_foil in no_eur:
            g = guide.get(cm_of.get(key)) if guide else None
            e, s1 = guess(g, False, usd) if "nonfoil" in finishes else (None, None)
            f, s2 = guess(g, True, usd_foil) if set(finishes) - {"nonfoil"} else (None, None)
            if e or f:
                est.append((cid, day, e, f, usd, usd_foil, s1 or s2))
        conn.executemany("INSERT OR REPLACE INTO prices VALUES (?,?,?,?,?,?)", [r[:6] for r in est])
        conn.executemany("INSERT OR REPLACE INTO price_est VALUES (?,?,?)", [(r[0], r[1], r[6]) for r in est])
        print(f"Precios estimados: {sum(r[6] == 'cardmarket' for r in est)} con la misma carta de Cardmarket, "
              f"{sum(r[6] == 'usd' for r in est)} desde dólares ({rate} $/€), de {len(no_eur)} sin euros.")

        # Baneos, restricciones y desbaneos en cada formato (solo si ya teníamos el estado anterior).
        if before:
            for (name, fmt), status in now_status.items():
                old, label = before.get((name, fmt)), BAN_FORMATS[fmt]
                if not old or old == status:
                    continue
                title = {"banned": f"🚫 Baneada en {label}: {name}", "restricted": f"⚠️ Restringida en {label}: {name}",
                         "legal": f"✅ Desbaneada en {label}: {name}"}.get(status)
                # si ya salió del anuncio de Wizards (ban_dates.py), no repetirlo cuando Scryfall se pone al día
                if title and not conn.execute("SELECT 1 FROM events WHERE title = ?", (title,)).fetchone():
                    add_event(conn, day, "unban" if status == "legal" else "ban", title)
        if now_status:
            conn.execute("DELETE FROM legal_status")
            conn.executemany("INSERT INTO legal_status VALUES (?,?,?)", ((n, f, s) for (n, f), s in now_status.items()))

        # Día en que se empezó a usar la media de Cardmarket: comparar con días anteriores daría avisos falsos
        conn.execute("CREATE TABLE IF NOT EXISTS price_source (k TEXT PRIMARY KEY, v TEXT)")
        if guide and not conn.execute("SELECT 1 FROM price_source WHERE k = 'price_since'").fetchone():
            conn.execute("INSERT INTO price_source VALUES ('price_since', ?)", (day,))
        conn.execute(
            "INSERT OR REPLACE INTO ingests VALUES (?,?,?,?,?)",
            (day, url, cards, priced, datetime.now(timezone.utc).isoformat(timespec="seconds")))

    print(f"Listo: {cards} cartas, {priced} con precio, día {day}.")


if __name__ == "__main__":
    main(force="--force" in sys.argv)
