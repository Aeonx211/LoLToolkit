"""What each champion usually does, averaged over every stored match: damage mix, damage and crowd control per minute,
plus how much they heal. Rebuild after storing many more games (about 10 seconds):

    python -m item_path.profiles
"""

import json
import sqlite3
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from data_layer import DataDragon, load_settings
from live_advisor.healing import assess_enemy, champion_heal_kits

PATH = Path(__file__).resolve().parent / "champion_profiles.json"
QUEUES = (400, 420, 440)
WORKERS = 4
MIN_SECONDS = 900
FIELDS = ("physicalDamageDealtToChampions", "magicDamageDealtToChampions", "trueDamageDealtToChampions", "timeCCingOthers")


def _sum_matches(args):
    db_path, match_ids = args
    db = sqlite3.connect(f"{Path(db_path).resolve().as_uri()}?mode=ro", uri=True)
    sums = {}
    for match_id in match_ids:
        info = json.loads(db.execute("SELECT match_json FROM matches WHERE match_id=?", (match_id,)).fetchone()[0])["info"]
        if info.get("gameDuration", 0) < MIN_SECONDS:
            continue
        for p in info["participants"]:
            row = sums.setdefault(p["championName"], [0] * (len(FIELDS) + 2))
            for n, field in enumerate(FIELDS):
                row[n] += p.get(field, 0)
            row[-2] += info["gameDuration"] / 60
            row[-1] += 1
    return sums


def summarize(parts):
    """Merge the workers' per-champion sums into rates."""
    total = {}
    for part in parts:
        for champion, row in part.items():
            into = total.setdefault(champion, [0] * len(row))
            for n, v in enumerate(row):
                into[n] += v
    out = {}
    for champion, (physical, magic, true, cc, minutes, games) in sorted(total.items()):
        damage = (physical + magic + true) or 1
        out[champion] = {"mix": [round(physical / damage, 3), round(magic / damage, 3), round(true / damage, 3)],
                         "dpm": round(damage / minutes), "cc": round(cc / minutes, 2), "games": games}
    return out


def build(db_path, dd):
    db = sqlite3.connect(f"{Path(db_path).resolve().as_uri()}?mode=ro", uri=True)
    ids = [r[0] for r in db.execute(
        f"SELECT match_id FROM matches WHERE queue_id IN ({','.join('?' * len(QUEUES))})", QUEUES)]
    with ProcessPoolExecutor(WORKERS) as pool:
        profiles = summarize(pool.map(_sum_matches, [(str(db_path), ids[i::WORKERS]) for i in range(WORKERS)]))
    kits, champions = champion_heal_kits(dd), {c["id"]: c for c in dd.champions().values()}
    lower = {k.lower(): k for k in champions}  # match data and Data Dragon disagree on case (FiddleSticks)
    for name, profile in profiles.items():
        key = lower.get(name.lower(), name)
        profile["heal"] = assess_enemy(key, kits.get(key), {}, {})["score"]
        profile["tags"] = champions.get(key, {}).get("tags", [])
    return profiles


def load():
    return json.loads(PATH.read_text(encoding="utf-8"))


if __name__ == "__main__":
    settings = load_settings()
    result = build(settings.db_path, DataDragon(settings.cache_dir))
    PATH.write_text(json.dumps(result, indent=0) + "\n", encoding="utf-8")
    print(f"Wrote {PATH} ({len(result)} champions)")
