"""How each item has actually done for Lillia in each build slot, against the win chance the team's gold lead gave when
it was bought (a raw win rate mostly says who was already winning). Shown beside the engine's picks, never mixed in.
Rebuild after storing more games (about 15 seconds):

    python -m item_path.evidence
"""

import json
import math
import sqlite3
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from champion_stats.rows import game_row
from data_layer import DataDragon, Store, load_settings

from .service import ACCOUNTS, CHAMPION, RANKED
from .states import match_states

PATH = Path(__file__).resolve().parent / "evidence.json"
WORKERS = 4
# P(win) = 1 / (1 + e^-(slope * lead)), lead in thousands of gold. Fitted on 1,763 stored games in January 2027.
LEAD_SLOPE, LEAD_SLOPE_PER_10_MIN = 0.3885, -0.0505


def win_chance(lead, minute):
    slope = LEAD_SLOPE + LEAD_SLOPE_PER_10_MIN * (minute - 20) / 10
    return 1 / (1 + math.exp(-slope * lead / 1000))


def purchase_minutes(timeline, participant_id):
    return {e["itemId"]: e["timestamp"] / 60000 for f in timeline["info"]["frames"] for e in f.get("events", [])
            if e["type"] == "ITEM_PURCHASED" and e.get("participantId") == participant_id}


def slot_rows(match, timeline, puuid, items):
    """[(slot, item id, won, win chance at purchase)] for one game; slot is "1".."5" or "boots"."""
    row, states = game_row(match, timeline, puuid, items), match_states(match, timeline, puuid, items)
    if not row or not states:
        return []
    pid = next(p["participantId"] for p in match["info"]["participants"] if p["puuid"] == puuid)
    bought, out = purchase_minutes(timeline, pid), []
    for slot, item in [*((str(n), i) for n, i in enumerate(row["items"][:5], 1)), ("boots", row["boots"])]:
        if item not in bought:
            continue
        minute = min(int(bought[item]), len(states["times"]) - 1)
        lead = sum((1 if p["ally"] else -1) * p["frames"][minute]["gold"] for p in states["players"])
        out.append((slot, item, row["win"], win_chance(lead, minute)))
    return out


def _work(args):
    db_path, cache_dir, jobs = args
    store, items = Store(db_path), DataDragon(cache_dir).items()
    return [(mine, *r) for match_id, puuid, mine in jobs for r in slot_rows(*store.get_match(match_id), puuid, items)]


def tally(rows):
    """{"mine" | "others": {slot: {item id: [games, wins, expected wins]}}}"""
    out = {"mine": {}, "others": {}}
    for mine, slot, item, won, chance in rows:
        cell = out["mine" if mine else "others"].setdefault(slot, {}).setdefault(str(item), [0, 0, 0])
        cell[0] += 1
        cell[1] += int(won)
        cell[2] = round(cell[2] + chance, 2)
    return out


def build(settings):
    db = sqlite3.connect(f"{Path(settings.db_path).resolve().as_uri()}?mode=ro", uri=True)
    names = {a.split("#")[0].lower() for a in ACCOUNTS}
    mine = {puuid for puuid, name in db.execute("SELECT puuid, game_name FROM accounts") if name.lower() in names}
    jobs = [(m, p, p in mine) for m, p in db.execute(
        "SELECT p.match_id, p.puuid FROM participants p JOIN matches m USING (match_id) WHERE p.champion_name = ? "
        "AND p.position = 'JUNGLE' AND m.queue_id IN (?, ?)", (CHAMPION, *RANKED))]
    db.close()
    with ProcessPoolExecutor(WORKERS) as pool:
        parts = pool.map(_work, [(settings.db_path, settings.cache_dir, jobs[i::WORKERS]) for i in range(WORKERS)])
        return {"games": {"mine": sum(j[2] for j in jobs), "others": sum(not j[2] for j in jobs)},
                **tally(r for part in parts for r in part)}


def load():
    return json.loads(PATH.read_text(encoding="utf-8"))


if __name__ == "__main__":
    result = build(load_settings())
    PATH.write_text(json.dumps(result, indent=0) + "\n", encoding="utf-8")
    print(f"Wrote {PATH} ({result['games']})")
