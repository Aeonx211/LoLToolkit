from build_sim.data import parse_item_stats
from champion_stats.backfill import backfill
from champion_stats.rows import PETS
from data_layer import BULK, DataDragon, DataLayer, ItemDB
from live_advisor.build_predict import is_legendary
from live_advisor.healing import GW_CONSIDER, GW_HIGH, ITEM_CAP, ITEM_WEIGHT, item_heal_kinds

from . import profiles
from .catalog import BOOTS, LEGENDARIES, build_catalog, item_about, item_names
from .states import match_states

ACCOUNTS = ("NotTilted#Salt", "Aeoen#NA1")
CHAMPION = "Lillia"
RANKED = (420, 440)
OBLIVION_ORB = 3916  # the page suggests it even in games where nobody bought one
ALL_GAMES = 5000  # more than Riot keeps per player, so the backfill runs to the end of their history


def attack_stats(items):
    """{item id: [attack speed, crit chance]} for every item that gives either."""
    pairs = {int(i): [d.get("stats", {}).get(k, 0) for k in ("PercentAttackSpeedMod", "FlatCritChanceMod")] for i, d in items.items()}
    return {i: p for i, p in pairs.items() if any(p)}


def static_payload(dd: DataDragon, item_db: ItemDB, games):
    """Everything the engine needs besides the games: item data and the profiles of the champions in them."""
    items, changed = item_db.items(), item_db.changes()
    known = profiles.load()
    used = {p["champion"] for g in games for p in g["players"]}
    owned = {i for g in games for p in g["players"] for f in p["frames"] for i in f["items"]}
    owned |= {*PETS, OBLIVION_ORB}
    names = item_names(items)
    finished = [int(i) for i, d in items.items() if is_legendary(d)]
    catalog = build_catalog(items)
    for i in owned & set(finished) - set(catalog):  # bought but never suggested: still count their stats
        catalog[i] = {"name": items[str(i)]["name"], "cost": items[str(i)]["gold"]["total"],
                      "stats": parse_item_stats(items[str(i)]["description"])}
    return {"version": item_db.version, "catalog": catalog, "finished": finished,
            # The engine models passives by hand, so a patch that touches one of its items needs a look.
            "patch_changes": [changed[i][0] for i in (*LEGENDARIES, *BOOTS, *PETS) if i in changed],
            "lillia": dd.champion(CHAMPION, item_db.version)["stats"],
            "names": {i: names[i] for i in owned if i in names},
            "about": {i: item_about(items[str(i)]) for i in owned | set(catalog) if str(i) in items},
            "attack": attack_stats(items),
            "profiles": {c: known[c] for c in used if c in known},
            "healing": {"consider": GW_CONSIDER, "high": GW_HIGH, "item_weight": ITEM_WEIGHT, "item_cap": ITEM_CAP,
                        "items": [int(i) for i in item_heal_kinds(dd)]}}


def load_games(layer: DataLayer, dd: DataDragon, item_db: ItemDB, riot_id, count=ALL_GAMES, match_id=None, progress=None, priority=BULK):
    """The player's ranked Lillia games (or one given match) as minute-by-minute states, newest first."""
    puuid = layer.resolve_riot_id(riot_id)
    if match_id:
        if layer.match_with_timeline(match_id, priority) is None:
            raise LookupError(f"Match {match_id} not found")
        ids = [match_id]
    else:
        ids = backfill(layer, puuid, CHAMPION, RANKED, count, progress, priority)
    item_db.refresh()
    items = item_db.items()
    games = [g for g in (match_states(*layer.store.get_match(i), puuid, items) for i in ids) if g]
    if match_id:
        if not games:
            raise LookupError(f"{riot_id} has no finished game {match_id}")
        me = next(p for p in games[0]["players"] if p["me"])
        if me["champion"] != CHAMPION:
            raise LookupError(f"{riot_id} played {me['champion']} in {match_id}; this tab only knows {CHAMPION}")
    return {"riot_id": riot_id, "games": games, **static_payload(dd, item_db, games)}
