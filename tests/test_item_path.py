import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from item_path.service import attack_stats
from item_path.catalog import item_about
from item_path.evidence import boots_order, magic_share, tally, unfinished, win_chance
from item_path.export import build_html, build_icons
from item_path.profiles import load as load_profiles, summarize
from item_path.states import inventories, match_states, pet_of

from .test_champion_stats import ME, lillia_match, with_events

FIXTURE = Path(__file__).resolve().parent / "item_catalog.json"  # the catalog and Lillia's stats on patch 16.24

ITEMS = {
    "1001": {"name": "Boots", "tags": ["Boots"], "gold": {"total": 300}, "into": ["3020"]},
    "3020": {"name": "Sorcerer's Shoes", "tags": ["Boots"], "gold": {"total": 1100}, "from": ["1001"], "into": ["3175"]},
    "1052": {"name": "Amplifying Tome", "tags": [], "gold": {"total": 400}, "into": ["3003"]},
    "3003": {"name": "Archangel's Staff", "tags": [], "gold": {"total": 2900}, "from": ["1052"]},
    "2003": {"name": "Health Potion", "tags": ["Consumable"], "gold": {"total": 50}},
}


def item_event(t, kind, item=None, **extra):
    return (t, {"type": f"ITEM_{kind}", "participantId": 1, **({"itemId": item} if item else {}), **extra})


def bags(*events, minutes=10):
    timeline = with_events({"info": {"frames": [{"timestamp": 0, "events": []}]}}, events)
    return inventories(timeline, ITEMS, [m * 60000 for m in range(minutes)])[1]


class InventoryTests(unittest.TestCase):
    def test_components_go_into_the_finished_item(self):
        bag = bags(item_event(30, "PURCHASED", 1001), item_event(200, "DESTROYED", 1001), item_event(200, "PURCHASED", 3020))
        self.assertEqual([bag[0], bag[1], bag[4]], [[], [1001], [3020]])

    def test_boots_upgraded_by_the_game_are_kept(self):
        bag = bags(item_event(30, "PURCHASED", 3020), item_event(200, "DESTROYED", 3020))
        self.assertEqual(bag[5], [3020])

    def test_archangels_becomes_seraphs(self):
        bag = bags(item_event(30, "PURCHASED", 3003), item_event(200, "DESTROYED", 3003))
        self.assertEqual(bag[5], [3040])

    def test_undo_and_sell(self):
        bag = bags(item_event(30, "PURCHASED", 1052), item_event(40, "UNDO", beforeId=1052, afterId=0),
                   item_event(70, "PURCHASED", 1001), item_event(130, "SOLD", 1001))
        self.assertEqual([bag[1], bag[2], bag[3]], [[], [1001], []])


class PetTests(unittest.TestCase):
    def test_pet_and_when_it_was_grown(self):
        self.assertEqual(pet_of([[], [1101], [1101, 1001], [1001], [1001]]), (1101, 3))
        self.assertEqual(pet_of([[1102], [1101], [1101]]), (1101, None))  # swapped at the shop, game ended early
        self.assertEqual(pet_of([[], [1001]]), (None, None))


class StateTests(unittest.TestCase):
    def test_my_side_first_and_nothing_from_the_future(self):
        match, timeline = lillia_match(kills=[(130, 2, 7)])
        g = match_states(match, timeline, ME, ITEMS)
        self.assertEqual([p["ally"] for p in g["players"]], [True] * 5 + [False] * 5)
        self.assertEqual(sum(p["me"] for p in g["players"]), 1)
        me = next(p for p in g["players"] if p["me"])
        self.assertEqual(me["champion"], "Lillia")
        killer = g["players"][1]
        self.assertEqual([killer["frames"][n]["kda"][0] for n in (2, 3)], [0, 1])
        self.assertEqual({len(p["frames"]) for p in g["players"]}, {len(g["times"])})

    def test_not_in_the_game(self):
        self.assertIsNone(match_states(*lillia_match(), "someone-else", ITEMS))


class NumberTests(unittest.TestCase):
    def test_win_chance(self):
        self.assertEqual(win_chance(0, 20), 0.5)
        self.assertGreater(win_chance(3000, 20), 0.7)
        self.assertGreater(win_chance(3000, 15), win_chance(3000, 30))  # a lead means less later

    def test_tally(self):
        out = tally([("mine", "3", 3157, True, 0.6), ("mine", "3", 3157, False, 0.5), ("others", "3", 3157, True, 0.5)])
        self.assertEqual(out["mine"]["3"]["3157"], [2, 1, 1.1])
        self.assertEqual(out["others"]["3"]["3157"], [1, 1, 0.5])

    def test_unfinished(self):
        item = lambda cost, parts=(), into=True: {"gold": {"total": cost}, "from": [str(p) for p in parts], **({"into": ["x"]} if into else {})}
        items = {"1052": item(400), "1029": item(300), "3191": item(1600, (1052, 1029)), "1058": item(1200), "3916": item(800, (1052,)),
                 "3157": item(3250, (3191, 1058), False), "3089": item(3500, (1058, 1058), False), "3165": item(2950, (3916,), False)}
        self.assertEqual(unfinished([3191, 1052], [6653], items), 3157)
        self.assertEqual(unfinished([1058, 1058], [], items), 3089)
        self.assertIsNone(unfinished([1058], [], items))  # fits both
        self.assertIsNone(unfinished([3916], [], items))  # the Orb is often kept as it is
        self.assertIsNone(unfinished([1052], [], items))  # too little to tell
        self.assertIsNone(unfinished([3191], [3157], items))  # she has that one already

    def test_magic_share(self):
        player = lambda champion, dmg, ally=False: {"champion": champion, "ally": ally, "frames": [{"dmg": [0, 0, 0]}, {"dmg": dmg}]}
        players = [player("Zed", [4000, 0, 0]), player("New", [0, 4000, 0]), player("Ahri", [0, 9000, 0], ally=True)]
        profiles = {"Zed": {"mix": [1, 0, 0]}}
        self.assertEqual(magic_share(players, 0, profiles), 0.25)  # nothing dealt yet: what they usually do
        self.assertEqual(magic_share(players, 1, profiles), 0.375)

    def test_attack_stats(self):
        items = {"3031": {"stats": {"FlatCritChanceMod": 0.25}}, "3124": {"stats": {"PercentAttackSpeedMod": 0.25}}, "3157": {"stats": {}}, "1": {}}
        self.assertEqual(attack_stats(items), {3031: [0, 0.25], 3124: [0.25, 0]})

    def test_boots_order(self):
        slots, bought = [("1", 6653), ("2", 4633)], {6653: 11.0, 3047: 12.5, 4633: 18.0}
        self.assertEqual(boots_order(slots, 3047, bought), [("bare@1", 6653), ("boots@2", 3047)])
        self.assertEqual(boots_order(slots, None, bought), [("bare@1", 6653), ("bare@2", 4633)])
        self.assertEqual(boots_order(slots, 3020, bought), [])  # never saw them bought
        self.assertEqual(boots_order(slots, None, bought, lambda t: 3000), [("bare@1", 6653), ("bare@2+", 4633)])

    def test_profiles_merge_workers(self):
        out = summarize([{"Zed": [90, 10, 0, 3, 10, 1]}, {"Zed": [90, 10, 0, 3, 10, 1]}])
        self.assertEqual(out, {"Zed": {"mix": [0.9, 0.1, 0.0], "dpm": 10, "cc": 0.3, "games": 2}})


class AboutTests(unittest.TestCase):
    def test_description_becomes_plain_lines(self):
        about = item_about({"gold": {"total": 3000}, "description": "<mainText><stats><attention>60</attention> Ability Power<br>"
                            "<attention>300</attention> Health</stats><br><br><passive>Torment</passive><br>Burn for <magicDamage>2%"
                            "</magicDamage> &amp; <passive>Torment</passive> again.<br><br><active>Active</active> (90s)<br>Go.</mainText>"})
        self.assertEqual(about, {"cost": 3000, "stats": ["60 Ability Power", "300 Health"], "text": [
            [True, "Torment"], [False, "Burn for 2% & Torment again."], [True, "Active (90s)"], [False, "Go."]]})


class PageTests(unittest.TestCase):
    def test_pictures_are_built_in(self):
        png = b"\x89PNG\r\n\x1a\n" + b"\0\0\0\rIHDR" + (480).to_bytes(4, "big") + (144).to_bytes(4, "big")

        class Pictures:
            def image(self, name, version):
                if name == "item/9.png":
                    raise OSError("not found")
                return png

            def champions(self, version):
                return {"Fiddlesticks": {"image": {"sprite": "champion1.png", "x": 48, "y": 96, "w": 48, "h": 48}}}

        players = [{"version": "1", "catalog": {"1": {}}, "games": [{"players": [
            {"champion": "FiddleSticks", "frames": [{"items": [2, 9]}]}, {"champion": "Unknown", "frames": []}]}]}]
        icons, css = build_icons(Pictures(), players)
        self.assertEqual(sorted(icons["items"]), [1, 2])
        self.assertEqual(icons["champions"], {"Fiddlesticks": ["ip-sheet0", "background-size:1000% 300%;background-position:11.11% 100%"]})
        self.assertEqual(css.count("data:image/png"), 1)

    def test_export_is_self_contained(self):
        page = build_html([{"riot_id": "A#1</script>", "games": []}], {"Lillia": "Lillia"})
        self.assertIn("function areaChart", page)
        self.assertIn("const ItemEngine", page)
        self.assertNotIn("A#1</script>", page)
        self.assertNotIn('src="/static', page)


@unittest.skipUnless(shutil.which("node"), "needs Node.js")
class EngineTests(unittest.TestCase):
    def test_engine(self):
        data = {**json.loads(FIXTURE.read_text(encoding="utf-8")), "profiles": load_profiles()}
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "data.json")
            Path(path).write_text(json.dumps(data), encoding="utf-8")
            run = subprocess.run(["node", str(Path(__file__).with_name("test_item_engine.js")), path],
                                 capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(run.returncode, 0, run.stderr)


if __name__ == "__main__":
    unittest.main()
