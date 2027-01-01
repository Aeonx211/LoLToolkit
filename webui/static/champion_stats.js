"use strict";

// Champion Stats tab. The server returns one row per game (champion_stats/rows.py); every cut and the filter stack
// are computed here from those rows, so a click recalculates instantly (ADR 0002). Loaded after app.js and uses its
// helpers ($, h, fill, runJob, setStatus, withButton, saved, cache, timeAgo, champName, pct, META).

const CS_ROLES = ["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"];
const CS_ROLE_NAMES = { TOP: "Top", JUNGLE: "Jungle", MIDDLE: "Mid", BOTTOM: "ADC", UTILITY: "Support" };
const csRole = (role) => CS_ROLE_NAMES[role] || "no role";
const CS = { data: null, stack: [], sort: {}, minGames: 5, patchFrom: "", patchTo: "", objState: "all" };

// Game state when an objective first fell, from our team's gold lead at the minute before (rows' objective_leads).
// Objectives mostly go to the team already winning; comparing within one state asks whether taking it helped.
const CS_LEAD = 1000;
const CS_STATES = [["all", "Any time"], ["ahead", "Ahead"], ["even", "Even"], ["behind", "Behind"]];
const csState = (lead) => (lead >= CS_LEAD ? "ahead" : lead <= -CS_LEAD ? "behind" : "even");
const csLeadOk = (r, obj) => CS.objState === "all"
  || (r.objective_leads != null && r.objective_leads[obj] != null && csState(r.objective_leads[obj]) === CS.objState);
const csStateNote = () => `taken while ${CS.objState}`;

// ---------- cuts -------------------------------------------------------------------------------------------
// A cut groups games by `keys(row)` (a list, usually of one). `multi` cuts can hold several keys per game (e.g.
// "any item"), so selecting two of them means "both"; single-valued cuts swap their selection instead.
function csMainRole(rows) {
  const counts = {};
  for (const r of rows) counts[r.role] = (counts[r.role] || 0) + 1;
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || "";
}

const csName = (table, id) => (CS.data.names?.[table]?.[id]) || `#${id}`;
const csItem = (id) => csName("items", id);
const csRune = (id) => csName("runes", id);
const csTree = (id) => csName("trees", id);
const CS_SIDE = { us: "We took it", them: "They took it", none: "Nobody" };
const csGap = (r, mark) => (r.pace?.[mark] ? r.pace[mark][0] - r.pace[mark][1] : null);
const csPaceKey = (mark) => (r) => {
  const gap = csGap(r, mark);
  return gap == null ? [] : [gap > 0 ? "Ahead" : gap < 0 ? "Behind" : "Even"];
};
const one = (v) => (v == null || v === "" ? [] : [v]);
// Which team took a first; rows cached before the field existed have no key rather than "Nobody".
const csSideKey = (field) => (r) => (r[field] === undefined ? [] : [r[field] || "none"]);
// Our–their kill count of a team objective, e.g. "2–1" grubs; ordered from our best split down.
const csScore = (name) => (r) => (r.objectives?.[name] ? [r.objectives[name].join("–")] : []);
const csScoreOrder = (a, b) => {
  const [au, at] = a.key.split("–").map(Number), [bu, bt] = b.key.split("–").map(Number);
  return (bu - bt) - (au - at) || bu - au;
};
const CS_LENGTH_ORDER = ["<25", "25–30", "30–35", "35+"];

function csCuts(rows) {
  const mine = csMainRole(rows);
  const cut = (id, section, title, keys, label = String, extra = {}) => ({ id, section, title, short: title, keys, label, ...extra });
  const cuts = [cut("matchup", "matchups", `Matchup (vs enemy ${csRole(mine)})`, (r) => one(r.enemies[r.role]), champName,
                    { short: "Matchup" })];
  for (const role of CS_ROLES) {
    if (role !== mine) cuts.push(cut(`enemy:${role}`, "matchups", `Enemy ${csRole(role)}`, (r) => one(r.enemies[role]), champName));
  }
  for (const role of CS_ROLES) {
    if (role !== mine) cuts.push(cut(`ally:${role}`, "allies", `Ally ${csRole(role)}`, (r) => one(r.allies[role]), champName));
  }
  cuts.push(
    cut("path3", "builds", "3-item paths", (r) => (r.items.length >= 3 ? [r.items.slice(0, 3).join(",")] : []),
        (k) => k.split(",").map(csItem).join(" → "), { short: "Path", wide: true }),
    ...[0, 1, 2, 3, 4].map((i) => cut(`slot${i + 1}`, "builds", `Item ${i + 1}`, (r) => one(r.items[i]), csItem)),
    cut("item", "builds", "Any slot", (r) => r.items, csItem, { multi: true, short: "Has item" }),
    cut("boots", "builds", "Boots", (r) => one(r.boots), csItem),
    cut("pet", "builds", "Jungle pet", (r) => one(r.pet), csItem),
    cut("keystone", "runes", "Keystone", (r) => one(r.keystone), csRune),
    cut("primary", "runes", "Primary tree", (r) => one(r.primary_tree), csTree),
    cut("secondary", "runes", "Secondary tree", (r) => one(r.secondary_tree), csTree),
    cut("rune", "runes", "Individual runes", (r) => r.runes, csRune, { multi: true, short: "Rune" }),
    cut("page", "runes", "Full rune pages (used ≥ min games)", (r) => one(r.page),
        (k) => k.split("-").map((id) => CS.data.names?.shards?.[id] || csRune(id)).join(", "),
        { short: "Page", hideThin: true, wide: true }),
    // Camp pace only means something for a jungler (it compares against the enemy in your role).
    ...(mine === "JUNGLE" ? [
      cut("pace5", "pace", "Camp pace at 5:00", csPaceKey("5"), String, { short: "Pace 5:00" }),
      cut("pace10", "pace", "Camp pace at 10:00", csPaceKey("10"), String, { short: "Pace 10:00" })] : []),
    // `lead`: which first take the "Objectives taken while" toggle judges the game state at.
    cut("blood", "objectives", "First blood", csSideKey("first_blood"), (k) => CS_SIDE[k], { lead: "blood" }),
    cut("tower", "objectives", "First tower", csSideKey("first_tower"), (k) => CS_SIDE[k], { lead: "tower" }),
    cut("dragon", "objectives", "First dragon", csSideKey("first_dragon"), (k) => CS_SIDE[k], { lead: "dragon" }),
    cut("herald", "objectives", "First herald", csSideKey("first_herald"), (k) => CS_SIDE[k], { lead: "herald" }),
    cut("grubs", "objectives", "Void grubs (us–them)", csScore("grubs"), String,
        { short: "Grubs", order: csScoreOrder, lead: "grubs" }),
    cut("baron", "objectives", "First baron", csSideKey("first_baron"), (k) => CS_SIDE[k], { lead: "baron" }),
    cut("barons", "objectives", "Barons (us–them)", csScore("barons"), String,
        { short: "Barons", order: csScoreOrder, lead: "baron" }),
    cut("length", "length", "Game length (minutes)", (r) => one(r.length), String,
        { short: "Length", order: (a, b) => CS_LENGTH_ORDER.indexOf(a.key) - CS_LENGTH_ORDER.indexOf(b.key) }),
  );
  // An objective cut only holds games in the chosen state, in its table and as a filter alike.
  for (const c of cuts) {
    if (!c.lead) continue;
    const keys = c.keys;
    c.keys = (r) => (csLeadOk(r, c.lead) ? keys(r) : []);
  }
  return cuts;
}

const CS_SECTIONS = [["matchups", "Matchups"], ["allies", "Allies"], ["builds", "Builds"], ["runes", "Runes"],
                     ["pace", "Camp Pace"], ["objectives", "Objectives"], ["length", "Game Length"]];

const csCut = (id) => csCuts(CS.data.rows).find((c) => c.id === id);
const csMatches = (row, entry) => csCut(entry.cut).keys(row).includes(entry.key);

// Patches compare numerically ("15.9" < "15.10").
const csPatchNum = (p) => p.split(".").reduce((a, n) => a * 1000 + Number(n), 0);
const csPatches = () => [...new Set(CS.data.rows.map((r) => r.patch))].sort((a, b) => csPatchNum(a) - csPatchNum(b));

// The focus slice before the filter stack: the loaded games within the patch range.
function csSlice() {
  const from = CS.patchFrom ? csPatchNum(CS.patchFrom) : -Infinity, to = CS.patchTo ? csPatchNum(CS.patchTo) : Infinity;
  return CS.data.rows.filter((r) => csPatchNum(r.patch) >= from && csPatchNum(r.patch) <= to);
}

// Rows matching every stack entry, ignoring the entries of `skipCut` so a single-valued cut can still show (and
// swap to) its alternatives.
function csFiltered(skipCut = null) {
  const entries = CS.stack.filter((e) => e.cut !== skipCut);
  return csSlice().filter((r) => entries.every((e) => csMatches(r, e)));
}

// Lower bound of the 95% Wilson interval: a sample-size-aware win rate, so 2-0 doesn't outrank 30-15.
function csWilson(wins, games, z = 1.96) {
  if (!games) return 0;
  const p = wins / games, z2 = z * z;
  return (p + z2 / (2 * games) - z * Math.sqrt((p * (1 - p) + z2 / (4 * games)) / games)) / (1 + z2 / games);
}

function csComputeCut(cut) {
  // Δ and pick % compare within the games the cut can hold, so a state-filtered objective isn't measured against
  // games outside that state.
  const base = csFiltered(cut.multi ? null : cut.id).filter((r) => !cut.lead || csLeadOk(r, cut.lead));
  const baseWins = base.filter((r) => r.win).length;
  const baseWr = base.length ? baseWins / base.length : 0;
  const groups = new Map();
  for (const r of base) {
    for (const key of new Set(cut.keys(r))) {
      const g = groups.get(key) || { key, games: 0, wins: 0 };
      g.games += 1;
      if (r.win) g.wins += 1;
      groups.set(key, g);
    }
  }
  return [...groups.values()].map((g) => ({
    ...g, wr: g.wins / g.games, delta: g.wins / g.games - baseWr, pick: g.games / base.length,
    score: csWilson(g.wins, g.games),
  }));
}

// ---------- filter stack -------------------------------------------------------------------------------------
function csToggle(cut, key) {
  const i = CS.stack.findIndex((e) => e.cut === cut.id && e.key === key);
  if (i >= 0) CS.stack.splice(i, 1);
  else {
    if (!cut.multi) CS.stack = CS.stack.filter((e) => e.cut !== cut.id);
    CS.stack.push({ cut: cut.id, key });
  }
  csRender();
  csSaveView();
}

function csChips() {
  if (!CS.stack.length) return null;
  return h("div", { class: "cs-chips" },
    CS.stack.map((e) => {
      const cut = csCut(e.cut);
      const note = cut.lead && CS.objState !== "all" ? ` (${csStateNote()})` : "";
      return h("span", { class: "chip" }, `${cut.short}: ${cut.label(e.key)}${note}`,
        h("button", { class: "chip-x", title: "Remove", onclick: () => csToggle(cut, e.key) }, "×"));
    }),
    h("button", { class: "small", onclick: () => { CS.stack = []; csRender(); csSaveView(); } }, "Clear all"));
}

// ---------- rendering ----------------------------------------------------------------------------------------
const csSigned = (x) => `${x > 0 ? "+" : ""}${(x * 100).toFixed(1)}`;
const CS_COLUMNS = [
  ["label", "Name"], ["games", "Games"], ["wl", "W–L"], ["wr", "Win %"], ["delta", "Δ"], ["pick", "Pick %"],
  ["score", "Score"],
];

function csSummary(rows) {
  const games = rows.length;
  const wins = rows.filter((r) => r.win).length;
  const sum = (f) => rows.reduce((a, r) => a + f(r), 0);
  const kda = (sum((r) => r.kills) + sum((r) => r.assists)) / Math.max(1, sum((r) => r.deaths));
  const csMin = sum((r) => r.cs) / Math.max(1, sum((r) => r.duration_s) / 60);
  const stat = (label, value) => h("div", { class: "stat" }, h("div", { class: "muted" }, label), h("b", null, value));
  return h("div", { class: "cs-summary card" },
    stat("Games", games), stat("W–L", `${wins}–${games - wins}`), stat("Win %", games ? pct(wins / games) : "–"),
    stat("KDA", games ? kda.toFixed(2) : "–"), stat("CS", games ? Math.round(sum((r) => r.cs) / games) : "–"),
    stat("CS/min", games ? csMin.toFixed(1) : "–"));
}

function csTable(cut) {
  const stats = csComputeCut(cut).filter((s) => !cut.hideThin || s.games >= CS.minGames);
  if (!stats.length) return null;
  const sort = CS.sort[cut.id] || (cut.order ? { col: "order", dir: 1 } : { col: "score", dir: -1 });
  if (sort.col === "order") stats.sort(cut.order);
  const value = (s, col) => (col === "label" ? cut.label(s.key) : col === "wl" ? s.wins : s[col]);
  if (sort.col !== "order") {
    stats.sort((a, b) => {
      const va = value(a, sort.col), vb = value(b, sort.col);
      return (typeof va === "string" ? va.localeCompare(vb) : va - vb) * sort.dir || b.games - a.games;
    });
  }
  const setSort = (col) => {
    CS.sort[cut.id] = { col, dir: sort.col === col ? -sort.dir : col === "label" ? 1 : -1 };
    csRender();
    csSaveView();
  };
  const selected = (key) => CS.stack.some((e) => e.cut === cut.id && e.key === key);
  return h("div", { class: cut.wide ? "card cs-cut cs-span" : "card cs-cut" },
    h("h3", null, cut.title, cut.lead && CS.objState !== "all" ? h("span", { class: "chip" }, csStateNote()) : null),
    h("table", { class: "cs-table" },
      h("thead", null, h("tr", null, CS_COLUMNS.map(([col, label]) =>
        h("th", { class: sort.col === col ? "sorted" : null, onclick: () => setSort(col) },
          label, sort.col === col ? (sort.dir < 0 ? " ▾" : " ▴") : "")))),
      h("tbody", null, stats.map((s) => h("tr", {
        class: [s.games < CS.minGames ? "thin" : "", selected(s.key) ? "selected" : ""].join(" ").trim() || null,
        onclick: () => csToggle(cut, s.key),
      },
        h("td", null, cut.label(s.key)), h("td", null, s.games), h("td", null, `${s.wins}–${s.games - s.wins}`),
        h("td", null, pct(s.wr)),
        h("td", { class: s.delta > 0 ? "win-text" : s.delta < 0 ? "loss-text" : "muted" }, csSigned(s.delta)),
        h("td", null, pct(s.pick)), h("td", { class: "muted" }, Math.round(s.score * 100)))))));
}

// ---------- non-cut blocks -----------------------------------------------------------------------------------
const csAvg = (rows, f) => {
  const vals = rows.map(f).filter((v) => v != null);
  return vals.length ? vals.reduce((x, y) => x + y, 0) / vals.length : null;
};
const csFmt = (v, digits = 0) => (v == null ? "–" : v.toFixed(digits));
const csSplit = (rows) => [rows.filter((r) => r.win), rows.filter((r) => !r.win)];

// Most common vs highest win 3-item path, side by side; clicking one filters to it like a path3 row.
function csPaths(rows) {
  const cut = csCut("path3");
  const stats = csComputeCut(cut);
  if (!stats.length) return null;
  const common = [...stats].sort((a, b) => b.games - a.games || b.score - a.score)[0];
  const eligible = stats.filter((s) => s.games >= CS.minGames);
  const best = [...(eligible.length ? eligible : stats)].sort((a, b) => b.score - a.score)[0];
  const card = (title, s) => h("div", { class: "card cs-path", onclick: () => csToggle(cut, s.key) },
    h("div", { class: "muted" }, title), h("b", null, cut.label(s.key)),
    h("div", null, `${s.games} games · ${s.wins}–${s.games - s.wins} · ${pct(s.wr)} `,
      h("span", { class: s.delta > 0 ? "win-text" : s.delta < 0 ? "loss-text" : "muted" }, csSigned(s.delta))));
  return h("div", { class: "cs-paths" }, card("Most common", common), card("Highest win", best));
}

// Rune values: averages of each rune's var1-var3 in wins vs losses. Diagnostic only: values are higher in games
// that went well regardless of whether the rune helped.
function csRuneValues(rows) {
  const byRune = new Map();
  for (const r of rows) {
    for (const [id, vals] of Object.entries(r.rune_values || {})) {
      if (!byRune.has(id)) byRune.set(id, []);
      byRune.get(id).push({ win: r.win, vals });
    }
  }
  if (!byRune.size) return null;
  const labels = CS.data.names?.rune_labels || {};
  const verified = new Set((CS.data.names?.rune_labels_verified || []).map(String));
  const body = [];
  for (const [id, games] of byRune) {
    const known = labels[id];
    for (let i = 0; i < 3; i++) {
      // A slot without a label still shows, as its raw var, when the games have values for it.
      const label = known?.[i];
      if (!label && games.every((g) => !g.vals[i])) continue;
      const avg = (list) => csAvg(list, (g) => g.vals[i]);
      const wins = games.filter((g) => g.win), losses = games.filter((g) => !g.win);
      body.push(h("tr", null, h("td", null, csRune(id)),
        h("td", null, label || `var${i + 1}`, label && !verified.has(id) ? [" ", h("span", { class: "chip" }, "unverified")] : null),
        h("td", null, games.length), h("td", null, csFmt(avg(wins))), h("td", null, csFmt(avg(losses)))));
    }
  }
  return h("div", { class: "card cs-cut cs-wide" },
    h("h3", null, "Rune values"),
    h("p", { class: "muted" }, "Average per game. Higher in wins usually means the game went well, not that the rune is better."),
    h("table", { class: "cs-table static" },
      h("thead", null, h("tr", null, ["Rune", "Value", "Games", "Avg in wins", "Avg in losses"].map((t) => h("th", null, t)))),
      h("tbody", null, body)));
}

function csPaceTable(rows) {
  if (csMainRole(CS.data.rows) !== "JUNGLE") return null;
  const marks = ["3", "5", "8", "10"].filter((m) => rows.some((r) => r.pace?.[m]));
  if (!marks.length) return null;
  const [wins, losses] = csSplit(rows);
  const line = (label, f, digits = 1, signed = false) => h("tr", null, h("td", null, label),
    [rows, wins, losses].map((set) => {
      const v = csAvg(set, f);
      return h("td", { class: signed && v ? (v > 0 ? "win-text" : "loss-text") : null },
        v == null ? "–" : (signed && v > 0 ? "+" : "") + v.toFixed(digits));
    }));
  return h("div", { class: "card cs-cut cs-wide" },
    h("h3", null, "Camp pace vs enemy jungler"),
    h("p", { class: "muted" }, "Cumulative jungle monsters killed. Gap = yours − theirs."),
    h("table", { class: "cs-table static" },
      h("thead", null, h("tr", null, ["", "All games", "Wins", "Losses"].map((t) => h("th", null, t)))),
      h("tbody", null,
        marks.map((m) => [
          line(`${m}:00 you`, (r) => r.pace?.[m]?.[0]), line(`${m}:00 them`, (r) => r.pace?.[m]?.[1]),
          line(`${m}:00 gap`, (r) => csGap(r, m), 1, true)]),
        line("Jungle CS before 10:00", (r) => r.jungle_cs_10),
        line("Enemy jungle CS taken", (r) => r.enemy_jungle_kills))));
}

// Average objectives per game by team, in all games / wins / losses.
const CS_TEAM_OBJECTIVES = [["dragons", "Dragons"], ["grubs", "Void grubs"], ["heralds", "Heralds"],
                            ["barons", "Barons"], ["towers", "Towers"], ["inhibitors", "Inhibitors"]];
function csObjectiveTotals(rows) {
  const have = rows.filter((r) => r.objectives?.dragons);
  if (!have.length) return null;
  const [wins, losses] = csSplit(have);
  const side = (set, name, i) => csAvg(set, (r) => r.objectives[name]?.[i]);
  return h("div", { class: "card cs-cut cs-wide" },
    h("h3", null, "Objectives per game"),
    h("p", { class: "muted" }, "Average taken by your team – the enemy team. Whole games: the “Objectives taken while” toggle doesn't apply here."),
    h("table", { class: "cs-table static" },
      h("thead", null, h("tr", null, ["", "All games", "Wins", "Losses"].map((t) => h("th", null, t)))),
      h("tbody", null, CS_TEAM_OBJECTIVES.map(([name, label]) => h("tr", null, h("td", null, label),
        [have, wins, losses].map((set) => {
          const us = side(set, name, 0), them = side(set, name, 1);
          return h("td", { class: us == null || us === them ? null : us > them ? "win-text" : "loss-text" },
            `${csFmt(us, 1)} – ${csFmt(them, 1)}`);
        }))))));
}

const CS_EXTRAS = { builds: [csPaths], runes: [], pace: [csPaceTable], objectives: [csObjectiveTotals] };
const CS_EXTRAS_AFTER = { runes: [csRuneValues] };

// ---------- highlights ---------------------------------------------------------------------------------------
// Automatic findings for the games on screen. Win rates use add-one smoothing for the spread so 3–0 isn't treated
// as certain; z is the gap divided by its standard error.
const csSmooth = (wins, games) => (wins + 1) / (games + 2);
function csGapStats(a, b) {
  const wa = a.filter((r) => r.win).length, wb = b.filter((r) => r.win).length;
  const pa = csSmooth(wa, a.length), pb = csSmooth(wb, b.length);
  const gap = wa / a.length - wb / b.length;
  const variance = (pa * (1 - pa)) / a.length + (pb * (1 - pb)) / b.length;
  return { gap, variance, z: gap / Math.sqrt(variance), a: [wa, a.length], b: [wb, b.length] };
}

// Objectives: did taking it (1) vs the enemy taking it (0) go with winning, and does that survive comparing games
// that were in the same state (ahead / even / behind) when it fell? The adjusted gap is the inverse-variance
// weighted average of the within-state gaps.
const CS_HIGHLIGHT_OBJECTIVES = [
  ["First blood", "blood", (r) => r.first_blood], ["First tower", "tower", (r) => r.first_tower],
  ["First dragon", "dragon", (r) => r.first_dragon], ["First herald", "herald", (r) => r.first_herald],
  ["Void grubs (taking more than the enemy)", "grubs",
   (r) => (!r.objectives?.grubs ? null : r.objectives.grubs[0] > r.objectives.grubs[1] ? "us"
     : r.objectives.grubs[0] < r.objectives.grubs[1] ? "them" : null)],
  ["First baron", "baron", (r) => r.first_baron],
];
const CS_HIGHLIGHT_MIN_SIDE = 4;  // games needed on each side (overall, and per state to count that state)

function csObjectiveFinding([title, lead, side], rows) {
  const known = rows.filter((r) => r.objective_leads?.[lead] != null && (side(r) === "us" || side(r) === "them"));
  const us = known.filter((r) => side(r) === "us"), them = known.filter((r) => side(r) === "them");
  if (us.length < CS_HIGHLIGHT_MIN_SIDE || them.length < CS_HIGHLIGHT_MIN_SIDE) return null;
  const raw = csGapStats(us, them);
  let weight = 0, sum = 0, used = 0;
  const states = [];
  for (const state of ["ahead", "even", "behind"]) {
    const a = us.filter((r) => csState(r.objective_leads[lead]) === state);
    const b = them.filter((r) => csState(r.objective_leads[lead]) === state);
    if (a.length < 2 || b.length < 2) continue;
    const s = csGapStats(a, b);
    weight += 1 / s.variance;
    sum += s.gap / s.variance;
    used += a.length + b.length;
    states.push([state, s]);
  }
  const adj = weight ? { gap: sum / weight, z: sum / Math.sqrt(weight) } : null;
  return { title, lead, raw, adj, states, used };
}

const csRec = ([w, n]) => `${w}–${n - w}`;
const csPts = (gap) => `${gap > 0 ? "+" : ""}${Math.round(gap * 100)} pts`;

function csObjectiveLine(f) {
  const rawText = `${pct(f.raw.a[0] / f.raw.a[1])} when you took it (${csRec(f.raw.a)}) vs ${pct(f.raw.b[0] / f.raw.b[1])} when they did (${csRec(f.raw.b)})`;
  const perState = f.states.map(([state, s]) => `${state} ${csPts(s.gap)}`).join(", ");
  if (f.adj && f.adj.z >= 1.5 && f.adj.gap > 0) {
    const every = f.states.length >= 2 && f.states.every(([, s]) => s.gap > 0);
    return { kind: "good", text: [h("b", null, f.title), every ? ": helps whether you were ahead, even or behind. " : ": still helps at the same game state. ",
      rawText, `; at the same state ${csPts(f.adj.gap)} (${perState}).`] };
  }
  if (f.raw.z >= 2 && (!f.adj || f.adj.z < 1 || f.adj.gap < f.raw.gap / 2)) {
    return { kind: "warn", text: [h("b", null, f.title), ": mostly a sign you were already winning. ", rawText,
      f.adj ? `, but at the same game state only ${csPts(f.adj.gap)} (${perState}; ${f.used} games).` : "."] };
  }
  if (f.adj && f.adj.z <= -1.5) {
    return { kind: "bad", text: [h("b", null, f.title), ": taking it hasn't paid off at the same game state. ", rawText,
      `; at the same state ${csPts(f.adj.gap)} (${perState}).`] };
  }
  if (f.raw.z >= 2) {
    return { kind: "unclear", text: [h("b", null, f.title), ": can't tell yet whether it helps or you were already winning. ",
      rawText, f.adj ? `; at the same state ${csPts(f.adj.gap)} (${perState}), from too few comparable games.` : "."] };
  }
  return null;
}

// Other rows: win rate in the row's games vs the rest of the games on screen. At most one per table (two-value
// tables like camp pace are mirror images), strongest first, skipping a row whose games mostly are a stronger
// row's (the same item as "Item 3", "Has item" and in a path).
const csOverlap = (a, b) => {  // share of the smaller set's games that are in the other
  const inA = new Set(a);
  return b.filter((r) => inA.has(r)).length / Math.min(a.length, b.length);
};
function csRowFindings(rows, cuts) {
  const minGames = Math.max(CS.minGames, 6);
  const best = new Map();
  for (const cut of cuts) {
    if (cut.lead) continue;
    const groups = new Map();
    for (const r of rows) for (const key of new Set(cut.keys(r))) {
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    for (const [key, games] of groups) {
      const inRow = new Set(games), rest = rows.filter((r) => !inRow.has(r));
      if (games.length < minGames || rest.length < minGames) continue;
      const s = csGapStats(games, rest);
      if (Math.abs(s.z) < 1.8 || Math.abs(s.gap) < 0.12) continue;
      if (!best.has(cut.id) || Math.abs(s.z) > Math.abs(best.get(cut.id).s.z)) best.set(cut.id, { cut, key, s, games });
    }
  }
  const kept = [];
  for (const f of [...best.values()].sort((x, y) => Math.abs(y.s.z) - Math.abs(x.s.z))) {
    if (kept.length < 6 && !kept.some((k) => csOverlap(k.games, f.games) >= 0.8)) kept.push(f);
  }
  return kept;
}

function csHighlights(rows, cuts) {
  if (rows.length < 15) return null;
  const objectives = CS_HIGHLIGHT_OBJECTIVES.map((o) => csObjectiveFinding(o, rows)).filter(Boolean)
    .map(csObjectiveLine).filter(Boolean);
  const others = csRowFindings(rows, cuts);
  const icon = { good: "✓", warn: "⚠", bad: "✗", unclear: "?" };
  const items = [
    ...objectives.map((o) => h("li", { class: `cs-hl-${o.kind}` }, h("span", { class: "cs-hl-icon" }, icon[o.kind]), o.text)),
    ...others.map(({ cut, key, s }) => h("li", {
      class: `cs-hl-row ${s.gap > 0 ? "cs-hl-good" : "cs-hl-bad"}`, title: "Click to filter to these games",
      onclick: () => csToggle(cut, key),
    }, h("span", { class: "cs-hl-icon" }, s.gap > 0 ? "▲" : "▼"), h("b", null, `${cut.short}: ${cut.label(key)}`),
      ` ${pct(s.a[0] / s.a[1])} (${csRec(s.a)}) vs ${pct(s.b[0] / s.b[1])} in your other games`)),
  ];
  return h("div", { class: "card cs-highlights" },
    h("h3", null, "Highlights"),
    items.length ? h("ul", null, items) : h("p", { class: "muted" }, "Nothing stands out clearly in these games yet."),
    h("p", { class: "muted" }, `From the ${rows.length} games on screen. With this few games, treat these as leads to check, not proof; they follow your filters and patch range.`));
}

// What the columns, colours and toggle mean. Starts closed; the open state is remembered.
function csKey() {
  const item = (term, text) => h("li", null, h("b", null, term), ` ${text}`);
  const key = h("details", { class: "card cs-key" },
    h("summary", null, "Key: what the numbers mean"),
    h("ul", null,
      item("Games / W–L / Win %:", "games in that row, and how many you won."),
      item("Δ:", "that row's win % minus the win % of all games in the table. Green is better than usual, red worse."),
      item("Pick %:", "share of the table's games in that row."),
      item("Score:", "win rate adjusted for sample size (lower bound of the 95% Wilson interval), so 2–0 doesn't outrank 30–15. Tables sort by it unless you click a header."),
      item("Faded rows:", "fewer games than Min games; treat them as noise."),
      item("Click a row", "to filter every table to those games; click more rows to stack filters, × on a chip to remove one."),
      item("us–them:", "your team's count first, e.g. grubs 2–1 means your team took two and the enemy one."),
      item("Objectives taken while:", `limits the objective tables to games where your team was Ahead (≥ ${CS_LEAD} gold lead), Even (within ${CS_LEAD}) or Behind (≥ ${CS_LEAD} down) at the minute before that objective was first taken, by either team. Objectives usually go to the team already winning, so "Any time" mixes "it helped" with "we were winning anyway"; comparing We took it vs They took it within Even shows the objective's own effect better.`),
      item("Camp pace Ahead / Behind:", "your jungle monsters vs the enemy jungler's at that minute."),
      item("Highlights:", "found automatically. ✓ an objective that still goes with winning when you compare games in the same state; ⚠ one whose big win rate mostly comes from already being ahead; ? one with a big win rate but too few comparable games to tell which; ▲ / ▼ rows that win clearly more or less than your other games (click to filter). Only gaps unlikely to be chance at this sample size are shown.")));
  key.open = saved.get("champstats:key", "") === "open";
  key.addEventListener("toggle", () => saved.set("champstats:key", key.open ? "open" : ""));
  return key;
}

function csStateToggle() {
  return h("div", { class: "cs-toggle" }, h("span", { class: "muted" }, "Objectives taken while: "),
    CS_STATES.map(([state, label]) => h("button", {
      type: "button", class: CS.objState === state ? "small on" : "small",
      onclick: () => { CS.objState = state; csRender(); csSaveView(); },
    }, label)));
}

function csRender() {
  const out = $("#cs-out");
  if (!CS.data) return out.replaceChildren();
  const rows = csFiltered();
  const total = csSlice().length;
  const cuts = csCuts(CS.data.rows);
  const sections = CS_SECTIONS.map(([id, title]) => {
    const before = (CS_EXTRAS[id] || []).map((f) => f(rows)).filter(Boolean);
    const tables = cuts.filter((c) => c.section === id).map(csTable).filter(Boolean);
    const after = (CS_EXTRAS_AFTER[id] || []).map((f) => f(rows)).filter(Boolean);
    if (!before.length && !tables.length && !after.length) return null;
    return [id, title, h("section", { class: "cs-section", id: `cs-sec-${id}` }, h("h2", null, title), before,
                         h("div", { class: "cs-grid" }, tables), after)];
  }).filter(Boolean);
  fill(out,
    csKey(),
    h("nav", { class: "cs-jump" }, h("span", { class: "muted" }, "Jump to: "),
      sections.map(([id, title]) => h("a", { href: `#cs-sec-${id}` }, title))),
    csStateToggle(),
    csChips(),
    h("div", { class: "cs-banner muted" }, CS.stack.length ? `${rows.length} of ${total} games match` : `${total} games`,
      ` · ${CS.data.riot_id} on ${champName(CS.data.champion)}`),
    csSummary(rows),
    csHighlights(rows, cuts),
    sections.map((s) => s[2]));
}

// ---------- slice controls & persistence ------------------------------------------------------------------
function csSaveView() {
  saved.set("champstats:view", JSON.stringify({ stack: CS.stack, sort: CS.sort, minGames: CS.minGames,
                                                patchFrom: CS.patchFrom, patchTo: CS.patchTo, objState: CS.objState }));
}

function csRestoreView() {
  try {
    const v = JSON.parse(saved.get("champstats:view", "{}"));
    Object.assign(CS, { stack: v.stack || [], sort: v.sort || {}, minGames: v.minGames || 5,
                        patchFrom: v.patchFrom || "", patchTo: v.patchTo || "",
                        objState: CS_STATES.some(([s]) => s === v.objState) ? v.objState : "all" });
  } catch { /* corrupt entry: keep defaults */ }
  const known = new Set(csCuts(CS.data.rows).map((c) => c.id));
  CS.stack = CS.stack.filter((e) => known.has(e.cut));
}

function csFillPatches() {
  const form = $("#cs-form");
  const patches = csPatches();
  for (const [sel, value, blank] of [[form.patch_from, CS.patchFrom, "Oldest"], [form.patch_to, CS.patchTo, "Newest"]]) {
    sel.replaceChildren(h("option", { value: "" }, blank), ...patches.map((p) => h("option", { value: p }, p)));
    sel.value = patches.includes(value) ? value : "";
  }
  CS.patchFrom = form.patch_from.value;
  CS.patchTo = form.patch_to.value;
  form.min_games.value = CS.minGames;
  csSyncAllPatches();
}

// "All patches" is a shortcut for Oldest → Newest, so it's only clickable while a narrower range is set.
function csSyncAllPatches() {
  $("#cs-form").all_patches.disabled = !CS.patchFrom && !CS.patchTo;
}

// ---------- loading -----------------------------------------------------------------------------------------
async function csLoad(form) {
  const status = $("#cs-status");
  const params = { riot_id: form.riot_id.value.trim(), champion: form.champion.value.trim(), queue: form.queue.value };
  saved.set("riot_id", params.riot_id);
  setStatus(status, "Starting...", { busy: true });
  try {
    const data = await runJob("champion_stats", params, { statusEl: status });
    CS.data = data;
    CS.stack = [];
    csFillPatches();
    csSaveView();
    cache.set("champstats", data);
    setStatus(status, data.rows.length ? `${data.rows.length} games loaded.` : `No ${params.champion} games found.`);
    csRender();
  } catch (e) {
    setStatus(status, e.message, { error: true });
  }
}

function csInit() {
  const form = $("#cs-form");
  const cached = cache.get("champstats");
  const tracked = (META && META.tracked_players && META.tracked_players[0]) || { riot_id: DEFAULT_RIOT_ID, champion: "Lillia" };
  form.riot_id.value = cached?.riot_id || tracked.riot_id;
  form.champion.value = cached?.champion || tracked.champion;
  form.queue.value = cached?.queue || "solo";
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    withButton(form.querySelector("button.primary"), () => csLoad(form));
  });
  csWireSlice(form);
  if (cached?.rows && cached.names) {  // rows cached before the build/rune fields existed can't render
    csShow(cached);
    setStatus($("#cs-status"), `Showing ${cached.rows.length} cached games from ${timeAgo(cached.savedAt)}. Click Load to refresh.`);
  }
}

// Patch range and min games apply instantly. Shared with the offline export (champion_stats/export.py).
function csWireSlice(form) {
  const onSlice = () => {
    CS.patchFrom = form.patch_from.value;
    CS.patchTo = form.patch_to.value;
    CS.minGames = Math.max(1, Number(form.min_games.value) || 5);
    csSyncAllPatches();
    csSaveView();
    if (CS.data) csRender();
  };
  form.patch_from.addEventListener("change", onSlice);
  form.patch_to.addEventListener("change", onSlice);
  form.all_patches.addEventListener("click", () => {
    form.patch_from.value = "";
    form.patch_to.value = "";
    onSlice();
  });
  csSyncAllPatches();
  // "input", not "change": a change event fires on blur, and re-rendering then would swallow the click that blurred it.
  form.min_games.addEventListener("input", onSlice);
}

// Show loaded rows with the last saved view (filter stack, sort, patch range, min games).
function csShow(data) {
  CS.data = data;
  csRestoreView();
  csFillPatches();
  csRender();
}
