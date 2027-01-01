"""Item stats, costs and recipes for the items the engine considers, from Data Dragon (so they follow patches).
What each passive is worth is modelled in webui/static/item_engine.js."""

import html
import re

from build_sim.data import parse_item_stats

LEGENDARIES = (6653, 4633, 3116, 4629, 3157, 3102, 3089, 3135, 3137, 8010, 8020, 2503, 3165, 4645,
               2502, 3065, 4401, 2504, 6665, 3110, 3143)
BOOTS = (3008, 3009, 3020, 3047, 3111, 3158)


def _recipe(items, item_id):
    """Every component under an item, as a tree of {id, children}."""
    return [{"id": int(c), "from": _recipe(items, c)} for c in items.get(str(item_id), {}).get("from", [])]


def _ids(tree):
    return {n["id"] for n in tree} | {i for n in tree for i in _ids(n["from"])}


def build_catalog(items):
    """{item id: {name, cost, stats, from, boots?, core?}} for candidates, plus name and cost for their components.
    Candidates missing from the current patch are left out."""
    catalog = {}
    for item_id in LEGENDARIES + BOOTS:
        d = items.get(str(item_id))
        if not d or not d["gold"].get("purchasable"):
            continue
        tree = _recipe(items, item_id)
        catalog[item_id] = {"name": d["name"], "cost": d["gold"]["total"], "stats": parse_item_stats(d["description"]),
                            "from": tree, "pick": "boots" if item_id in BOOTS else "item"}
        for c in _ids(tree) - set(catalog):
            comp = items[str(c)]
            catalog[c] = {"name": comp["name"], "cost": comp["gold"]["total"],
                          "stats": parse_item_stats(comp["description"])}
    return catalog


_HEADING = re.compile(r"(?:<(?:passive|active)>[^<]*</(?:passive|active)>\s*)+(?:\([^)]*\))?", re.I)


def _plain(text):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", text))).strip()


def item_about(d):
    """What the shop says: {"cost", "stats": [line], "text": [[is heading, line]]}, as plain text without markup."""
    description = d.get("description", "")
    block = re.search(r"<stats>(.*?)</stats>", description, re.S)
    lines = lambda part: re.split(r"<br\s*/?>|</?li>", part)
    rest = description[block.end():] if block else description
    return {"cost": d["gold"]["total"], "stats": [s for s in map(_plain, lines(block.group(1) if block else "")) if s],
            "text": [[bool(_HEADING.fullmatch(s.strip())), _plain(s)] for s in lines(rest) if _plain(s)]}


def item_names(items):
    """{id: name} for every Summoner's Rift item, so the page can label what other players own."""
    return {int(i): d["name"] for i, d in items.items()}
