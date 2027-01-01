"""Every item in one local database, data/items.db: name, cost, what the shop says, Riot's full entry, and pictures.

It's refreshed only when Data Dragon has a new patch, and then it also keeps what changed. Look inside with any SQLite
browser, or run: python -m data_layer"""

import html
import json
import re
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS patch (version TEXT NOT NULL, saved_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, name TEXT NOT NULL, cost INTEGER, text TEXT, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS changes (version TEXT, item_id INTEGER, name TEXT, before TEXT, after TEXT, PRIMARY KEY (version, item_id));
CREATE TABLE IF NOT EXISTS pictures (name TEXT PRIMARY KEY, version TEXT NOT NULL, png BLOB NOT NULL);
"""
WORKERS = 8


def _text(item):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", item.get("description", "")))).strip()


def _shown(item):
    """What a player would notice changing; None for an item that isn't sold on Summoner's Rift."""
    if not item or not item.get("maps", {}).get("11"):
        return None
    return f"{item['name']}, {item['gold']['total']} gold. {_text(item)}"


class ItemDB:
    """Safe to share between threads: each call opens its own connection."""

    def __init__(self, path, dd):
        self._path, self._dd = Path(path), dd
        self._path.parent.mkdir(parents=True, exist_ok=True)
        with self._open() as db:
            db.executescript(SCHEMA)

    def _open(self):
        db = sqlite3.connect(self._path, timeout=30)
        db.isolation_level = None  # transactions are explicit below
        return closing(db)

    @property
    def version(self):
        with self._open() as db:
            row = db.execute("SELECT version FROM patch").fetchone()
        return row and row[0]

    def refresh(self):
        """Save the new patch's items if there is one. True when it did. If it can't be fetched, what's saved stays in use."""
        saved = self.version
        try:
            latest = self._dd.latest_version()
            if latest == saved:
                return False
            items = self._dd.items(latest)
        except OSError:
            if saved:
                return False
            raise
        with self._open() as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                before = self._read(db)
                changed = [(latest, int(i), (items.get(i) or before[i])["name"], old, new) for i in {**before, **items}
                           if before and (old := _shown(before.get(i))) != (new := _shown(items.get(i)))]
                db.execute("DELETE FROM items")
                db.executemany("INSERT INTO items VALUES (?,?,?,?,?)",
                               [(int(i), d["name"], d["gold"]["total"], _text(d), json.dumps(d)) for i, d in items.items()])
                db.executemany("INSERT OR REPLACE INTO changes VALUES (?,?,?,?,?)", changed)
                db.execute("DELETE FROM patch")
                db.execute("INSERT INTO patch (version) VALUES (?)", (latest,))
                db.execute("COMMIT")
            except BaseException:
                db.execute("ROLLBACK")
                raise
        return True

    @staticmethod
    def _read(db):
        return {str(i): json.loads(d) for i, d in db.execute("SELECT id, data FROM items ORDER BY id")}

    def items(self):
        """{id as text: Riot's entry}, the same shape as DataDragon.items()."""
        with self._open() as db:
            return self._read(db)

    def changes(self, version=None):
        """{item id: (name, before, after)} for what the saved patch (or a given one) changed; before or after can be None."""
        with self._open() as db:
            rows = db.execute("SELECT item_id, name, before, after FROM changes WHERE version=?", (version or self.version,))
            return {i: (name, before, after) for i, name, before, after in rows}

    def pictures(self, names):
        """{name: PNG bytes}, for names like "item/6653.png". Each is downloaded once a patch; ones Riot lacks are left out."""
        version = self.version
        with self._open() as db:
            have = {n: (v, png) for n, v, png in db.execute("SELECT name, version, png FROM pictures")}

            def fetch(name):
                try:
                    return name, self._dd.image(name, version)
                except OSError:
                    return name, None

            with ThreadPoolExecutor(WORKERS) as pool:
                got = [(n, version, png) for n, png in pool.map(fetch, [n for n in names if have.get(n, (None,))[0] != version]) if png]
            db.execute("BEGIN IMMEDIATE")
            db.executemany("INSERT OR REPLACE INTO pictures VALUES (?,?,?)", got)
            db.execute("COMMIT")
        have.update({n: (v, png) for n, v, png in got})
        return {n: have[n][1] for n in names if n in have}
