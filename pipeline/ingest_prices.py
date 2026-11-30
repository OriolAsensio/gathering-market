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
        c["id"], c.get("oracle_id"), c["name"], c["set"], c.get("set_name"),
        c.get("collector_number"), c.get("rarity"), c.get("type_line"), oracle_text,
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


def market_avg(g, foil=False):
    """Media de venta de Cardmarket (o, si falta, la de 7 o 30 días, o la tendencia)."""
    sfx = "-foil" if foil else ""
    for k in ("avg", "avg7", "avg30", "trend"):
        v = g.get(k + sfx)
        if v:
            return v
    return None


def load_guide():
    try:
        return {x["idProduct"]: x for x in fetch_json(PRICE_GUIDE)["priceGuides"]}
    except Exception as e:  # noqa: BLE001 - sin guía, precios de Scryfall como antes
        print(f"Guía de precios de Cardmarket no disponible ({e}): se usan los de Scryfall.")
        return {}


def main(force: bool = False):
    bulk = next(b for b in fetch_json(BULK_INDEX)["data"] if b["type"] == "default_cards")
    day = bulk["updated_at"][:10]
    url = bulk["jsonl_download_uri"]

    conn = connect()
    # (se repite si faltan las legalidades de los formatos: columna nueva del 2026-11-25)
    missing_legal = conn.execute("SELECT 1 FROM cards WHERE legal IS NULL OR legal = '' LIMIT 1").fetchone()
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
            row = (c["id"], day, cents(eur or p.get("eur")), cents(eur_foil or p.get("eur_foil")),
                   cents(p.get("usd")), cents(p.get("usd_foil")))
            if any(v is not None for v in row[2:]):
                priced += 1
                price_batch.append(row)
            if len(card_batch) >= 5000:
                flush()
        flush()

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
