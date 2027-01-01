"""Write the Item Path tab as one self-contained HTML file with every ranked game built in, for a phone or sharing:

    python -m item_path.export ["Name#TAG" ...] [--games N] [-o item_path.html]

Defaults to both configured accounts. Fetches new games first, so it needs RIOT_API_KEY. Item and champion pictures load
from Riot's Data Dragon; offline they fall back to short names."""

import argparse
import json
import sys
import time
from pathlib import Path

from champion_stats.export import HELPERS_END, STATIC, _script
from data_layer import DataDragon, DataLayer, load_settings

from . import evidence
from .service import ACCOUNTS, ALL_GAMES, load_games

CHART_START, CHART_END = "// ---------- charts", "\n}\n"

PAGE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Lillia Item Path</title>
<link rel="icon" href="data:,">
<style>
{css}
main {{ max-width: 1440px; }}
h1 {{ margin: 0 0 4px; font-size: 20px; }}
</style>
</head>
<body>
<main>
  <h1>Lillia item path</h1>
  <p class="muted">Pick a game, drag through it, and change who's ahead. Exported {exported}.</p>
  <form class="toolbar" onsubmit="return false"><label>Account <select id="ip-account" autocomplete="off"></select></label></form>
  <div id="ip-out"></div>
</main>
<script>
{helpers}
{chart}
</script>
<script>
{engine}
</script>
<script>
{tab}
</script>
<script>
const IP_EXPORT = {data};
META = {{ champions: IP_EXPORT.champions }};
(function () {{
  const pick = $("#ip-account"), players = IP_EXPORT.players;
  pick.replaceChildren(...players.map((p, i) => h("option", {{ value: i }}, `${{p.riot_id}} (${{p.games.length}} games)`)));
  pick.addEventListener("change", () => ipShow(players[Number(pick.value)]));
  // Start on the latest game, whichever account it was on.
  const start = (p) => (ipLatest(p) || {{ start: 0 }}).start;
  const first = players.reduce((a, p, i) => (start(p) > start(players[a]) ? i : a), 0);
  pick.value = first;
  ipShow(players[first]);
}})();
</script>
</body>
</html>
"""


def _between(text, start, end):
    if start not in text:
        raise RuntimeError(f"app.js no longer has the {start!r} marker the export relies on")
    begin = text.index(start)
    return text[begin:text.index(end, begin) + len(end)]


def build_html(players, champions, exported_at=None):
    """The page for a list of load_games() results, each with an `evidence` key."""
    app_js = (STATIC / "app.js").read_text(encoding="utf-8")
    payload = {"players": players, "champions": champions}
    return PAGE.format(
        css=(STATIC / "style.css").read_text(encoding="utf-8"),
        exported=time.strftime("%b %d, %Y", time.localtime(exported_at or time.time())),
        helpers=_script(app_js[:app_js.index(HELPERS_END)]),
        chart=_script(_between(app_js, CHART_START, CHART_END)),
        engine=_script((STATIC / "item_engine.js").read_text(encoding="utf-8")),
        tab=_script((STATIC / "item_path.js").read_text(encoding="utf-8")),
        data=_script(json.dumps(payload, separators=(",", ":"))),
    )


def main(argv=None):
    parser = argparse.ArgumentParser(prog="item_path.export", description=__doc__.split("\n\n")[0])
    parser.add_argument("riot_ids", nargs="*", default=list(ACCOUNTS))
    parser.add_argument("--games", type=int, default=ALL_GAMES,
                        help="only the latest N ranked Lillia games per account (default: all)")
    parser.add_argument("-o", "--output", default="item_path.html")
    args = parser.parse_args(argv)
    layer, dd = DataLayer.from_env(), DataDragon(load_settings().cache_dir)
    players = [{**load_games(layer, dd, r, args.games, progress=lambda m: print(m, file=sys.stderr)),
                "evidence": evidence.load()} for r in args.riot_ids]
    champions = {c["id"]: c["name"] for c in dd.champions().values()}
    Path(args.output).write_text(build_html(players, champions), encoding="utf-8")
    print(f"Wrote {args.output}", file=sys.stderr)


if __name__ == "__main__":
    main()
