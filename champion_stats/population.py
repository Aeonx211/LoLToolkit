"""Collect ranked solo games of Emerald+ players on one champion, to compare your own games against:

    python -m champion_stats.population Lillia --since 2026-11-18 --hours 2

One thread walks the ladder looking for players who play the champion, the other downloads their games; Riot limits the
two hosts separately, so neither slows the other. Safe to stop and rerun: it carries on where it left off.

Everything stays in data/population.db, which is gitignored. It holds other people's games, so don't commit it."""

import argparse
import hashlib
import itertools
import secrets
import sqlite3
import threading
import time
from datetime import datetime, timezone

from data_layer import DataDragon, DataLayer, RiotApiError, RiotClient, Store, load_settings

from .rows import is_remake

DIVISIONS = ("I", "II", "III", "IV")
APEX = ("CHALLENGER", "GRANDMASTER", "MASTER")
# Share of games wanted from each tier. No Challenger: it plays too differently from Emerald to learn a build from.
MIX = {"MASTER": 0.45, "DIAMOND": 0.35, "EMERALD": 0.15, "GRANDMASTER": 0.05}
SOLO = 420
GAMES_PER_PLAYER = 10  # so a few heavy players can't dominate
GIVE_UP_AFTER = 8      # matches to check before judging how often they pick the champion
MIN_PICK_RATE = 0.2    # below this, finding their games costs too many requests
RECENT_MS = 4 * 86400_000
MIN_POINTS = 20_000    # below this, almost every match checked is some other champion

SCHEMA = """
CREATE TABLE IF NOT EXISTS ladder_pages (tier TEXT, division TEXT, page INTEGER, size INTEGER, PRIMARY KEY (tier, division, page));
CREATE TABLE IF NOT EXISTS ladder_players (
    puuid TEXT PRIMARY KEY, champion TEXT NOT NULL, tier TEXT NOT NULL, points INTEGER, last_play INTEGER,
    crawled INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS focus_games (match_id TEXT PRIMARY KEY, puuid TEXT NOT NULL, tier TEXT NOT NULL, patch TEXT);
"""


class Population:
    def __init__(self, path):
        self.db = sqlite3.connect(str(path), check_same_thread=False, timeout=60)
        self.db.executescript(SCHEMA)
        self.lock = threading.RLock()

    def run(self, sql, args=()):
        with self.lock, self.db:
            return self.db.execute(sql, args).fetchall()

    def known(self, puuid):
        return bool(self.run("SELECT 1 FROM ladder_players WHERE puuid=?", (puuid,)))

    def add_player(self, puuid, champion, tier, points, last_play):
        self.run("INSERT OR REPLACE INTO ladder_players VALUES (?, ?, ?, ?, ?, 0)", (puuid, champion, tier, points, last_play))

    def next_candidate(self, champion, since_ms):
        """An uncrawled player from the tier furthest below its share of MIX: recent players of the champion first, then
        by mastery."""
        best = self.run(
            "SELECT puuid, tier, MAX(points + CASE WHEN last_play>=? THEN 1e9 ELSE 0 END) FROM ladder_players WHERE champion=? AND crawled=0 AND points>=? AND last_play>=? "
            "GROUP BY tier", (time.time() * 1000 - RECENT_MS, champion, MIN_POINTS, since_ms))
        games = self.counts()[2]
        best = [r for r in best if r[1] in MIX]
        return min(best, key=lambda r: games.get(r[1], 0) / MIX[r[1]])[:2] if best else None

    def checked(self):
        return dict(self.run("SELECT tier, COUNT(*) FROM ladder_players GROUP BY tier"))

    def finish_player(self, puuid):
        self.run("UPDATE ladder_players SET crawled=1 WHERE puuid=?", (puuid,))

    def add_game(self, match_id, puuid, tier, patch):
        self.run("INSERT OR IGNORE INTO focus_games VALUES (?, ?, ?, ?)", (match_id, puuid, tier, patch))

    def games_of(self, puuid):
        return self.run("SELECT COUNT(*) FROM focus_games WHERE puuid=?", (puuid,))[0][0]

    def counts(self):
        checked, found = self.run("SELECT COUNT(*), COALESCE(SUM(points>=?), 0) FROM ladder_players", (MIN_POINTS,))[0]
        return checked, found, dict(self.run("SELECT tier, COUNT(*) FROM focus_games GROUP BY tier"))


def tier_players(client, pop, tier):
    """Every puuid in a tier: a page of each division, then the next page, skipping pages already finished."""
    divisions = ["I"] if tier in APEX else list(DIVISIONS)
    for page in itertools.count(1):
        for division in list(divisions):
            done = pop.run("SELECT size FROM ladder_pages WHERE tier=? AND division=? AND page=?", (tier, division, page))
            size = done[0][0] if done else None
            if size is None:
                players = client.ladder_page(tier, division, page)
                yield from (p["puuid"] for p in players)
                size = len(players)
                pop.run("INSERT OR REPLACE INTO ladder_pages VALUES (?, ?, ?, ?)", (tier, division, page, size))
            if not size:
                divisions.remove(division)
        if not divisions:
            return


def discover(client, pop, champion, champion_id, stop):
    """Check players for the champion, always from the tier furthest below its share of MIX."""
    checked = {t: 0 for t in MIX} | {t: n for t, n in pop.checked().items() if t in MIX}
    ladders = {t: tier_players(client, pop, t) for t in MIX}
    while ladders and not stop():
        tier = min(ladders, key=lambda t: checked[t] / MIX[t])
        puuid = next(ladders[tier], None)
        if puuid is None:
            del ladders[tier]
        elif not pop.known(puuid):
            m = client.champion_mastery(puuid, champion_id) or {}
            pop.add_player(puuid, champion, tier, m.get("championPoints", 0), m.get("lastPlayTime", 0))
            checked[tier] += 1


def keep_game(layer, pop, champion, match_id, tier, match=None):
    """Store the match if anyone jungled the champion in it (at most one can). Returns that player's puuid or None.
    Anyone's game counts, not just the player being crawled: it's the same lobby, and it costs only the timeline."""
    cached = layer.store.get_match(match_id)
    match = cached[0] if cached else match or layer.client.match(match_id)
    if match is None:
        return None
    if not cached:
        layer.store.save_picks(match)
    player = next((p["puuid"] for p in match["info"]["participants"]
                   if p.get("championName", "").lower() == champion.lower() and p.get("teamPosition") == "JUNGLE"), None)
    if not player or is_remake(match) or pop.games_of(player) >= GAMES_PER_PLAYER:
        return player
    if not cached:
        timeline = layer.client.timeline(match_id)
        if timeline is None:
            return None
        layer.store.save_match(match, timeline)
    pop.add_game(match_id, player, tier, ".".join(match["info"].get("gameVersion", "").split(".")[:2]))
    return player


def crawl_player(layer, pop, champion, champion_id, puuid, tier, since_s, stop):
    """Go through a player's solo games until they reach GAMES_PER_PLAYER or turn out to rarely pick the champion.
    False if stopped partway."""
    played = 0
    for checked, match_id in enumerate(layer.client.match_ids(puuid, count=100, queue=SOLO, start_time=since_s)):
        if stop():
            return False
        if pop.games_of(puuid) >= GAMES_PER_PLAYER or (checked >= GIVE_UP_AFTER and played < MIN_PICK_RATE * checked):
            break
        pick = layer.store.get_pick_info(match_id, puuid)
        if pick:  # seen before, and kept then if it was worth keeping
            played += pick[0].lower() == champion.lower() and pick[1] == "JUNGLE"
            continue
        player = keep_game(layer, pop, champion, match_id, tier)
        played += player == puuid
        if player and player != puuid and not pop.known(player):
            m = layer.client.champion_mastery(player, champion_id) or {}
            pop.add_player(player, champion, tier, m.get("championPoints", 0), m.get("lastPlayTime", 0))
    return True


def revisit(layer, pop, champion, stop):
    """Collect games on the champion that were seen while checking someone else and not kept."""
    rows = pop.run(
        "SELECT k.match_id, MIN(p.tier) FROM picks k JOIN picks o USING (match_id) JOIN ladder_players p ON p.puuid = o.puuid "
        "WHERE k.champion_name = ? AND k.position = 'JUNGLE' AND k.match_id NOT IN (SELECT match_id FROM focus_games) "
        "GROUP BY k.match_id", (champion,))
    for match_id, tier in rows:
        if stop():
            return
        if tier in MIX:
            keep_game(layer, pop, champion, match_id, tier)


def crawl(layer, pop, champion, champion_id, since, stop, discovering, sleep=time.sleep):
    revisit(layer, pop, champion, stop)
    while not stop():
        candidate = pop.next_candidate(champion, since * 1000)
        if candidate is None:
            if not discovering():
                return
            sleep(2)
            continue
        if crawl_player(layer, pop, champion, champion_id, *candidate, since, stop):
            pop.finish_player(candidate[0])


def player_key(puuid, salt):
    """A stable stand-in for a player that can't be turned back into their account."""
    return hashlib.sha256((salt + puuid).encode()).hexdigest()[:10]


def load_salt(data_dir):
    path = data_dir / "population_salt"
    if not path.exists():
        path.write_text(secrets.token_hex(16), encoding="utf-8")
    return path.read_text(encoding="utf-8")


def main(argv=None):
    parser = argparse.ArgumentParser(prog="champion_stats.population", description=__doc__.split("\n\n")[0])
    parser.add_argument("champion")
    parser.add_argument("--since", required=True, help="first day to count, e.g. the previous patch's start (YYYY-MM-DD)")
    parser.add_argument("--hours", type=float, default=2)
    args = parser.parse_args(argv)
    settings = load_settings()
    champions = DataDragon(settings.cache_dir).champions()
    champion = next(c for c in champions.values() if c["id"].lower() == args.champion.lower())
    since = int(datetime.strptime(args.since, "%Y-%m-%d").replace(tzinfo=timezone.utc).timestamp())
    path = settings.db_path.with_name("population.db")
    layer, pop = DataLayer(RiotClient(settings.api_key, settings.platform, settings.region, bulk_reserve=0.05), Store(path)), Population(path)
    end, failed = time.monotonic() + args.hours * 3600, threading.Event()
    stop = lambda: failed.is_set() or time.monotonic() >= end

    def guard(work):
        try:
            work()
        except RiotApiError as e:  # an expired key or an outage: stop both threads, keep what's stored
            print(f"Stopped: {e}", flush=True)
            failed.set()

    finder = threading.Thread(target=guard, args=(lambda: discover(layer.client, pop, champion["id"], champion["key"], stop),))
    getter = threading.Thread(target=guard, args=(lambda: crawl(layer, pop, champion["id"], champion["key"], since, stop, finder.is_alive),))
    finder.start()
    getter.start()

    def report():
        checked, found, games = pop.counts()
        print(f"{datetime.now():%H:%M} checked {checked} players, {found} play {champion['name']}, {sum(games.values())} games "
              f"{games}", flush=True)
    while getter.is_alive():
        getter.join(60)
        report()


if __name__ == "__main__":
    main()
