"""Find a player's match that finished near a given local time.

    python -m data_layer.find_match "Quinion#NA1" --date 2026-10-04 --time 17:01
"""
import argparse
from datetime import datetime, timedelta, timezone

from .client import RiotClient
from .config import load_settings


def main():
    parser = argparse.ArgumentParser(prog="data_layer.find_match", description=__doc__.splitlines()[0])
    parser.add_argument("riot_id", help="Riot ID, e.g. Quinion#NA1")
    parser.add_argument("--date", required=True, help="local date, YYYY-MM-DD")
    parser.add_argument("--time", required=True, help="local end time, HH:MM (24h)")
    parser.add_argument("--utc-offset", type=float, default=-4,
                        help="local offset from UTC in hours (default -4 = US Eastern daylight time; use -5 after Nov 1)")
    parser.add_argument("--window", type=int, default=30, help="minutes either side of the time (default 30)")
    args = parser.parse_args()

    name, _, tag = (part.strip() for part in args.riot_id.partition("#"))
    local = timezone(timedelta(hours=args.utc_offset))
    target = datetime.fromisoformat(f"{args.date}T{args.time}").replace(tzinfo=local)
    lo, hi = target - timedelta(minutes=args.window), target + timedelta(minutes=args.window)

    client = RiotClient.from_settings(load_settings())
    puuid = client.account_by_riot_id(name, tag)["puuid"]
    # Riot's time filter is loose about start vs. end, so over-fetch and filter on the real end time ourselves.
    ids = client.match_ids(puuid, count=100, start_time=int((lo - timedelta(hours=3)).timestamp()),
                           end_time=int((hi + timedelta(hours=3)).timestamp()))
    rows = []
    for match_id in ids:
        info = client.match(match_id)["info"]
        start = info.get("gameStartTimestamp") or info.get("gameCreation")
        end = info.get("gameEndTimestamp") or (start + info.get("gameDuration", 0) * 1000)
        ended = datetime.fromtimestamp(end / 1000, local)
        me = next((p for p in info["participants"] if p["puuid"] == puuid), {})
        rows.append((abs(ended - target), match_id, ended, info.get("gameDuration", 0), info.get("queueId"),
                     me.get("championName"), "Win" if me.get("win") else "Loss"))
    rows.sort()
    print(f"{args.riot_id}: games ending near {target:%Y-%m-%d %H:%M} (UTC{args.utc_offset:+g}), closest first")
    for _, match_id, ended, dur, queue, champ, result in rows:
        flag = "  <--" if lo <= ended <= hi else ""
        print(f"{match_id}  ended {ended:%H:%M:%S}  {dur // 60}m{dur % 60:02d}s  queue {queue}  {champ} {result}{flag}")
    if not rows:
        print("No matches found in that range.")


if __name__ == "__main__":
    main()
