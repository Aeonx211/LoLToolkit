"use strict";
// Item Path tab: scrub through a real Lillia game and watch the recommended build react. All the thinking is in
// item_engine.js; this file only draws. Also used by the offline export (item_path/export.py).
const IP = { data: null, game: null, minute: 0, whatIf: { me: 0, team: 0, enemies: {} }, opening: true, timer: null };
const IP_OPENING = [6653, 4633]; // Liandry's, Riftmaker: how this player starts
const IP_STATES = [[-1, "Behind"], [0, "As played"], [1, "Ahead"]];

const ipName = (id) => (IP.data.catalog[id] || {}).name || IP.data.names[id] || `Item ${id}`;
const ipImg = (kind, id, label, cls) => h("img", { class: `ip-icon ${cls || ""}`, alt: label, title: label,
  src: `https://ddragon.leagueoflegends.com/cdn/${IP.data.version}/img/${kind}/${id}.png`,
  onerror: (e) => e.target.replaceWith(h("span", { class: `ip-icon ip-noimg ${cls || ""}`, title: label }, label.slice(0, 3))) });
const ipItem = (id, cls) => ipImg("item", id, ipName(id), cls);
const ipChamp = (c, cls) => ipImg("champion", c === "FiddleSticks" ? "Fiddlesticks" : c, champName(c), cls);

function ipShow(data) {
  IP.data = data;
  $("#ip-out").textContent = "";
  const last = saved.get("itempath:match", "");
  ipOpen(data.games.find((g) => g.match_id === last) || data.games[0]);
}

function ipOpen(game) {
  ipStop();
  IP.game = game || null;
  IP.whatIf = { me: 0, team: 0, enemies: {} };
  if (game) {
    saved.set("itempath:match", game.match_id);
    IP.minute = Math.min(20, game.times.length - 1);
  }
  ipRender();
}

// ---------- pieces ----------
function ipMatches() {
  return h("div", { class: "ip-matches" }, IP.data.games.map((g) => h("button", {
    type: "button", class: `ip-match ${g.win ? "win" : "loss"}${g === IP.game ? " on" : ""}`, onclick: () => ipOpen(g),
    "aria-pressed": String(g === IP.game),
  }, h("b", null, g.win ? "Win" : "Loss"), ` ${g.kda.join("/")}`,
    h("small", null, `${new Date(g.start).toLocaleDateString(undefined, { month: "short", day: "numeric" })} · ${Math.round(g.duration_s / 60)} min`))));
}

function ipSegment(label, options, value, onpick) {
  return h("div", { class: "ip-seg", role: "group", "aria-label": label }, h("span", { class: "muted" }, label),
    options.map(([v, text]) => h("button", { type: "button", class: `small${v === value ? " on" : ""}`, "aria-pressed": String(v === value),
      onclick: () => onpick(v) }, text)));
}

function ipLeads(game) {
  return game.times.map((_, n) => Math.round(game.players.reduce((a, p) => a + (p.ally ? 1 : -1) * p.frames[n].gold, 0)));
}

// Minutes at which I finished an item or boots.
function ipBuys(game) {
  const me = game.players.find((p) => p.me), out = [];
  let before = [];
  me.frames.forEach((f, n) => {
    for (const i of f.items) {
      const c = IP.data.catalog[i];
      if (!before.includes(i) && ((c && c.pick) || IP.data.finished.includes(i) || ItemEngine.UPGRADED_BOOTS[i])) out.push({ minute: n, id: i });
    }
    before = f.items;
  });
  return out;
}

function ipTimeline() {
  const g = IP.game, max = g.times.length - 1, leads = ipLeads(g);
  // The range input's thumb stops short of both ends, so its track starts at minute 1 and is inset like the chart.
  const at = (m) => `${(100 * (m - 1)) / (max - 1)}%`;
  const chart = areaChart(g.times.slice(1).map((t) => t - g.times[1]), leads.slice(1), { width: 1000, height: 70, upColor: "var(--win)", downColor: "var(--loss)" });
  chart.setAttribute("preserveAspectRatio", "none");
  const slider = h("input", { type: "range", min: 1, max, step: 1, value: IP.minute, "aria-label": "Game minute",
    oninput: (e) => { ipStop(); IP.minute = Number(e.target.value); ipUpdate(); } });
  const play = h("button", { type: "button", class: "small", id: "ip-play", onclick: ipTogglePlay }, IP.timer ? "Pause" : "Play");
  const stack = {};
  const marks = ipBuys(g).map((b) => {
    const row = stack[b.minute] = (stack[b.minute] === undefined ? -1 : stack[b.minute]) + 1;
    const icon = ipItem(b.id, "ip-mark");
    icon.style.left = at(b.minute);
    icon.style.top = `${row * 24}px`;
    icon.title = `${ipName(b.id)}, bought by ${b.minute}:00`;
    return icon;
  });
  return h("div", { class: "card ip-time" },
    h("div", { class: "row" }, play, h("b", { id: "ip-clock" }), h("span", { id: "ip-lead" })),
    h("div", { class: "ip-track" },
      chart,
      h("div", { class: "ip-cursor", id: "ip-cursor" })),
    slider,
    h("div", { class: "ip-marks", style: `height:${24 * (1 + Math.max(0, ...Object.values(stack)))}px` }, marks),
    h("div", { class: "muted ip-note" }, "Green is your team's gold lead, red is theirs. Icons are what you really bought."));
}

function ipStop() {
  if (IP.timer) clearInterval(IP.timer);
  IP.timer = null;
  const b = $("#ip-play");
  if (b) b.textContent = "Play";
}
function ipTogglePlay() {
  if (IP.timer) return ipStop();
  if (IP.minute >= IP.game.times.length - 1) IP.minute = 1;
  IP.timer = setInterval(() => {
    if (IP.minute >= IP.game.times.length - 1) return ipStop();
    IP.minute += 1;
    ipUpdate();
  }, 900);
  $("#ip-play").textContent = "Pause";
}

// "mine 20-11, +8 vs expected": how an item has done in this slot.
function ipRecord(slot, id) {
  const ev = IP.data.evidence, out = [];
  for (const [key, who] of [["mine", "You"], ["others", "Other Lillias"]]) {
    const c = ((ev[key] || {})[slot] || {})[id];
    if (!c) continue;
    const diff = Math.round((100 * (c[1] - c[2])) / c[0]);
    out.push(h("span", { class: `ip-rec${c[0] < 8 ? " thin" : diff >= 5 ? " good" : diff <= -5 ? " bad" : ""}`,
      title: `${c[0]} games. Expected ${c[2].toFixed(1)} wins from the gold lead at purchase, got ${c[1]}.${c[0] < 8 ? " Too few games to lean on." : ""}` },
      `${who} ${c[1]}–${c[0] - c[1]} (${diff > 0 ? "+" : ""}${diff})`));
  }
  return out.length ? out : [h("span", { class: "ip-rec thin" }, "No games with it in this slot")];
}

function ipBar(r, best) {
  const part = (v, cls, label) => v > 0.004 && h("i", { class: cls, style: `width:${(70 * v) / best}%`, title: `${label} ${v.toFixed(2)}` });
  return h("div", { class: "ip-bar" }, part(r.wOff, "off", "Damage"), part(r.wDef, "def", "Survival"), part(r.util, "util", "Utility"));
}

function ipPath(st, plan) {
  const slots = [];
  const owned = plan.owned.map((id, n) => h("li", { class: "owned" }, ipItem(id), h("div", null, h("b", null, ipName(id)), h("div", { class: "muted" }, `Item ${n + 1}, owned`))));
  const bootId = plan.boots || plan.bootsRanked[0].id, bootRow = plan.bootsRanked.find((r) => r.id === bootId);
  const bestBoots = plan.bootsRanked[0];
  // Boots aren't scored against items, so say where they go: after the first item, before the second.
  const first = plan.path[0], bootsLater = !plan.boots && !plan.owned.length && first;
  const when = !first ? "Boots" : bootsLater ? `Boots, finished after ${first.pick.name} (buy the basic 300g pair early)` : `Boots, before ${first.pick.name}`;
  const boots = h("li", { class: plan.boots ? "owned" : "" }, ipItem(bootId), h("div", null, h("b", null, ipName(bootId)),
    h("div", { class: "muted" }, plan.boots
      ? (bestBoots.id === plan.boots ? "Boots, owned. Right pair for this game." : `Boots, owned. The engine prefers ${bestBoots.name}: ${bestBoots.reasons[0]}.`)
      : `${when}. ${ipSentence(bootRow.reasons)}`)));
  plan.path.forEach((p, n) => slots.push(h("li", { class: n === 0 ? "next" : "" }, ipItem(p.pick.id), h("div", null,
    h("b", null, p.pick.name), h("span", { class: "muted" }, ` ${p.pick.cost}g`),
    h("div", { class: "ip-why" }, `${p.fixed ? "Your opening. " : ""}${ipSentence(p.pick.reasons)}`),
    n === 0 && !p.fixed && p.options.length > 0 && h("div", { class: "muted" }, "Close call with ", p.options.map((o) => o.name).join(", "), ".")))));
  return h("div", { class: "card" }, h("h3", null, `Build from ${st.minute}:00`),
    plan.next && h("div", { class: "ip-buy" }, ipItem(plan.next.id), h("div", null,
      h("b", null, plan.next.finishes ? `Finish ${plan.next.name}` : `Buy ${plan.next.name}`),
      h("div", { class: "muted" }, `You have ${st.me.cash} gold.`))),
    h("ol", { class: "ip-path" }, owned, bootsLater ? [slots[0], boots, slots.slice(1)] : [boots, slots]),
    h("p", { class: "muted ip-note" }, "Later slots assume their items and stats stay as they are now, so expect them to move."));
}

const ipSentence = (reasons) => { const t = reasons.join("; "); return `${t[0].toUpperCase()}${t.slice(1)}.`; };

function ipThird(st) {
  const g = IP.game, me = g.players.find((p) => p.me), last = me.frames[me.frames.length - 1];
  const done = (items) => items.filter((i) => (IP.data.catalog[i] || {}).pick === "item" || IP.data.finished.includes(i));
  const order = ipBuys(g).map((b) => b.id).filter((i) => done([i]).length);
  const first2 = order.length >= 2 && !IP.opening ? order.slice(0, 2) : IP_OPENING;
  const boots = ItemEngine.ownedBoots(IP.data, st) || ItemEngine.rank(IP.data, st, first2, "boots")[0].id;
  const all = ItemEngine.rank(IP.data, st, first2.concat(boots), "item"), ranked = all.slice(0, 7);
  for (const r of ranked) { r.wOff = st.w * r.off; r.wDef = (1 - st.w) * r.def; }
  const best = Math.max(...ranked.map((r) => r.value));
  const from = Math.min(12, g.times.length - 1), spans = ItemEngine.slotTimeline(IP.data, g, IP.whatIf, first2, from), total = g.times.length - from;
  const real = order[2];
  const realRow = all.find((r) => r.id === real);
  return h("div", { class: "card" }, h("h3", null, "Third item"),
    h("p", { class: "ip-note" }, `After ${first2.map(ipName).join(" and ")}. `,
      real ? `You bought ${ipName(real)}${!realRow ? "" : realRow === all[0] ? ", the engine's pick at this minute" : `, which scores ${pct(realRow.rel)} of the best pick at this minute`}.` : "You didn't reach a third item this game."),
    h("div", { class: "ip-spans", "aria-label": "Best third item through the game" }, spans.map((sp) => h("button", {
      type: "button", class: st.minute >= sp.from && st.minute <= sp.to ? "on" : "", style: `flex:${sp.to - sp.from + 1} 1 0`,
      title: `${sp.pick.name}, ${sp.from}:00 to ${sp.to}:00`, onclick: () => { ipStop(); IP.minute = sp.from; ipUpdate(); } },
    ipItem(sp.pick.id), (sp.to - sp.from + 1) / total > 0.12 && h("small", null, `${sp.from}–${sp.to}m`)))),
    h("div", { class: "ip-legend muted" }, h("i", { class: "off" }), "Damage ", h("i", { class: "def" }), "Survival ", h("i", { class: "util" }), "Utility"),
    h("ol", { class: "ip-rank" }, ranked.map((r) => h("li", null, ipItem(r.id), h("div", null,
      h("div", null, h("b", null, r.name), h("span", { class: "muted" }, ` ${r.cost}g`), r.id === real && h("span", { class: "ip-tag" }, "you built this")),
      ipBar(r, best), h("div", { class: "ip-why" }, ipSentence(r.reasons)), h("div", null, ipRecord("3", r.id)))))),
    h("p", { class: "muted ip-note" }, "The order comes from a fight model, not from win rates. It is value for gold, so a shorter bar can rank higher if it's cheaper. Records show wins–losses with the item third, and points above or below the win chance your gold lead gave when you bought it. Grey means under 8 games."));
}

function ipEnemies(st) {
  const set = (i, patch) => {
    IP.whatIf.enemies[i] = Object.assign({}, IP.whatIf.enemies[i], patch);
    ipUpdate();
  };
  const mixBar = (mix) => h("div", { class: "ip-bar mix", title: `${pct(mix[0])} physical, ${pct(mix[1])} magic, ${pct(mix[2])} true` },
    h("i", { class: "phys", style: `width:${100 * mix[0]}%` }), h("i", { class: "magic", style: `width:${100 * mix[1]}%` }), h("i", { class: "true", style: `width:${100 * mix[2]}%` }));
  return h("div", { class: "card" }, h("h3", null, "Their team"),
    h("div", { class: "ip-mixhead" }, mixBar(st.mix), h("div", { class: "muted" },
      `${pct(st.mix[0])} physical, ${pct(st.mix[1])} magic, ${pct(st.mix[2])} true. Average ${Math.round(st.enemyHp)} health, ${Math.round(st.enemyMr)} magic resist.`)),
    h("ul", { class: "ip-enemies" }, st.enemies.map((e) => h("li", null, ipChamp(e.champion),
      h("div", { class: "ip-ebody" },
        h("div", null, h("b", null, champName(e.champion)), h("span", { class: "muted" }, ` ${e.kda.join("/")} · ${kfmt(e.gold)} gold · ${Math.round(e.mr)} MR · ${pct(e.share)} of the threat`)),
        h("div", { class: "ip-eitems" }, e.items.map((i) => ipItem(i, "small"))),
        h("div", { class: "ip-what" },
          [["fed", "Fed"], ["behind", "Shut down"]].map(([k, text]) => h("button", { type: "button", class: `small${e.override.state === k ? " on" : ""}`, "aria-pressed": String(e.override.state === k),
            onclick: () => set(e.index, { state: e.override.state === k ? null : k }) }, text)),
          h("button", { type: "button", class: `small${e.override.mr ? " on" : ""}`, "aria-pressed": String(!!e.override.mr), onclick: () => set(e.index, { mr: !e.override.mr }) }, "Buys MR")))))));
}

function ipRead(st) {
  const word = (v, a, b, c) => (v > 0.25 ? a : v < -0.25 ? c : b);
  return h("div", { class: "card" }, h("h3", null, "How it reads this moment"),
    h("p", { class: "ip-note" }, `You are ${word(st.mine, "ahead", "about even", "behind")}; your team is ${word(st.team, "ahead", "about even", "behind")} (${signed(st.lead)} gold).`),
    h("div", { class: "ip-lean" }, h("span", null, "Survive"), h("div", null, h("i", { style: `left:${(100 * (st.w - 0.3)) / 0.42}%` })), h("span", null, "Damage")),
    h("ul", { class: "ip-list" }, st.why.length ? st.why.map((w) => h("li", null, w.text)) : h("li", null, "Nothing special: damage and survival count equally.")));
}

// What the player's own games say, independent of the open match.
function ipLessons() {
  const ev = IP.data.evidence.mine["3"] || {}, groups = { "Ability power items": [0, 0, 0], "Jak'Sho": [0, 0, 0], "Magic resist only": [0, 0, 0], "Armor only": [0, 0, 0] };
  for (const [id, c] of Object.entries(ev)) {
    const t = (IP.data.catalog[id] || {}).stats;
    if (!t) continue;
    const key = t.ap ? "Ability power items" : t.armor && t.mr ? "Jak'Sho" : t.mr ? "Magic resist only" : "Armor only";
    c.forEach((v, n) => { groups[key][n] += v; });
  }
  return h("div", { class: "card" }, h("h3", null, `Your third items so far (${IP.data.evidence.games.mine} games, both accounts)`),
    h("div", { class: "ip-scroll" }, h("table", { class: "ip-table" }, h("thead", null, h("tr", null, ["Third item", "Record", "Expected", "Difference"].map((t) => h("th", null, t)))),
      h("tbody", null, Object.entries(groups).filter(([, c]) => c[0]).map(([k, c]) => {
        const diff = Math.round((100 * (c[1] - c[2])) / c[0]);
        return h("tr", null, h("td", null, k), h("td", null, `${c[1]}–${c[0] - c[1]}`), h("td", null, pct(c[2] / c[0])),
          h("td", { class: c[0] < 8 ? "muted" : diff >= 5 ? "win-text" : diff <= -5 ? "loss-text" : "" }, `${diff > 0 ? "+" : ""}${diff} pts`));
      })))),
    h("p", { class: "muted ip-note" }, "Small samples, so treat these as hints. Expected is the win chance from the gold lead at the moment of purchase."));
}

// ---------- drawing ----------
function ipRender() {
  const out = $("#ip-out");
  if (!IP.data) return;
  if (!IP.game) return fill(out, h("p", null, "No ranked Lillia games found for this account."));
  const scrolled = $(".ip-matches", out) ? $(".ip-matches", out).scrollTop : null;
  fill(out, ipMatches(), ipTimeline(), h("div", { class: "ip-controls", id: "ip-controls" }), h("div", { id: "ip-body" }), ipLessons());
  // Keep the game list where it was; on first load, bring the open game into view.
  const list = $(".ip-matches", out), on = $(".ip-match.on", list);
  list.scrollTop = scrolled !== null ? scrolled : on.offsetTop - list.offsetTop - 60;
  ipUpdate();
}

function ipUpdate() {
  const g = IP.game, st = ItemEngine.situation(IP.data, g, IP.minute, IP.whatIf);
  const plan = ItemEngine.plan(IP.data, st, IP.opening ? IP_OPENING : []);
  const slider = $("#ip-out input[type=range]");
  if (slider) slider.value = IP.minute;
  $("#ip-clock").textContent = `${IP.minute}:00`;
  const lead = ipLeads(g)[IP.minute], mark = $("#ip-lead");
  mark.textContent = Math.abs(lead) < 300 ? "Gold is even" : `${kfmt(lead)} gold ${lead > 0 ? "ahead" : "behind"}`;
  mark.className = lead > 300 ? "win-text" : lead < -300 ? "loss-text" : "muted";
  $("#ip-cursor").style.left = `${(100 * (g.times[IP.minute] - g.times[1])) / (g.times[g.times.length - 1] - g.times[1])}%`;
  const changed = IP.whatIf.me || IP.whatIf.team || Object.values(IP.whatIf.enemies).some((e) => e.state || e.mr);
  fill($("#ip-controls"),
    ipSegment("What if you were", IP_STATES, IP.whatIf.me, (v) => { IP.whatIf.me = v; ipUpdate(); }),
    ipSegment("and your team", IP_STATES, IP.whatIf.team, (v) => { IP.whatIf.team = v; ipUpdate(); }),
    ipSegment("Opening", [[true, "Liandry's, Riftmaker"], [false, "Engine's choice"]], IP.opening, (v) => { IP.opening = v; ipUpdate(); }),
    changed && h("button", { type: "button", class: "small", onclick: () => { IP.whatIf = { me: 0, team: 0, enemies: {} }; ipUpdate(); } }, "Back to the real game"));
  fill($("#ip-body"), h("div", { class: "ip-cols" }, h("div", null, ipPath(st, plan), ipRead(st)), h("div", null, ipThird(st)), h("div", null, ipEnemies(st))));
}

// ---------- web UI only ----------
async function ipLoad(form) {
  const status = $("#ip-status");
  setStatus(status, "Loading", { busy: true });
  try {
    const params = { riot_id: form.riot_id.value.trim(), count: Number(form.count.value), match_id: form.match_id.value.trim() };
    const data = await runJob("item_path", params, { statusEl: status });
    saved.set("itempath:account", data.riot_id);
    saved.set("itempath:match", "");
    setStatus(status, `${data.games.length} game${data.games.length === 1 ? "" : "s"} loaded.`);
    ipShow(data);
  } catch (e) {
    setStatus(status, e.message, { error: true });
  }
}

function ipInit() {
  const form = $("#ip-form"), accounts = (META && META.lillia_accounts) || [DEFAULT_RIOT_ID];
  $("#ip-accounts").replaceChildren(...accounts.map((a) => h("option", { value: a })));
  form.riot_id.value = saved.get("itempath:account", accounts[0]);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    withButton(form.querySelector("button.primary"), () => ipLoad(form));
  });
}
