import tempfile
import unittest
import unittest.mock
from pathlib import Path

from data_layer import DataDragon, ItemDB


def item(name, cost, text="", sold=True):
    return {"name": name, "gold": {"total": cost}, "description": text, "maps": {"11": sold}}


class FakeDragon:
    def __init__(self):
        self.version, self.offline, self.calls = "1.1.1", False, []
        self.data = {"1": item("Boots", 300), "2": item("Torment", 3000, "<stats>60 AP</stats>"), "3": item("Arena thing", 1, sold=False)}

    def _get(self, what, value):
        if self.offline:
            raise OSError("offline")
        self.calls.append(what)
        return value

    def latest_version(self):
        if self.offline:
            raise OSError("offline")
        return self.version

    def items(self, version):
        return self._get("items", self.data)

    def image(self, name, version):
        if name == "item/404.png":
            raise OSError("not found")
        return self._get(name, f"{name} {version}".encode())


class ItemDBTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dd = FakeDragon()
        self.db = ItemDB(Path(folder.name) / "items.db", self.dd)

    def test_downloads_only_on_a_new_patch(self):
        self.assertTrue(self.db.refresh())
        self.assertFalse(self.db.refresh())
        self.assertEqual(self.dd.calls, ["items"])
        self.assertEqual((self.db.version, self.db.items(), self.db.changes()), ("1.1.1", self.dd.data, {}))

    def test_keeps_what_a_patch_changed(self):
        self.db.refresh()
        self.dd.version = "1.2.1"
        self.dd.data = {"2": item("Torment", 3100, "<stats>70 AP</stats>"), "3": item("Arena thing", 2, sold=False), "4": item("New", 10)}
        self.assertTrue(self.db.refresh())
        self.assertEqual(self.db.changes(), {1: ("Boots", "Boots, 300 gold. ", None), 4: ("New", None, "New, 10 gold. "),
                                             2: ("Torment", "Torment, 3000 gold. 60 AP", "Torment, 3100 gold. 70 AP")})
        self.assertEqual(sorted(self.db.items()), ["2", "3", "4"])

    def test_pictures_are_downloaded_once_a_patch(self):
        self.db.refresh()
        names = ["item/2.png", "item/404.png"]
        self.assertEqual(self.db.pictures(names), {"item/2.png": b"item/2.png 1.1.1"})
        self.db.pictures(names)
        self.assertEqual(self.dd.calls.count("item/2.png"), 1)
        self.dd.version = "1.2.1"
        self.db.refresh()
        self.assertEqual(self.db.pictures(names)["item/2.png"], b"item/2.png 1.2.1")

    def test_works_offline_once_saved(self):
        self.dd.offline = True
        self.assertRaises(OSError, self.db.refresh)
        self.dd.offline = False
        self.db.refresh()
        self.db.pictures(["item/2.png"])
        self.dd.offline, self.dd.version = True, "1.2.1"
        self.assertFalse(self.db.refresh())
        self.assertEqual((self.db.version, len(self.db.items()), len(self.db.pictures(["item/2.png"]))), ("1.1.1", 3, 1))

    def test_data_dragon_falls_back_to_saved_patches(self):
        with tempfile.TemporaryDirectory() as folder:
            for version in ("16.9.1", "16.24.1"):
                path = Path(folder) / "ddragon" / version / "en_US" / "item.json"
                path.parent.mkdir(parents=True)
                path.write_text("{}", encoding="utf-8")
            with unittest.mock.patch("data_layer.ddragon._fetch", side_effect=OSError):
                self.assertEqual(DataDragon(folder).latest_version(), "16.24.1")
                with self.assertRaises(OSError):
                    DataDragon(Path(folder) / "empty").latest_version()
