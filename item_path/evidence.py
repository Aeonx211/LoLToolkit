"""How each item has actually done for Lillia in each build slot, against the win chance the team's gold lead gave when
it was bought (a raw win rate mostly says who was already winning). Shown beside the engine's picks, never mixed in.
Rebuild after storing more games (about 15 seconds):

    python -m item_path.evidence

Games collected by champion_stats.population become a third group, "high" (Emerald and above). Those are other people's
games, so that part is written to data/ and not committed.
"""

import json
import math
import os
import sqlite3
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from champion_stats.population import MIX
from champion_stats.rows import game_row
from data_layer import DataDragon, Store, load_settings
from data_layer.config import ROOT

from .catalog import LEGENDARIES
from .profiles import load as load_profiles
from .service import ACCOUNTS, CHAMPION, OBLIVION_ORB, RANKED
from .states import match_states

PATH = Path(__file__).resolve().parent / "evidence.json"
WORKERS = 4
FULL_ITEM = 2800  # the same number as JUDGEMENT.fullItem in item_engine.js
# An unfinished item counts when its parts are worth this much and beat the next best guess by this much: on high-rank
# purchases from the third on, such a guess made 1 or 3 minutes early named the right item about 91% of the time.
PARTS_MIN, PARTS_LEAD = 800, 300
PROFILE_DAMAGE = 4000  # the same number as JUDGEMENT.profileDamage in item_engine.js
# P(win) = 1 / (1 + e^-(slope * lead)), lead in thousands of gold. Fitted on 1,763 stored games in January 2027.
LEAD_SLOPE, LEAD_SLOPE_PER_10_MIN = 0.3885, -0.0505


def win_chance(lead, minute):
    slope = LEAD_SLOPE + LEAD_SLOPE_PER_10_MIN * (minute - 20) / 10
    return 1 / (1 + math.exp(-slope * lead / 1000))


def purchase_minutes(timeline, participant_id):
    return {e["itemId"]: e["timestamp"] / 60000 for f in timeline["info"]["frames"] for e in f.get("events", [])
            if e["type"] == "ITEM_PURCHASED" and e.get("participantId") == participant_id}


def boots_order(slots, boots, bought, saved=lambda ms: 0):
    """[(slot, item id)] for what was finished next while she had no finished boots: "boots@2" means boots came next when
    the second item was still open, "bare@2" that the second item came first. After the first item a "+" marks shopping with a full item's worth of gold and parts.
    saved: minute -> that worth."""
    items = [(bought[i], n, i) for n, i in slots if i in bought]
    if boots and boots not in bought:
        return []  # no purchase time for them, so the order is unknown
    when = bought[boots] if boots else float("inf")
    rich = lambda n, t: "+" if int(n) > 1 and saved(t) >= FULL_ITEM else ""
    out = [(f"bare@{n}{rich(n, t)}", i) for t, n, i in items if t < when]
    after = sum(t < when for t, _, _ in items) + 1
    return out + ([(f"boots@{after}{rich(after, when)}", boots)] if boots else [])


def _parts_value(items, item_id, bag):
    """Gold of item_id already in bag, as the item itself or its parts. Takes what it uses out of bag."""
    if item_id in bag:
        bag.remove(item_id)
        return items[str(item_id)]["gold"]["total"]
    return sum(_parts_value(items, int(c), bag) for c in items.get(str(item_id), {}).get("from", []))


def unfinished(held, owned, items):
    """The one item the parts in held clearly lead to, or None. Oblivion Orb is left out: it is often kept as it is."""
    parts = [i for i in held if i not in owned and i != OBLIVION_ORB and items.get(str(i), {}).get("into")]
    worth = sorted(((sum(_parts_value(items, int(c), bag) for c in items[str(i)].get("from", [])), i)
                    for i in LEGENDARIES if i not in owned and str(i) in items for bag in [list(parts)]), reverse=True)
    if not worth or worth[0][0] < PARTS_MIN or len(worth) > 1 and worth[0][0] - worth[1][0] < PARTS_LEAD:
        return None
    return worth[0][1]


def magic_share(players, minute, profiles):
    """The magic part of the enemy team's damage at that minute, as magicShare in item_engine.js works it out."""
    magic = total = 0
    for p in players:
        if not p["ally"]:
            dealt = p["frames"][minute]["dmg"]
            magic += PROFILE_DAMAGE * profiles.get(p["champion"], {"mix": [0.5, 0.5, 0]})["mix"][1] + dealt[1]
            total += PROFILE_DAMAGE + sum(dealt)
    return magic / total if total else 0.5


def slot_rows(match, timeline, puuid, items, profiles=None):
    """[(slot, item id, won, win chance at purchase)] for one game; slot is "1".."5", "boots", "pet", one of boots_order's,
    "parts@N" for an unfinished Nth item, or with profiles "boots|55" for boots bought against about 55% magic damage."""
    row, states = game_row(match, timeline, puuid, items), match_states(match, timeline, puuid, items)
    if not row or not states:
        return []
    pid = next(p["participantId"] for p in match["info"]["participants"] if p["puuid"] == puuid)
    bought, out = purchase_minutes(timeline, pid), []
    mine = next(p for p in states["players"] if p["me"])["frames"]
    saved = lambda t: mine[min(int(t), len(mine) - 1)]["saved"]
    slots = [(str(n), i) for n, i in enumerate(row["items"][:5], 1)]
    for slot, item in [*slots, ("boots", row["boots"]), ("pet", row["pet"]), *boots_order(slots, row["boots"], bought, saved)]:
        if item not in bought:
            continue
        minute = min(int(bought[item]), len(states["times"]) - 1)
        lead = sum((1 if p["ally"] else -1) * p["frames"][minute]["gold"] for p in states["players"])
        out.append((slot, item, row["win"], win_chance(lead, minute)))
        if slot == "boots" and profiles is not None:
            out.append((f"boots|{5 * round(20 * magic_share(states['players'], minute, profiles))}", item, row["win"], 0))
    going_for = unfinished(mine[-1]["items"], row["items"], items) if len(row["items"]) < 5 else None
    if going_for:  # the game ended first, so this says what she was buying, not how it did
        out.append((f"parts@{len(row['items']) + 1}", going_for, row["win"], 0))
    return out


def _work(args):
    db_path, cache_dir, jobs = args
    store, items, profiles = Store(db_path), DataDragon(cache_dir).items(), load_profiles()
    return [(group, *r) for match_id, puuid, group in jobs for r in slot_rows(*store.get_match(match_id), puuid, items, profiles if group == "high" else None)
            if group == "high" or not r[0].startswith("parts@")]  # only the high-rank bar uses those


def tally(rows):
    """{group: {slot: {item id: [games, wins, expected wins]}}}"""
    out = {}
    for group, slot, item, won, chance in rows:
        cell = out.setdefault(group, {}).setdefault(slot, {}).setdefault(str(item), [0, 0, 0])
        cell[0] += 1
        cell[1] += int(won)
        cell[2] = round(cell[2] + chance, 2)
    return out


def _tally_games(db_path, cache_dir, jobs):
    with ProcessPoolExecutor(WORKERS) as pool:
        parts = pool.map(_work, [(db_path, cache_dir, jobs[i::WORKERS]) for i in range(WORKERS)])
        return tally(r for part in parts for r in part)


def _open(path):
    return sqlite3.connect(f"{Path(path).resolve().as_uri()}?mode=ro", uri=True)


def _mine(settings):
    db = _open(settings.db_path)
    names = {a.split("#")[0].lower() for a in ACCOUNTS}
    mine = {puuid for puuid, name in db.execute("SELECT puuid, game_name FROM accounts") if name.lower() in names}
    db.close()
    return mine


def build(settings):
    db, mine = _open(settings.db_path), _mine(settings)
    jobs = [(m, p, "mine" if p in mine else "others") for m, p in db.execute(
        "SELECT p.match_id, p.puuid FROM participants p JOIN matches m USING (match_id) WHERE p.champion_name = ? "
        "AND p.position = 'JUNGLE' AND m.queue_id IN (?, ?)", (CHAMPION, *RANKED))]
    db.close()
    return {"games": {g: sum(j[2] == g for j in jobs) for g in ("mine", "others")},
            **_tally_games(settings.db_path, settings.cache_dir, jobs)}


def build_high(settings, path):
    db, mine = _open(path), _mine(settings)
    games = [r for r in db.execute("SELECT match_id, puuid, tier FROM focus_games") if r[1] not in mine and r[2] in MIX]
    jobs = [(m, p, "high") for m, p, _ in games]
    db.close()
    return {"games": {"high": len(jobs)}, "players": len({j[1] for j in jobs}),
            "tiers": {t: sum(g[2] == t for g in games) for t in MIX},
            **_tally_games(path, settings.cache_dir, jobs)}


def high_path():
    return Path(os.environ.get("TOOLKIT_DATA_DIR", ROOT / "data")) / "high_elo_evidence.json"


def load():
    evidence = json.loads(PATH.read_text(encoding="utf-8"))
    if high_path().exists():
        high = json.loads(high_path().read_text(encoding="utf-8"))
        evidence["games"].update(high["games"])
        evidence.update(high=high.get("high", {}), high_players=high["players"], high_tiers=high["tiers"])
    return evidence


def main():
    settings = load_settings()
    jobs = [(PATH, lambda: build(settings))]
    population = settings.db_path.with_name("population.db")
    if population.exists():
        jobs.append((high_path(), lambda: build_high(settings, population)))
    for path, work in jobs:
        result = work()
        path.write_text(json.dumps(result, indent=0) + "\n", encoding="utf-8")
        print(f"Wrote {path} ({result['games']})")


if __name__ == "__main__":
    main()
