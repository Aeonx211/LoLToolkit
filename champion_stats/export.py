"""Write the Champion Stats tab as one self-contained HTML file, with the game rows built in, so it opens with no
server (e.g. on a phone):

    python -m champion_stats.export "Name#TAG" Champion [--queue solo|flex|both] [--games 100] [-o champion_stats.html]
                                    [--save-data snapshots/champion_stats/NAME.json]
    python -m champion_stats.export --from-data snapshots/champion_stats [MORE.json ...] [-o champion_stats.html]

It refreshes the backfill first (only new games are fetched), so it needs RIOT_API_KEY like the web UI. --save-data
also writes the page's data to a JSON snapshot that can be committed; --from-data rebuilds the page from snapshots
with no Riot key or network (e.g. in a cloud session), showing the games as of each snapshot. Given several snapshots
or a folder of them (the pool), the page has a player picker."""

import argparse
import html
import json
import sys
import time
from pathlib import Path

from data_layer import DataDragon, DataLayer, load_settings

from .service import DEFAULT_TARGET, QUEUES, load_rows

STATIC = Path(__file__).resolve().parent.parent / "webui" / "static"
# app.js's helper section (h, fill, pct, champName, saved, cache, ...) ends where its tab code starts.
HELPERS_END = "// ---------- tabs"

PAGE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Champion Stats</title>
<link rel="icon" href="data:,">
<style>
{css}
.cs-export-head {{ margin: 0 0 4px; font-size: 20px; }}
</style>
</head>
<body>
<main>
  <h1 class="cs-export-head" id="cs-head">{title}</h1>
  <div class="muted" id="cs-sub">{subtitle}</div>
  <form id="cs-form" class="toolbar" onsubmit="return false">
    {picker}
    <label>Patches <select name="patch_from"></select> to <select name="patch_to"></select></label>
    <button type="button" name="all_patches" title="Clear the patch range">All patches</button>
    <label>Min games <input name="min_games" type="number" min="1" max="50" value="5" class="narrow"></label>
  </form>
  <div id="cs-out"></div>
</main>
<script>
{helpers}
</script>
<script>
{tab}
</script>
<script>
const CS_EXPORT = {data};
META = {{ champions: CS_EXPORT.champions || {{}} }};
const CS_QUEUE_NAMES = {queue_names};
const csPlayerKey = (p) => `${{p.riot_id}}|${{p.champion}}|${{p.queue}}`;
function csShowPlayer(p) {{
  $("#cs-head").textContent = `${{champName(p.champion)}} · ${{p.riot_id}}`;
  $("#cs-sub").textContent = `${{p.rows.length}} ${{CS_QUEUE_NAMES[p.queue] || p.queue}} games · exported ${{p.exported}}`;
  saved.set("champstats:player", csPlayerKey(p));
  csShow(Object.assign({{}}, p, {{ savedAt: CS_EXPORT.savedAt }}));
}}
(function () {{
  const form = $("#cs-form"), players = CS_EXPORT.players;
  const last = Math.max(0, players.findIndex((p) => csPlayerKey(p) === saved.get("champstats:player", "")));
  if (form.player) {{
    form.player.replaceChildren(...players.map((p, i) => h("option", {{ value: i }}, `${{p.riot_id}} · ${{champName(p.champion)}}`)));
    form.player.value = String(last);
    form.player.addEventListener("change", () => csShowPlayer(players[Number(form.player.value)]));
  }}
  csWireSlice(form);
  csShowPlayer(players[last]);
}})();
</script>
</body>
</html>
"""

QUEUE_NAMES = {"solo": "Ranked Solo", "flex": "Ranked Flex", "both": "Ranked Solo + Flex"}


def _script(text):
    return text.replace("</script", "<\\/script")


def _when(t):
    return time.strftime("%b %d, %Y", time.localtime(t))


def build_html(players, champions=None, exported_at=None):
    """The page for one load_rows() result, or for a list of (load_rows() result, exported_at), the pool, which gets
    a player picker. `champions` maps Riot's internal names to display names."""
    app_js = (STATIC / "app.js").read_text(encoding="utf-8")
    if HELPERS_END not in app_js:
        raise RuntimeError(f"app.js no longer has the {HELPERS_END!r} marker the export relies on")
    exported_at = exported_at or time.time()
    if isinstance(players, dict):
        players = [(players, exported_at)]
    shown = [{**{k: v for k, v in data.items() if k != "puuid"}, "exported": _when(at or exported_at)}
             for data, at in players]
    payload = {"players": shown, "champions": champions or {}, "savedAt": int(exported_at * 1000)}
    first = shown[0]
    champion = (champions or {}).get(first["champion"], first["champion"])
    return PAGE.format(
        css=(STATIC / "style.css").read_text(encoding="utf-8"),
        title=html.escape(f"{champion} · {first['riot_id']}"),
        subtitle=html.escape(f"{len(first['rows'])} {QUEUE_NAMES.get(first['queue'], first['queue'])} games"
                             f" · exported {first['exported']}"),
        picker='<label>Player <select name="player"></select></label>' if len(shown) > 1 else "",
        queue_names=json.dumps(QUEUE_NAMES),
        helpers=_script(app_js[:app_js.index(HELPERS_END)]),
        tab=_script((STATIC / "champion_stats.js").read_text(encoding="utf-8")),
        data=_script(json.dumps(payload, separators=(",", ":"))),
    )


def save_snapshot(path, data, champions=None, exported_at=None):
    """Write what build_html needs as JSON, without the puuid, so the page can be rebuilt offline later."""
    snapshot = {"data": {k: v for k, v in data.items() if k != "puuid"}, "champions": champions or {},
                "exported_at": exported_at if exported_at is not None else time.time()}
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(snapshot, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")


def load_snapshot(path):
    """(data, champions, exported_at) as save_snapshot wrote them. JSON turns int keys (item and rune ids) into
    strings, which is how the page reads them anyway."""
    snapshot = json.loads(Path(path).read_text(encoding="utf-8"))
    return snapshot["data"], snapshot.get("champions", {}), snapshot.get("exported_at")


def load_pool(paths):
    """([(data, exported_at)], merged champion names) from snapshot files and folders of them (every *.json)."""
    files = []
    for path in map(Path, paths):
        files += sorted(path.glob("*.json")) if path.is_dir() else [path]
    players, champions = [], {}
    for f in files:
        data, names, at = load_snapshot(f)
        players.append((data, at))
        champions.update(names)
    return players, champions


def main(argv=None):
    parser = argparse.ArgumentParser(prog="champion_stats.export", description=__doc__.split("\n\n")[0])
    parser.add_argument("riot_id", nargs="?")
    parser.add_argument("champion", nargs="?")
    parser.add_argument("--queue", choices=list(QUEUES), default="solo")
    parser.add_argument("--games", type=int, default=DEFAULT_TARGET,
                        help=f"most recent games on the champion to keep (default {DEFAULT_TARGET})")
    parser.add_argument("-o", "--output", default="champion_stats.html")
    parser.add_argument("--save-data", metavar="JSON", help="also write the page's data to this snapshot file")
    parser.add_argument("--from-data", metavar="JSON", nargs="+",
                        help="build from snapshots (files, or folders of them) instead of the Riot API")
    args = parser.parse_args(argv)
    if args.from_data:
        players, champions = load_pool(args.from_data)
        if not players:
            parser.error("no snapshots found in " + ", ".join(args.from_data))
        exported_at = max(at or 0 for _, at in players) or None
    else:
        if not (args.riot_id and args.champion):
            parser.error("give a Riot ID and champion, or --from-data")
        dd = DataDragon(load_settings().cache_dir)
        data = load_rows(DataLayer.from_env(), args.riot_id, args.champion, args.queue, target=args.games,
                         progress=lambda m: print(m, file=sys.stderr), dd=dd)
        try:
            champions = {c["id"]: c["name"] for c in dd.champions().values()}
        except OSError:
            champions = {}
        exported_at = time.time()
        if args.save_data:
            save_snapshot(args.save_data, data, champions, exported_at)
            print(f"Saved {args.save_data}", file=sys.stderr)
        players = [(data, exported_at)]
    Path(args.output).write_text(build_html(players, champions, exported_at), encoding="utf-8")
    games = ", ".join(f"{d['riot_id']}: {len(d['rows'])} games" for d, _ in players)
    print(f"Wrote {args.output} ({games})", file=sys.stderr)


if __name__ == "__main__":
    main()
