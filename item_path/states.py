"""One match as minute-by-minute states: what everyone owned, their real stats, gold and damage so far. Uses only what
had happened by each minute, so a recommendation never sees the future."""

from champion_stats.rows import PETS, is_remake
from live_advisor.build_predict import is_legendary

# Items that turn into another item by themselves, with no purchase event.
TRANSFORMS = {3003: 3040, 3004: 3042, 3119: 3121}
MATCHING_MS = 1500  # a destroyed component and the item it went into carry (nearly) the same timestamp


def _events(timeline):
    return sorted((e for f in timeline["info"]["frames"] for e in f.get("events", [])),
                  key=lambda e: e.get("timestamp", 0))


def _consumed_by(items, item_id, bought):
    """Whether one of the `bought` ids has item_id somewhere in its recipe."""
    def uses(parent, depth=0):
        recipe = items.get(str(parent), {}).get("from", [])
        return depth < 4 and (str(item_id) in recipe or any(uses(r, depth + 1) for r in recipe))
    return any(uses(b) for b in bought)


def inventories(timeline, items, minutes):
    """{participant id: [item ids owned at minute 0, 1, ...]}. Finished items that vanish with no matching purchase
    were upgraded by the game (tier-3 boots, Archangel's), so they stay or become their upgraded form."""
    events = _events(timeline)
    buys = [e for e in events if e["type"] == "ITEM_PURCHASED"]
    bags, out, i = {}, {}, 0
    for minute, until in enumerate(minutes):
        while i < len(events) and events[i].get("timestamp", 0) <= until:
            e = events[i]
            i += 1
            pid = e.get("participantId")
            if not pid:
                continue
            bag = bags.setdefault(pid, [])
            if e["type"] == "ITEM_PURCHASED":
                bag.append(e["itemId"])
            elif e["type"] == "ITEM_SOLD" and e["itemId"] in bag:
                bag.remove(e["itemId"])
            elif e["type"] == "ITEM_UNDO":
                if e.get("beforeId") in bag:
                    bag.remove(e["beforeId"])
                if e.get("afterId"):
                    bag.append(e["afterId"])
            elif e["type"] == "ITEM_DESTROYED" and e["itemId"] in bag:
                item = items.get(str(e["itemId"]), {})
                near = [b["itemId"] for b in buys if b.get("participantId") == pid
                        and abs(b["timestamp"] - e["timestamp"]) <= MATCHING_MS]
                finished = item.get("from") and item.get("gold", {}).get("total", 0) >= 900 and (
                    "Boots" in item.get("tags", []) or not item.get("into"))
                if finished and not _consumed_by(items, e["itemId"], near):
                    if e["itemId"] in TRANSFORMS:
                        bag[bag.index(e["itemId"])] = TRANSFORMS[e["itemId"]]
                else:
                    bag.remove(e["itemId"])
        for pid, bag in bags.items():
            out.setdefault(pid, [[] for _ in range(minute)]).append(list(bag))
    return out


def pet_of(bag_by_minute):
    """(jungle pet id, first minute it was fully grown and left the inventory or None), or (None, None)."""
    held = [next((i for i in bag if i in PETS), None) for bag in bag_by_minute]
    pet = next((i for i in reversed(held) if i), None)
    last = max((n for n, i in enumerate(held) if i), default=0)
    return pet, last + 1 if pet and last + 1 < len(held) else None


def is_component(item):
    """Something that builds into more; boots don't count, since they never go towards a full item."""
    return bool(item and item.get("into") and not {"Boots", "Jungle"} & set(item.get("tags", [])) and not is_legendary(item))


def match_states(match, timeline, puuid, items):
    """The match from `puuid`'s side, or None for a remake or a game they weren't in."""
    info = match["info"]
    me = next((p for p in info["participants"] if p["puuid"] == puuid), None)
    if me is None or is_remake(match):
        return None
    frames = timeline["info"]["frames"]
    times = [f.get("timestamp", 0) for f in frames]
    bags = inventories(timeline, items, times)
    keep = {int(i) for i, d in items.items() if "Consumable" not in d.get("tags", []) and "Trinket" not in d.get("tags", [])}

    score = {p["participantId"]: [0, 0, 0] for p in info["participants"]}
    kills = [e for e in _events(timeline) if e["type"] == "CHAMPION_KILL"]
    scores, k = [], 0
    for t in times:
        while k < len(kills) and kills[k]["timestamp"] <= t:
            e = kills[k]
            k += 1
            for pid, slot in [(e.get("killerId"), 0), (e.get("victimId"), 1)] + [
                    (a, 2) for a in e.get("assistingParticipantIds", [])]:
                if pid in score:
                    score[pid][slot] += 1
        scores.append({pid: list(v) for pid, v in score.items()})

    players = []
    for p in sorted(info["participants"], key=lambda p: (p["teamId"] != me["teamId"], p["participantId"])):
        pid, rows = p["participantId"], []
        for n, f in enumerate(frames):
            pf = f["participantFrames"][str(pid)]
            st, dmg = pf.get("championStats", {}), pf.get("damageStats", {})
            bag = bags.get(pid, [])
            rows.append({
                "lvl": pf.get("level", 1), "gold": pf.get("totalGold", 0), "cash": pf.get("currentGold", 0),
                "hp": st.get("healthMax", 0), "armor": st.get("armor", 0), "mr": st.get("magicResist", 0),
                "ap": st.get("abilityPower", 0), "kda": scores[n][pid],
                "items": [i for i in (bag[n] if n < len(bag) else []) if i in keep],
                "dmg": [dmg.get(f"{kind}DamageDoneToChampions", 0) for kind in ("physical", "magic", "true")],
            })
        players.append({"champion": p["championName"], "role": p.get("teamPosition") or "",
                        "ally": p["teamId"] == me["teamId"], "me": p is me, "frames": rows})
        if p is me:
            for row in rows:
                row["saved"] = row["cash"] + sum(items[str(i)]["gold"]["total"] for i in row["items"] if is_component(items.get(str(i))))
        if players[-1]["role"] == "JUNGLE":
            players[-1]["pet"], players[-1]["pet_grown"] = pet_of(bags.get(pid, []))
    return {
        "match_id": match["metadata"]["matchId"], "start": info.get("gameStartTimestamp") or info.get("gameCreation"),
        "patch": ".".join((info.get("gameVersion") or "").split(".")[:2]), "queue": info.get("queueId"),
        "duration_s": info.get("gameDuration", 0), "win": bool(me.get("win")),
        "kda": [me.get("kills", 0), me.get("deaths", 0), me.get("assists", 0)],
        "times": [round(t / 1000) for t in times], "players": players,
    }
