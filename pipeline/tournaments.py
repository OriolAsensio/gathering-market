"""Mazos ganadores de los últimos torneos de Pauper (MTGTop8) y los torneos destacados, con su top 8 completo
(jugador y lista): el Super Pauper de inGenio BCN Games (Barcelona) y el Paupergeddon (Lucca, Italia).

De cada torneo nuevo se guardan los puestos y nombres; las listas se bajan solo de lo que se enseña
(el ganador de cada torneo y el top 8 del destacado). MTGTop8 pide 5 s entre peticiones: se reutiliza
pauper_meta.get. Los torneos ya guardados no se vuelven a pedir.
"""
import re
import urllib.parse

from db import add_event, connect
from pauper_meta import get, parse_list

# Torneos destacados: número que se guarda en "featured", cómo se reconocen (nombre @ tienda) y qué buscar en MTGTop8
# (el buscador devuelve pocos resultados por búsqueda: "Paupergeddon" solo da los clasificatorios, "Main Event" da el principal).
FEATURED = [
    (1, lambda name, place: bool(re.search(r"super", name, re.I) and re.search(r"ingenio|bcn", name + " " + place, re.I)), ["Edición Super"], "PAU"),
    (2, lambda name, place: is_paupergeddon(name), ["Main Event", "Paupergeddon"], "PAU"),
    (3, lambda name, place: bool(re.search(r"ll?iga catalana", name, re.I)), ["Lliga Catalana", "Liga Catalana", "Catalana"], "LE"),
]
# Clasificatorios y torneos paralelos del Paupergeddon: no son el principal
PG_SIDE = re.compile(r"trial|qualif|road to|tappa|step|series|weekly|league|lega|last chance|lcq|ptq|side|grinder|warm[- ]?up|super sunday|team|2hg|sealed|draft", re.I)


def is_paupergeddon(name):
    """El principal del Paupergeddon (Lucca): «… Main Event» o, sin eso, un Paupergeddon que no es clasificatorio ni paralelo."""
    return bool(re.search(r"paupergeddon", name, re.I) and (re.search(r"main event", name, re.I) or not PG_SIDE.search(name)))


# Torneos de todos los formatos (código de MTGTop8 → código de la app) y cuántos recientes se miran de cada uno
FORMATS = [("PAU", "PAU"), ("ST", "ST"), ("MO", "MO"), ("PI", "PI"), ("LE", "LE"), ("VI", "VI"), ("PREM", "PREM"), ("PEA", "PEA"),
           ("EDH", "DC"), ("cEDH", "cEDH"), ("HIGH", "HIGH"), ("CHL", "CHL"), ("EXP", "EXP"), ("HI", "HI")]
RECENT_OTHER = 60       # (todos los de las páginas que se leen)
PAGES = 3               # páginas de torneos de MTGTop8 por formato (~15 torneos cada una)
NEW_PER_RUN = 4         # torneos nuevos por formato y vuelta (cada uno son 5 s + sus listas): el resto, en las siguientes
TOP_LISTS = 8           # listas que se bajan de cada torneo (las del top 8)
LIST_BUDGET = 16        # listas nuevas por formato y vuelta (también las que faltan de torneos ya guardados)
# Ediciones del Super Pauper (inGenio BCN) encontradas en MTGTop8 (2026-11-27). El buscador de MTGTop8 devuelve muy pocos
# resultados por búsqueda, así que se guardan aquí y cada día solo se buscan las siguientes ediciones ("46º Edición"…).
KNOWN_SUPER = {56993: "Super Pauper BCN 16 Edition @ Ingenio BCN Games (Barcelona)", 73163: "30ª Edición Superpauper @ Ingeniobcn (Barcelona)",
               74448: "31ª Edición Super Pauper @ Ingeniobcn (Barcelona)", 75379: "32ª Edición Super Pauper @ inGenio (Barcelona)",
               77256: "33ª Edición Super Ingenio @ Ingeniobcn (Barcelona)", 78239: "34ª Edición Super Pauper Ingenio @ inGenio (Barcelona)",
               79570: "35º Edición Super Ingenio @ inGenio (Barcelona)", 80905: "36º Edición Super Ingenio @ Ingeniobcn (Barcelona)",
               82290: "37º Edición Super Pauper Ingenio @ inGenio (Barcelona)", 84236: "38º Edición Super Ingenio @ Ingeniobcn (Barcelona)",
               85318: "39º Edición Super @ inGenio (Barcelona)", 86431: "40º Edición Super @ Ingeniobcn (Barcelona)",
               88830: "41ª Edición Super Event @ Ingeniobcn (Barcelona)", 90254: "42º Edición Super PauperBlast @ Ingeniobcn (Barcelona)",
               90850: "43º Edición Super Ingenio @ Ingeniobcn (Barcelona)", 94308: "45º Edición Super @ inGenio BCN Games (Barcelona)"}
RECENT = 12          # torneos recientes que se miran
FEATURED_TOP = 16    # listas que se bajan de cada destacado (todo el top 16 que se publica)
SCHEMA = """
CREATE TABLE IF NOT EXISTS tournaments (id INTEGER PRIMARY KEY, format TEXT, name TEXT, place TEXT, date TEXT, featured INTEGER, players INTEGER);
CREATE TABLE IF NOT EXISTS tournament_decks (event_id INTEGER, rank TEXT, deck_id INTEGER, archetype TEXT, player TEXT, PRIMARY KEY (event_id, deck_id));
"""
EVENT_RE = re.compile(r"<a href=event\?e=(\d+)&f=(\w+)>([^<]+)</a> @ <a class=und [^>]*>([^<]+)</a>.*?class=S12>(\d\d)/(\d\d)/(\d\d)<", re.S)
ROW_RE = re.compile(r"<div[^>]*>\s*<div[^>]*class=S\d+[^>]*>([^<]{1,8})</div>.{0,400}?href=\?e=(\d+)&d=(\d+)&f=\w+>([^<]+)</a>"
                    r".{0,400}?player[^>]*>([^<]+)</a>", re.S)
PLAYERS_RE = re.compile(r"(\d+) players")
# Torneos grandes de los que se avisa en "Baneos y eventos" (además de los destacados)
BIG_RE = re.compile(r"\bRCQ\b|Regional Championship|World Championship|Pro Tour|Showcase|Grand Prix|Eternal Weekend", re.I)


def is_featured(name, place, fmt="PAU"):
    """0 si no es destacado; si lo es, su número (1 Super Pauper, 2 Paupergeddon, 3 Lliga Catalana de Legacy)."""
    return next((n for n, match, _, f in FEATURED if f == fmt and match(name, place)), 0)


def save_list(conn, deck_id, archetype, player, event, rank, day):
    if conn.execute("SELECT 1 FROM deck_cards WHERE deck_id = ? LIMIT 1", (deck_id,)).fetchone():
        return
    cards = parse_list(get(f"mtgo?d={deck_id}"))
    with conn:
        conn.execute("INSERT OR IGNORE INTO decks VALUES (?,?,?,?,?,?,?,?)", (deck_id, None, archetype, archetype, player, event, rank, day))
        conn.executemany("INSERT OR REPLACE INTO deck_cards VALUES (?,?,?,?)", [(deck_id, n, q, s) for n, q, s in cards])


def main():
    for fmt, code in FORMATS:
        try:
            scrape(fmt, code)
        except Exception as e:  # noqa: BLE001 - un formato que falla no para los demás
            print(f"Torneos {fmt}: no se ha podido leer ({e})")


def scrape(fmt="PAU", code="PAU"):
    conn = connect()
    conn.executescript(SCHEMA)
    recent = RECENT_OTHER
    html = get(f"format?f={fmt}")
    # Más páginas de torneos (más antiguos): ?f=LE&meta=34&cp=2…
    mm = re.search(rf"\?f={fmt}&meta=(\d+)&cp=", html)
    if mm:
        for cp in range(2, PAGES + 1):
            try:
                html += get(f"format?f={fmt}&meta={mm.group(1)}&cp={cp}")
            except Exception:  # noqa: BLE001
                break
    seen, events = set(), []
    for m in EVENT_RE.finditer(html):
        eid = int(m.group(1))
        if m.group(2) == fmt and eid not in seen:
            seen.add(eid)
            events.append((eid, m.group(3).strip(), m.group(4).strip(), f"20{m.group(7)}-{m.group(6)}-{m.group(5)}"))
    # Ediciones del destacado (también las que ya no salen en la portada)
    found = set()
    if fmt == "PAU":
        found |= {(str(k), v) for k, v in KNOWN_SUPER.items()}
    # siguientes ediciones del Super Pauper: a partir del número más alto que tenemos
    names = list(KNOWN_SUPER.values()) + [r[0] for r in conn.execute("SELECT name FROM tournaments WHERE featured = 1")]
    last = max([int(m.group(1)) for n in names for m in [re.match(r"(\d+)", n)] if m] or [45])
    super_q = [f"{n}{o} Edición" for n in range(last + 1, last + 3) for o in ("º", "ª")]
    for n, _, searches, ffmt in FEATURED:
        if ffmt != fmt:
            continue
        for q in searches + (super_q if n == 1 else []):
            found |= set(re.findall(r"<a href=event\?e=(\d+)[^>]*>([^<]*@[^<]*)</a>",
                                    get(f"search?format={fmt}&event_titre=" + urllib.parse.quote(q.encode("cp1252")))))
    for eid, title in sorted(found):
        name, _, place = title.partition(" @ ")
        if int(eid) not in seen and is_featured(name, place, fmt):
            seen.add(int(eid))
            events.append((int(eid), name.strip(), place.strip(), None))
    new = lists_left = 0
    lists_left = LIST_BUDGET
    for eid, name, place, day in events[:recent] + [e for e in events[recent:] if is_featured(e[1], e[2], fmt)]:
        featured = is_featured(name, place, fmt)
        stored = conn.execute("SELECT featured, date, players FROM tournaments WHERE id = ?", (eid,)).fetchone()
        if stored and featured and not stored[0]:
            with conn:
                conn.execute("UPDATE tournaments SET featured = ? WHERE id = ?", (featured, eid))
            top = conn.execute("SELECT rank, deck_id, archetype, player FROM tournament_decks WHERE event_id = ? ORDER BY rowid", (eid,)).fetchall()
            if top:
                rank1 = next((r for r in top if r[0] == "1"), top[0])
                with conn:
                    add_event(conn, stored[1], "event", f"🏆 {name}: gana {rank1[2]}",
                              f"{rank1[3]} gana {name} ({place}){f' con {stored[2]} jugadores' if stored[2] else ''}. Mira el top 8 en Mazos → Torneos.")
        if not stored:
            if new >= NEW_PER_RUN and not featured:
                continue  # en la próxima vuelta
            page = get(f"event?e={eid}&f={fmt}")
            rows = [(r.group(1).strip(), int(r.group(3)), r.group(4).strip(), r.group(5).strip())
                    for r in ROW_RE.finditer(page) if int(r.group(2)) == eid]
            players = PLAYERS_RE.search(page)
            if not day:  # del buscador no sale la fecha: la primera de la página del torneo
                d = re.search(r"(\d\d)/(\d\d)/(\d\d)", page)
                day = f"20{d.group(3)}-{d.group(2)}-{d.group(1)}" if d else None
            with conn:
                conn.execute("INSERT INTO tournaments VALUES (?,?,?,?,?,?,?)",
                             (eid, code, name, place, day, featured, int(players.group(1)) if players else None))
                conn.executemany("INSERT OR IGNORE INTO tournament_decks VALUES (?,?,?,?,?)", [(eid, *r) for r in rows])
            new += 1
            if (featured or BIG_RE.search(name) or is_paupergeddon(name)) and rows:
                rank1 = next((r for r in rows if r[0] == "1"), rows[0])
                with conn:
                    add_event(conn, day, "event", f"🏆 {name}: gana {rank1[2]}",
                              f"{rank1[3]} gana {name} ({place}){f' con {players.group(1)} jugadores' if players else ''}. Mira el top 8 en Mazos → Torneos.")
        day = day or conn.execute("SELECT date FROM tournaments WHERE id = ?", (eid,)).fetchone()[0]
        rows = conn.execute("SELECT rank, deck_id, archetype, player FROM tournament_decks WHERE event_id = ? ORDER BY rowid",
                            (eid,)).fetchall()
        for rank, deck_id, arch, player in rows[:FEATURED_TOP if featured else TOP_LISTS]:
            if conn.execute("SELECT 1 FROM deck_cards WHERE deck_id = ? LIMIT 1", (deck_id,)).fetchone():
                continue
            if lists_left <= 0 and not (featured or rank == "1"):
                continue
            save_list(conn, deck_id, arch, player, f"{name} @ {place}", rank, day)
            lists_left -= 1
    print(f"Torneos {fmt}: {new} nuevos ({len(events)} en la lista de MTGTop8).")


if __name__ == "__main__":
    main()
