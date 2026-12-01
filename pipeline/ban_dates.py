"""Fecha del próximo anuncio de baneos (Banned and Restricted) de Wizards, para avisar antes.

Cada anuncio oficial termina con "the next banned and restricted announcement will be on <fecha>".
Se guarda esa fecha; cuando llega, se lee el anuncio de ese día (su dirección sigue siempre el mismo
patrón) y de ahí sale la siguiente. Las cartas baneadas las detecta ingest_prices.py con Scryfall.
Avisos: al conocer la fecha, 3 días antes y el mismo día.
Además, el día del anuncio (y los 3 siguientes) se leen los cambios del propio anuncio de Wizards («X is banned» por formato)
y se publican al momento, sin esperar a que Scryfall actualice la legalidad (tarda días).
"""
import html as htmlmod
import re
import urllib.request
from datetime import date, datetime, timedelta

from db import add_event, connect

URL = "https://magic.wizards.com/en/news/announcements/banned-and-restricted-{}"
SEED = "october-12-2026"  # último anuncio conocido al escribir esto
UA = {"User-Agent": "gathering-market-pipeline"}
NEXT = re.compile(r"next banned and restricted announcement will be (?:on )?(?:\w+day, )?([A-Z][a-z]+ \d{1,2}, \d{4})")
MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"]


def slug(d: date):
    return f"{d.strftime('%B').lower()}-{d.day}-{d.year}"


FORMATS_ES = {"Standard": "Estándar", "Pioneer": "Pioneer", "Modern": "Modern", "Legacy": "Legacy", "Vintage": "Vintage", "Pauper": "Pauper",
              "Commander": "Commander", "Historic": "Historic", "Timeless": "Timeless", "Explorer": "Explorer", "Alchemy": "Alchemy",
              "Brawl": "Brawl", "Competitive Brawl": "Brawl competitivo", "Premodern": "Premodern"}
CHANGE = re.compile(r"^is (banned as a commander|banned|unbanned|restricted|unrestricted|rebalanced)\.?$")


def changes_from(page_slug):
    """Cambios del anuncio: [(formato, carta, banned|unbanned|restricted|unrestricted|banned as a commander)]."""
    try:
        with urllib.request.urlopen(urllib.request.Request(URL.format(page_slug), headers=UA), timeout=30) as r:
            page = r.read().decode("utf-8", "replace")
    except Exception:
        return []
    text = re.sub(r"<script[\s\S]*?</script>|<style[\s\S]*?</style>", "", page)
    lines = [l.strip() for l in htmlmod.unescape(re.sub(r"<[^>]+>", "\n", text)).split("\n") if l.strip()]
    if "Changes effective" not in " ".join(lines):
        return []
    start = next((i for i, l in enumerate(lines) if re.match(r"^(Standard|Pioneer|Modern)$", l)), None)
    if start is None:
        return []
    out, fmt = [], None
    for i in range(start, len(lines)):
        l = lines[i]
        if l.startswith("Changes effective"):
            break
        if l in FORMATS_ES:
            fmt = l
            continue
        m = CHANGE.match(l)
        if m and fmt and i > 0 and lines[i - 1] not in FORMATS_ES and m.group(1) != "rebalanced":
            out.append((fmt, lines[i - 1], m.group(1)))
    return out


def next_date_from(page_slug):
    try:
        with urllib.request.urlopen(urllib.request.Request(URL.format(page_slug), headers=UA), timeout=30) as r:
            html = r.read().decode("utf-8", "replace")
    except Exception:
        return None
    m = NEXT.search(html)
    return datetime.strptime(m.group(1), "%B %d, %Y").date() if m else None


def main():
    conn = connect()
    conn.execute("CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT)")
    row = conn.execute("SELECT value FROM kv WHERE key = 'next_bans'").fetchone()
    nxt = date.fromisoformat(row[0]) if row else None
    today = date.today()
    if not nxt:
        nxt = next_date_from(SEED)
    elif nxt <= today:  # ya ha salido (o sale hoy): el anuncio de ese día dice el siguiente
        later = next_date_from(slug(nxt))
        if later and later > nxt:
            nxt = later
    if not nxt:
        print("Baneos: no he encontrado la fecha del próximo anuncio.")
        return
    when = f"{nxt.day} de {MESES[nxt.month - 1]} de {nxt.year}"
    with conn:
        conn.execute("INSERT OR REPLACE INTO kv VALUES ('next_bans', ?)", (nxt.isoformat(),))
        if nxt >= today and (not row or row[0] != nxt.isoformat()):  # fecha nueva: avisar una vez
            add_event(conn, today.isoformat(), "bans",
                      f"📅 Próximo anuncio de baneos: {when}", "Wizards anuncia ese día los baneos de todos los formatos (Estándar, Pioneer, Modern, Legacy, Vintage, Pauper y Commander).")
        title = "📅 Hoy hay anuncio de baneos" if nxt == today else f"📅 Anuncio de baneos el {when}"
        recent = conn.execute("SELECT 1 FROM events WHERE title = ? AND day >= ?", (title, (today - timedelta(days=7)).isoformat())).fetchone()
        if timedelta(0) <= nxt - today <= timedelta(days=3) and not recent:  # una vez, no cada día de los tres anteriores
            add_event(conn, today.isoformat(), "bans", title, "Las cartas baneadas aparecerán aquí en cuanto Scryfall las actualice.")
        # El anuncio ya publicado (hoy o hace poco): sus cambios, al momento
        last = date.fromisoformat(row[0]) if row else None
        for d in {x for x in (last, nxt) if x and timedelta(0) <= today - x <= timedelta(days=3)}:
            n = 0
            for fmt, card, what in changes_from(slug(d)):
                f = FORMATS_ES.get(fmt, fmt)
                title = {"banned": f"🚫 Baneada en {f}: {card}", "banned as a commander": f"🚫 Baneada como comandante en {f}: {card}",
                         "restricted": f"⚠️ Restringida en {f}: {card}", "unbanned": f"✅ Desbaneada en {f}: {card}",
                         "unrestricted": f"✅ Ya no está restringida en {f}: {card}"}[what]
                if not conn.execute("SELECT 1 FROM events WHERE title = ?", (title,)).fetchone():
                    add_event(conn, today.isoformat(), "ban", title, f"Anuncio de Wizards del {d.day} de {MESES[d.month - 1]} de {d.year}.")
                    n += 1
            print(f"Baneos: {n} cambios nuevos del anuncio del {d}.")
    print(f"Baneos: próximo anuncio el {nxt}.")


if __name__ == "__main__":
    main()
