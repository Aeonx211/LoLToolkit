# 09: Objectives section

**What to build:** An Objectives section (first dragon and first herald move there from Camp Pace) adding which team took first blood, first tower and first baron; the void grub split (3–0, 2–1, 1–2, 0–3 ...); the baron split; and average dragons, grubs, heralds, barons, towers and inhibitors per game by team, in all games / wins / losses. Firsts and splits are clickable into the filter stack. Atakhan is gone from the game (the payload now has `voidGator`), so it's left out.

**Blocked by:** 05

**Status:** done

- [x] Firsts and per-team totals from the match's `info.teams[].objectives` (`champion.first` is first blood, `horde` is grubs) (tested)
- [x] Grub and baron splits as "us–them", ordered from our best split down
- [x] Rows cached before these fields existed show no objective tables rather than "Nobody"

## Comments

- Done. Checked against 100 real games: grub and baron totals match the timeline's `ELITE_MONSTER_KILL` events. A grub nobody took has `killerTeamId` 300 and isn't counted for either team, so a game can be 1–1. Grubs are 3 per game on patches 16.20–16.21.
