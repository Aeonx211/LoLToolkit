# 09: Objectives section

**What to build:** An Objectives section (first dragon and first herald move there from Camp Pace) adding which team took first blood, first tower and first baron; the void grub split (3–0, 2–1, 1–2, 0–3 ...); the baron split; and average dragons, grubs, heralds, barons, towers and inhibitors per game by team, in all games / wins / losses. Firsts and splits are clickable into the filter stack. Atakhan is gone from the game (the payload now has `voidGator`), so it's left out.

**Blocked by:** 05

**Status:** done

- [x] Firsts and per-team totals from the match's `info.teams[].objectives` (`champion.first` is first blood, `horde` is grubs) (tested)
- [x] Grub and baron splits as "us–them", ordered from our best split down
- [x] Rows cached before these fields existed show no objective tables rather than "Nobody"

- [x] "Objectives taken while" toggle (Any time / Ahead / Even / Behind): rows carry `objective_leads`, our team gold lead at the last minute frame before each objective's first take; ±1000 gold is even (tested)
- [x] Key at the top of the stats explaining columns, faded rows, filters, us–them and the toggle; jump links to each section

- [x] Highlights card: per objective, us-vs-them win-rate gap overall and as an inverse-variance weighted average of the within-state gaps (ahead / even / behind); ✓ helps at the same state (z ≥ 1.5), ⚠ mostly already winning (overall z ≥ 2, adjusted gap under half or z < 1), ? can't tell. Plus up to 6 other rows vs the rest of the games (≥ max(min games, 6) each side, |gap| ≥ 12 pts, |z| ≥ 1.8), one per table, skipping rows ≥ 80% contained in a stronger one. Browser-only, not unit tested; checked by rendering both real snapshots.

## Comments

- Toggle added on user feedback: objectives mostly go to the team already winning, so their win rates mix cause with effect. Seiyan27's first baron: 87% vs 32% win rate at any time, but 33% vs 38% (3 and 8 games) when taken while even. The per-game totals table stays whole-game.

- Done. Checked against 100 real games: grub and baron totals match the timeline's `ELITE_MONSTER_KILL` events. A grub nobody took has `killerTeamId` 300 and isn't counted for either team, so a game can be 1–1. Grubs are 3 per game on patches 16.20–16.21.
