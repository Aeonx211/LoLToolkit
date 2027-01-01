import copy
import json
import tempfile
import time
import unittest
from pathlib import Path

from champion_stats.population import GAMES_PER_PLAYER, GIVE_UP_AFTER, MIX, Population, crawl, discover
from data_layer import DataLayer, RiotClient, Store

from .fixtures import build_match

NEVER = lambda: False


class FakeClient:
    """Two Diamond players (one plays Lillia) and one Emerald who plays her more."""

    LADDER = {("DIAMOND", "I", 1): ["d1", "d2"], ("EMERALD", "IV", 1): ["e1"]}
    MASTERY = {"d1": (50_000, 2_000_000), "e1": (900_000, 2_000_000)}

    def __init__(self, champion="Lillia", role="JUNGLE", games=3):
        self.champion, self.role, self.games, self.calls = champion, role, games, []

    def ladder_page(self, tier, division="I", page=1):
        self.calls.append(("ladder", tier, division, page))
        return [{"puuid": p} for p in self.LADDER.get((tier, division, page), [])]

    def champion_mastery(self, puuid, champion_id):
        self.calls.append(("mastery", puuid))
        m = self.MASTERY.get(puuid)
        return m and {"championPoints": m[0], "lastPlayTime": m[1]}

    def match_ids(self, puuid, **kw):
        return [f"NA1_{puuid}_{n}" for n in range(self.games)]

    def match(self, match_id):
        self.calls.append(("match", match_id))
        match = copy.deepcopy(build_match(match_id=match_id)[0])
        p = match["info"]["participants"][1]
        p.update(puuid=match_id.split("_")[1], championName=self.champion, teamPosition=self.role)
        match["info"]["gameVersion"] = "16.24.1.2"
        return match

    def timeline(self, match_id):
        self.calls.append(("timeline", match_id))
        return build_match(match_id=match_id)[1]


class PopulationTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = Path(self.dir.name) / "population.db"
        self.pop = Population(self.path)
        self.store = Store(self.path)

    def tearDown(self):
        self.pop.db.close()
        self.store.close()
        self.dir.cleanup()

    def go(self, client, since=1000):
        discover(client, self.pop, "Lillia", 876, NEVER)
        crawl(DataLayer(client, self.store), self.pop, "Lillia", 876, since, NEVER, NEVER)
        return self.pop.run("SELECT puuid, tier, patch, COUNT(*) FROM focus_games GROUP BY puuid ORDER BY puuid")

    def test_keeps_only_players_of_the_champion_with_their_tier(self):
        self.assertEqual(self.go(FakeClient()), [("d1", "DIAMOND", "16.24", 3), ("e1", "EMERALD", "16.24", 3)])

    def test_rerun_repeats_no_mastery_checks_or_downloads(self):
        self.go(FakeClient())
        again = FakeClient()
        self.go(again)
        self.assertFalse([c for c in again.calls if c[0] != "ladder"])

    def test_one_match_and_one_timeline_request_per_game(self):
        client = FakeClient()
        self.go(client)
        self.assertEqual(sum(c[0] == "match" for c in client.calls), 6)
        self.assertEqual(sum(c[0] == "timeline" for c in client.calls), 6)

    def test_caps_games_per_player_and_gives_up_on_other_champions(self):
        self.assertEqual([r[3] for r in self.go(FakeClient(games=40))], [GAMES_PER_PLAYER] * 2)

    def test_other_champion_or_role_costs_no_timelines(self):
        for client in (FakeClient(champion="Ahri", games=40), FakeClient(role="TOP", games=40)):
            self.pop.run("DELETE FROM ladder_players"); self.pop.run("DELETE FROM ladder_pages"); self.pop.run("DELETE FROM picks")
            self.assertEqual(self.go(client), [])
            self.assertEqual(sum(c[0] == "match" for c in client.calls), 2 * GIVE_UP_AFTER)
            self.assertFalse([c for c in client.calls if c[0] == "timeline"])

    def test_gives_up_on_players_who_rarely_pick_the_champion(self):
        client = FakeClient(games=100)
        real = client.match

        def match(match_id):  # one game in ten on the champion
            client.champion = "Lillia" if match_id.endswith("0") else "Ahri"
            return real(match_id)
        client.match = match
        self.assertEqual([r[3] for r in self.go(client)], [1, 1])

    def test_keeps_another_players_game_on_the_champion(self):
        client = FakeClient(champion="Ahri", games=3)
        real = client.match

        def match(match_id):
            m = real(match_id)
            m["info"]["participants"][6].update(puuid="stranger", championName="Lillia", teamPosition="JUNGLE")
            return m
        client.match = match
        client.LADDER = {("DIAMOND", "I", 1): ["d1"]}
        self.assertEqual(self.go(client), [("stranger", "DIAMOND", "16.24", 3)])
        self.assertTrue(self.pop.known("stranger"))

    def test_recent_players_come_before_higher_mastery(self):
        self.pop.add_player("old", "Lillia", "MASTER", 900_000, 5)
        self.pop.add_player("recent", "Lillia", "MASTER", 30_000, time.time() * 1000)
        self.assertEqual(self.pop.next_candidate("Lillia", 0), ("recent", "MASTER"))

    def test_tiers_fill_in_the_wanted_shares(self):
        client = FakeClient()
        client.LADDER = {(t, "I", 1): [f"{t}{n}" for n in range(200)] for t in [*MIX, "CHALLENGER"]}
        client.MASTERY = {p: (50_000, 2_000_000) for page in client.LADDER.values() for p in page}
        left = iter(range(101))
        discover(client, self.pop, "Lillia", 876, lambda: next(left, 100) >= 100)
        self.assertEqual(self.pop.checked(), {t: round(100 * share) for t, share in MIX.items()})
        for n in range(100):
            puuid, tier = self.pop.next_candidate("Lillia", 0)
            self.pop.add_game(f"g{n}", puuid, tier, "16.24")
            self.pop.finish_player(puuid)
        self.assertEqual(self.pop.counts()[2], {t: round(100 * share) for t, share in MIX.items()})

    def test_players_who_stopped_playing_are_skipped(self):
        self.assertEqual(self.go(FakeClient(), since=3_000), [])


class EndpointTests(unittest.TestCase):
    def test_ladder_and_mastery_paths(self):
        urls, answers = [], [(200, {}, json.dumps([{"puuid": "p"}])), (404, {}, "")]
        client = RiotClient("key", "na1", "americas", transport=lambda u, h: (urls.append(u), answers.pop(0))[1])
        self.assertEqual(client.ladder_page("EMERALD", "II", 3), [{"puuid": "p"}])
        self.assertIsNone(client.champion_mastery("p", 876))
        self.assertTrue(urls[0].endswith("/lol/league-exp/v4/entries/RANKED_SOLO_5x5/EMERALD/II?page=3"))
        self.assertTrue(urls[1].endswith("/champion-masteries/by-puuid/p/by-champion/876"))


if __name__ == "__main__":
    unittest.main()
