"use strict";
// Item Path tab: scrub through a real Lillia game and watch the recommended build react. All the thinking is in
// item_engine.js; this file only draws. Also used by the offline export (item_path/export.py).
const IP = { data: null, game: null, minute: 0, whatIf: { enemies: {} }, opening: true, timer: null };
const IP_OPENING = [6653, 4633]; // Liandry's, Riftmaker: how this player starts
const IP_STATES = [[-1, "Behind"], [0, "Even"], [1, "Ahead"]];
const IP_FED = [[-1, "Shut down"], [0, "Even"], [1, "Fed"]];

// Pictures built into the exported page, which may be opened without internet: { items: { id: data URL }, champions:
// { id: [class of its picture sheet, style] } }. Anything missing comes from Riot's site.
let IP_ICONS = { items: {}, champions: {} };

const ipName = (id) => (IP.data.catalog[id] || {}).name || IP.data.names[id] || `Item ${id}`;
// Items carry data-item, which opens the tooltip below; champions keep the browser's own title.
const ipImg = (kind, id, label, cls) => {
  const attrs = kind === "item" ? { "data-item": id } : { title: label };
  const sheet = kind === "champion" && IP_ICONS.champions[id];
  if (sheet) return h("span", Object.assign({ class: `ip-icon ${sheet[0]} ${cls || ""}`, role: "img", "aria-label": label, style: sheet[1] }, attrs));
  return h("img", Object.assign({ class: `ip-icon ${cls || ""}`, alt: label,
  src: (kind === "item" && IP_ICONS.items[id]) || `https://ddragon.leagueoflegends.com/cdn/${IP.data.version}/img/${kind}/${id}.png`,
  onerror: (e) => e.target.replaceWith(h("span", Object.assign({ class: `ip-icon ip-noimg ${cls || ""}` }, attrs), label.slice(0, 3))) }, attrs));
};
const ipItem = (id, cls) => ipImg("item", id, ipName(id), cls);
const ipLabel = (id, text) => h("b", { "data-item": id }, text || ipName(id));
const ipChamp = (c, cls) => ipImg("champion", c === "FiddleSticks" ? "Fiddlesticks" : c, champName(c), cls);

// ---------- item tooltip: hover with a mouse, tap on a phone ----------
function ipTipHide() {
  const tip = $("#ip-tip");
  if (tip) tip.remove();
}
function ipTipShow(target) {
  ipTipHide();
  const id = target.dataset.item, about = (IP.data.about || {})[id];
  const tip = h("div", { id: "ip-tip", role: "tooltip" },
    h("div", { class: "ip-tiphead" }, h("b", null, ipName(id)), about && about.cost > 0 && h("span", null, `${about.cost} gold`)),
    about && about.stats.length > 0 && h("ul", null, about.stats.map((s) => h("li", null, s))),
    about && about.text.map(([heading, text]) => h("div", { class: heading ? "ip-tipname" : "" }, text)));
  document.body.append(tip);
  const r = target.getBoundingClientRect(), w = tip.offsetWidth, t = tip.offsetHeight, edge = 8;
  const below = r.bottom + 6 + t <= innerHeight - edge, above = r.top - 6 - t;
  tip.style.left = `${Math.max(edge, Math.min(r.left, innerWidth - w - edge))}px`;
  tip.style.top = `${below ? r.bottom + 6 : Math.max(edge, above)}px`;
}
const ipTipTarget = (e) => (e.target.closest && IP.data ? e.target.closest("[data-item]") : null);
document.addEventListener("pointerover", (e) => {
  if (e.pointerType !== "mouse") return;
  const t = ipTipTarget(e);
  if (t) ipTipShow(t); else ipTipHide();
});
document.addEventListener("click", (e) => { const t = ipTipTarget(e); if (t && t.isConnected) ipTipShow(t); else ipTipHide(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") ipTipHide(); });
document.addEventListener("scroll", ipTipHide, { capture: true, passive: true });

// Opens on the latest game, not the one looked at last time.
function ipShow(data) {
  IP.data = data;
  $("#ip-out").textContent = "";
  ipOpen(ipLatest(data));
}

const ipLatest = (data) => data.games.reduce((a, g) => (!a || g.start > a.start ? g : a), null);

function ipOpen(game) {
  ipStop();
  ipTipHide();
  IP.game = game || null;
  IP.whatIf = { enemies: {} };
  if (game) {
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

// A row of states. The lit one follows the game; clicking pins one, and clicking the pinned one lets go.
function ipStates(label, options, now, pinned, onpick, note) {
  return h("div", { class: "ip-seg", role: "group", "aria-label": label }, label && h("span", { class: "muted" }, label),
    options.map(([v, text]) => h("button", { type: "button", class: `small${v === now ? " on" : ""}${v === pinned ? " pinned" : ""}`, "aria-pressed": String(v === now),
      title: v === pinned ? "Pinned by you. Click to follow the game again." : "Click to pin this and see what changes",
      onclick: () => onpick(v === pinned ? null : v) }, text)),
    note && h("small", { class: "muted" }, note));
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
  const step = (by, text, label) => h("button", { type: "button", class: "small", "aria-label": label, title: `${label} (${by < 0 ? "left" : "right"} arrow key)`, onclick: () => ipStep(by) }, text);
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
    h("div", { class: "row" }, step(-1, "◀", "Back one minute"), play, step(1, "▶", "Forward one minute"), h("b", { id: "ip-clock" }), h("span", { id: "ip-lead" })),
    ipScrub(h("div", { class: "ip-scrub" },
      h("div", { class: "ip-track" },
        chart,
        h("div", { class: "ip-cursor", id: "ip-cursor" })),
      slider), slider),
    h("div", { class: "ip-marks", style: `height:${24 * (1 + Math.max(0, ...Object.values(stack)))}px` }, marks),
    h("div", { class: "muted ip-note" }, "Green is your team's gold lead, red is theirs. Icons are what you really bought."));
}

// The chart and the slider are one drag area: the slider's own thumb is too small to catch with a finger.
function ipScrub(area, slider) {
  let held = null;
  const go = (e) => {
    const box = $(".ip-track", area).getBoundingClientRect(), last = IP.game.times.length - 1;
    const minute = Math.max(1, Math.min(last, Math.round(1 + ((e.clientX - box.left) / box.width) * (last - 1))));
    if (minute === IP.minute) return;
    IP.minute = minute;
    ipUpdate();
  };
  const drop = (e) => { if (e.pointerId === held) held = null; };
  area.addEventListener("pointerdown", (e) => {
    if (e.button || held !== null) return;
    e.preventDefault(); // no text selection
    held = e.pointerId;
    try { area.setPointerCapture(held); } catch { /* the finger is already up */ }
    slider.focus({ preventScroll: true });
    ipStop();
    go(e);
  });
  area.addEventListener("pointermove", (e) => { if (e.pointerId === held) go(e); });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) area.addEventListener(type, drop);
  return area;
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

// One minute back or forward, from the buttons or the arrow keys. Stops playback.
function ipStep(by) {
  ipStop();
  ipTipHide();
  IP.minute = Math.max(1, Math.min(IP.game.times.length - 1, IP.minute + by));
  ipUpdate();
}
document.addEventListener("keydown", (e) => {
  const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key], out = $("#ip-out");
  if (!by || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || !IP.game || !out || !out.offsetParent) return;
  if (e.target.matches("select, textarea, input:not([type=range])") || $("dialog[open]")) return;
  e.preventDefault(); // the slider would otherwise move a second minute
  ipStep(by);
});

// "mine 20-11, +8 vs expected": how an item has done in this slot.
function ipRecord(slot, id) {
  const ev = IP.data.evidence, out = [];
  for (const [key, who] of [["mine", "You"], ["high", "Emerald+"], ["others", "Other Lillias"]]) {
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
  // What to buy next is on top and highlighted; what's already owned goes underneath.
  const owned = plan.owned.map((id, n) => h("li", { class: "owned" }, ipItem(id), h("div", null, ipLabel(id), h("div", { class: "muted" }, `Item ${n + 1}, owned`))));
  const bootId = plan.boots || plan.bootsRanked[0].id, bootRow = plan.bootsRanked.find((r) => r.id === bootId);
  const bestBoots = plan.bootsRanked[0];
  // Boots go after the first item and before the second, unless a full item is already affordable.
  const first = plan.path[0], bootsLater = !plan.boots && first && (!plan.owned.length || (st.me.saved || 0) >= ItemEngine.JUDGEMENT.fullItem);
  const when = !first ? "Boots" : bootsLater ? `Boots, finished after ${first.pick.name}${plan.owned.length ? ", which you can nearly or fully afford" : " (buy the basic 300g pair early)"}` : `Boots, before ${first.pick.name}`;
  const boots = h("li", { class: plan.boots ? "owned" : "" }, ipItem(bootId), h("div", null, ipLabel(bootId),
    h("div", { class: "muted" }, plan.boots
      ? (bestBoots.id === plan.boots ? "Boots, owned. Right pair for this game." : `Boots, owned. The engine prefers ${bestBoots.name}: ${bestBoots.reasons[0]}.`)
      : `${when}. ${ipSentence(bootRow.reasons)}`), h("div", null, ipRecord("boots", bootId))));
  plan.path.forEach((p, n) => slots.push(h("li", null, ipItem(p.pick.id), h("div", null,
    ipLabel(p.pick.id), h("span", { class: "muted" }, ` ${p.pick.cost}g${p.minute > st.minute ? `, around ${p.minute}:00` : ""}`),
    h("div", { class: "ip-why" }, `${p.fixed ? "Your opening. " : ""}${ipSentence(p.pick.reasons)}`),
    n === 0 && !p.fixed && p.options.length > 0 && h("div", { class: "muted" }, "Close call with ", p.options.map((o) => o.name).join(", "), ".")))));
  const todo = plan.boots ? slots : bootsLater ? [slots[0], boots, ...slots.slice(1)] : [boots, ...slots];
  if (todo.length) todo[0].className = "next";
  return h("div", { class: "card" }, h("h3", null, `Build path from ${st.minute}:00`),
    h("ol", { class: "ip-path" }, todo),
    (owned.length > 0 || plan.boots) && h("h4", null, "Already built"), h("ol", { class: "ip-path" }, owned, plan.boots && boots),
    h("p", { class: "muted ip-note" }, "The next item is for the fight right now. Each one after it is for the minute it's usually done by, with everyone's health, resists and levels grown as in a normal game. Who is ahead and what they have built stay as they are now, so expect the later ones to move."));
}

const ipSentence = (reasons) => { const t = reasons.join("; "); return `${t[0].toUpperCase()}${t.slice(1)}.`; };

// Two bars over the same items, each item once per bar; the small ones share the last block.
function ipShareBar(all, key) {
  const sorted = all.slice().sort((a, b) => b[key] - a[key]), shown = sorted.filter((r, n) => n === 0 || r[key] >= 0.07), rest = 1 - shown.reduce((a, r) => a + r[key], 0);
  return h("div", { class: "ip-confbar", role: "img", "aria-label": shown.map((r) => `${r.name} ${pct(r[key])}`).join(", ") },
    shown.map((r, n) => h("div", { class: n ? "" : "top", style: `flex:${r[key]} 1 0` }, ipItem(r.id), h("b", null, pct(r[key])))),
    rest >= 0.005 && h("div", { class: "rest", style: `flex:${Math.max(rest, 0.07)} 1 0` }, h("small", null, "Other"), h("b", null, pct(rest))));
}
function ipConfidence(choice, sure) {
  const all = choice.ranked.concat(choice.boots), lead = (key) => all.reduce((a, r) => (r[key] > a[key] ? r : a)), a = lead("conf"), b = lead("fight");
  if (!sure.buys) return h("div", null, h("div", { class: "ip-barname" }, "Fight math only"), ipShareBar(all, "fight"),
    h("p", { class: "muted ip-note" }, "No high-rank games for this spot yet, so there is nothing to compare with."));
  return h("div", null,
    h("div", { class: "ip-barname" }, "High-rank picks + fight math"), ipShareBar(all, "conf"),
    h("div", { class: "ip-barname" }, "Fight math only"), ipShareBar(all, "fight"),
    choice.boots.length > 0 && h("p", { class: "ip-note" }, h("b", null, `Boots next: ${pct(sure.boots)}. `),
      choice.slot === 1 ? "High-rank Lillias almost always finish an item first. The basic 300g pair can come before it."
        : choice.rich ? `You have enough gold and parts here to finish a full item, and that usually comes first. High-rank Lillias in that spot finished boots first ${pct(sure.boots)} of the time.`
          : `You can't finish a full item yet. High-rank Lillias who shopped with this little finished boots first ${pct(sure.boots)} of the time. The fight math can't see map speed, so it marks items down until boots are done.`),
    h("p", { class: "ip-note" }, a === b ? `Both favor ${a.name}.` : `They disagree: ${a.name} against ${b.name}.`),
    h("p", { class: "muted ip-note" }, `The top bar is how likely a high-rank Lillia is to finish each one next, from ${sure.buys} of their purchases at this point${sure.unfinished ? ` and ${sure.unfinished} they were clearly building when the game ended` : ""}. ${choice.boots.length ? "Boots lean toward games where a similar share of the enemy damage was magic. " : ""}Percentages in the list are from the top bar; the list's order is from the bottom one, with your usual opening first. Zhonya's stasis counts for half in the bottom bar, since you don't always press it.`));
}

function ipWoundsFrom(st) {
  const names = ItemEngine.woundsAllies(st).map(champName);
  return names.length ? ` ${names.join(" and ")} already ${names.length > 1 ? "cut" : "cuts"} healing. It doesn't stack, so yours only adds the enemies they aren't hitting.` : "";
}

function ipNext(st) {
  const g = IP.game, opening = IP.opening ? IP_OPENING : [], choice = ItemEngine.nextChoice(IP.data, st, opening);
  const nth = (n) => ["", "1st", "2nd", "3rd", "4th", "5th"][n];
  if (!choice) return h("div", { class: "card" }, h("h3", null, "Next item"), h("p", { class: "ip-note" }, "Your build is full."));
  const all = choice.ranked, sure = ItemEngine.addConfidence(choice, IP.data.evidence.high);
  const items = all.filter((r, n) => n < 7 || r.conf >= 0.05); // never leave out something good players often buy
  const boots = choice.boots.filter((r, n) => n < 2 || r.conf >= 0.05);
  for (const r of items.concat(boots)) { r.wOff = st.w * r.off; r.wDef = (1 - st.w) * r.def; }
  const best = Math.max(...items.concat(boots).map((r) => r.value));
  // What I really finished from here: the next item, and boots if they weren't done yet.
  const later = ipBuys(g).filter((b) => b.minute > st.minute), kind = (b) => (IP.data.catalog[b.id] || {}).pick;
  const real = later.find((b) => kind(b) === "item" || IP.data.finished.includes(b.id)) || {};
  const pair = (choice.boots.length && later.find((b) => kind(b) === "boots")) || {};
  const pairWhen = !pair.id ? "" : !real.id || pair.minute < real.minute ? "first" : pair.minute === real.minute ? "same" : "after";
  const realRow = all.find((r) => r.id === real.id), top = all.slice().sort((a, b) => b.score - a.score)[0], names = choice.owned.map(ipName);
  const row = (slot) => (r) => h("li", null, ipItem(r.id), h("div", null,
    h("div", null, ipLabel(r.id), h("span", { class: "muted" }, ` ${r.cost}g`), h("span", { class: "ip-conf" }, r.conf < 0.01 ? "<1%" : pct(r.conf)), (r.id === real.id || r.id === pair.id) && h("span", { class: "ip-tag" }, "you built this")),
    ipBar(r, best), h("div", { class: "ip-why" }, ipSentence(r.reasons)), h("div", null, ipRecord(slot, r.id))));
  const itemList = [boots.length > 0 && h("h4", null, `Item ${choice.slot}`), h("ol", { class: "ip-rank" }, items.map(row(String(choice.slot))))];
  const bootList = boots.length > 0 && [h("h4", null, "Boots"), h("ol", { class: "ip-rank" }, boots.map(row("boots")))];
  return h("div", { class: "card" }, h("h3", null, `Next item: your ${nth(choice.slot)}${boots.length ? ", or boots" : ""}`),
    h("p", { class: "ip-note" }, names.length ? `You own ${names.length > 1 ? `${names.slice(0, -1).join("; ")} and ` : ""}${names[names.length - 1]}. ` : "No finished items yet. ",
      choice.fixed && `Among items, ${items[0].name} leads because it's your usual opening${items[0].id === top.id ? "" : `; on its own the tool would pick ${top.name}`}. `,
      pairWhen === "first" && `You finished ${ipName(pair.id)} first. `,
      real.id ? `You bought ${ipName(real.id)}${pairWhen === "same" ? ` and ${ipName(pair.id)} on about the same trip` : ""}${!realRow || (choice.fixed && realRow === all[0]) ? "" : realRow === all[0] ? ", the engine's pick at this minute" : `, which scores ${pct(realRow.rel)} of the best item at this minute`}.` : `You didn't finish a ${nth(choice.slot)} item this game.`),
    ipConfidence(choice, sure),
    ItemEngine.orbCase(IP.data, st) && h("div", { class: "ip-case" }, ipItem(ItemEngine.ID.orb), h("p", { class: "ip-note" }, h("b", null, "Special case: "), ipLabel(ItemEngine.ID.orb),
      ` (800g). ${ItemEngine.orbCase(IP.data, st)} can heal a lot by now. It cuts healing by 40%, the same as Morellonomicon. Only worth it if their healing is deciding fights.`, ipWoundsFrom(st))),
    h("div", { class: "ip-legend muted" }, h("i", { class: "off" }), "Damage ", h("i", { class: "def" }), "Survival ", h("i", { class: "util" }), "Utility"),
    sure.boots > 0.5 ? [bootList, itemList] : [itemList, bootList],
    h("p", { class: "muted ip-note" }, `The list order comes from a fight model, not from win rates. It is value for gold, so a shorter bar can rank higher if it's cheaper. Records show wins–losses with the item in this slot (boots: in any slot), and points above or below the win chance your gold lead gave when you bought it. Grey means under 8 games.`));
}

const ipMixBar = (mix) => h("div", { class: "ip-bar mix", title: `${pct(mix[0])} physical, ${pct(mix[1])} magic, ${pct(mix[2])} true` },
  h("i", { class: "phys", style: `width:${100 * mix[0]}%` }), h("i", { class: "magic", style: `width:${100 * mix[1]}%` }), h("i", { class: "true", style: `width:${100 * mix[2]}%` }));

function ipEnemies(st) {
  const set = (i, patch) => {
    IP.whatIf.enemies[i] = Object.assign({}, IP.whatIf.enemies[i], patch);
    ipUpdate();
  };
  return h("div", { class: "card" }, h("h3", null, "Their team"),
    h("div", { class: "ip-mixhead" }, ipMixBar(st.mix), h("div", { class: "muted" },
      `${pct(st.mix[0])} physical, ${pct(st.mix[1])} magic, ${pct(st.mix[2])} true. Average ${Math.round(st.enemyHp)} health, ${Math.round(st.enemyMr)} magic resist.`)),
    h("p", { class: "muted ip-note" }, "Fed means at least 15% and 500 gold more than your player in the same role; shut down is the reverse. This follows the game. Click one to pin it."),
    h("ul", { class: "ip-enemies" }, st.enemies.map((e) => h("li", null, ipChamp(e.champion),
      h("div", { class: "ip-ebody" },
        h("div", null, h("b", null, champName(e.champion)), h("span", { class: "muted" }, ` ${e.kda.join("/")} · ${kfmt(e.gold)} gold · ${Math.round(e.mr)} MR · ${pct(e.share)} of the threat${e.crit >= 0.25 ? ` · ${pct(e.crit)} crit` : ""}${e.attackSpeed >= 0.4 ? ` · +${pct(e.attackSpeed)} attack speed` : ""}`)),
        h("div", { class: "ip-eitems" }, e.items.map((i) => ipItem(i, "small"))),
        h("div", { class: "ip-what" },
          ipStates("", IP_FED, e.state, e.override.state, (v) => set(e.index, { state: v })),
          h("button", { type: "button", class: `small${e.override.mr ? " on" : ""}`, "aria-pressed": String(!!e.override.mr), title: "What if they finish a 45 magic resist item", onclick: () => set(e.index, { mr: !e.override.mr }) }, "+45 MR")))))));
}

function ipTeam(st) {
  const kind = (mix) => (mix[1] >= 0.6 ? "mostly magic" : mix[0] >= 0.6 ? "mostly physical" : "mixed");
  const magic = st.allyMix[1];
  return h("div", { class: "card" }, h("h3", null, "Your team"),
    h("div", { class: "ip-mixhead" }, ipMixBar(st.allyMix), h("div", { class: "muted" },
      `Without you: ${pct(st.allyMix[0])} physical, ${pct(magic)} magic, ${pct(st.allyMix[2])} true.`)),
    h("p", { class: "muted ip-note" }, magic >= 0.5 ? "Your teammates deal mostly magic damage, so Bloodletter's Curse helps them too, once the enemies have magic resist."
      : magic >= 0.35 ? "A fair share of their damage is magic, so Bloodletter's Curse helps them too." : "They deal little magic damage, so Bloodletter's Curse is mostly for you."),
    h("ul", { class: "ip-enemies" }, st.allies.map((p) => h("li", null, ipChamp(p.champion),
      h("div", { class: "ip-ebody" },
        h("div", null, h("b", null, champName(p.champion)), h("span", { class: "muted" }, ` ${p.kda.join("/")} · ${kfmt(p.gold)} gold · ${pct(p.share)} of their damage, ${kind(p.mix)}`)),
        h("div", { class: "ip-eitems" }, p.items.map((i) => ipItem(i, "small"))))))));
}

function ipRead(st) {
  const word = (v) => ["behind", "about even", "ahead"][v + 1];
  return h("div", { class: "card" }, h("h3", null, "How it reads this moment"),
    h("p", { class: "ip-note" }, `You are ${word(st.myState)}; your team is ${word(st.teamState)}.`),
    h("div", { class: "ip-lean" }, h("span", null, "Survive"), h("div", null, h("i", { style: `left:${(100 * (st.w - 0.3)) / 0.42}%` })), h("span", null, "Damage")),
    h("ul", { class: "ip-list" }, st.why.length ? st.why.map((w) => h("li", null, w.text)) : h("li", null, "Nothing special: damage and survival count equally.")));
}

const IP_PETS = [1101, 1102, 1103];
function ipPets(st) {
  const g = IP.game, me = g.players.find((p) => p.me), rival = g.players.find((p) => !p.ally && p.role === "JUNGLE");
  const stage = (p) => (p.pet_grown && st.minute >= p.pet_grown ? `fully grown since ${p.pet_grown}:00` : "still growing");
  return h("div", { class: "card" }, h("h3", null, "Jungle pet"),
    rival && rival.pet && h("p", { class: "ip-note" }, `${champName(rival.champion)} took `, ipLabel(rival.pet), `, ${stage(rival)}.`),
    h("ul", { class: "ip-rank" }, IP_PETS.map((id) => h("li", null, ipItem(id), h("div", null,
      h("div", null, ipLabel(id), id === me.pet && h("span", { class: "ip-tag" }, "you took this")),
      id === me.pet && h("div", { class: "ip-why" }, `${stage(me)[0].toUpperCase()}${stage(me).slice(1)}.`),
      h("div", null, ipRecord("pet", id)))))),
    h("p", { class: "muted ip-note" }, "Records only. The pet isn't part of the item scores yet."));
}

// Who the three records stand for, so a small or lopsided sample is plain to see.
function ipSources() {
  const ev = IP.data.evidence, tiers = Object.entries(ev.high_tiers || {}).filter(([, n]) => n);
  return h("div", { class: "card" }, h("h3", null, "Whose records these are"), h("ul", { class: "ip-list" },
    h("li", null, h("b", null, "You: "), `${ev.games.mine} games on both accounts.`),
    ev.games.high && h("li", null, h("b", null, "Emerald+: "), `${ev.games.high} games by ${ev.high_players} players (`,
      tiers.map(([t, n]) => `${n} ${t[0]}${t.slice(1).toLowerCase()}`).join(", "), `).${ev.games.high < 200 ? " Still a small sample, so don't pick items from it yet." : ""}`),
    h("li", null, h("b", null, "Other Lillias: "), `${ev.games.others} older games, more than half from one player.`),
    h("li", null, h("b", null, "Item info: "), `patch ${IP.data.version}, saved here and refreshed when a new patch comes out.${(IP.data.patch_changes || []).length
      ? ` That patch changed ${IP.data.patch_changes.join(", ")}, so the fight math for ${IP.data.patch_changes.length > 1 ? "them" : "it"} may need an update.` : ""}`)));
}

// What the player's own games say, independent of the open match.
// Items from the third on that I build much more or much less often than Emerald+ players do.
function ipHabits() {
  const ev = IP.data.evidence, later = (group) => {
    const out = {};
    for (const slot of ["3", "4", "5"]) for (const [id, c] of Object.entries((group || {})[slot] || {})) out[id] = (out[id] || [0, 0, 0]).map((v, n) => v + c[n]);
    return out;
  };
  const mine = later(ev.mine), high = later(ev.high), count = (cells) => Object.values(cells).reduce((t, c) => t + c[0], 0), my = count(mine), their = count(high);
  if (my < 30 || their < 100) return null;
  const share = (cells, id, total) => (cells[id] || [0])[0] / total;
  const rows = [...new Set([...Object.keys(mine), ...Object.keys(high)])].map((id) => ({ id: Number(id), me: share(mine, id, my), them: share(high, id, their), c: mine[id] }))
    .filter((r) => Math.abs(r.me - r.them) >= 0.05).sort((x, y) => (y.me - y.them) - (x.me - x.them));
  return h("div", { class: "card" }, h("h3", null, "Your habits against high-rank Lillias"),
    h("p", { class: "muted ip-note" }, `Share of third, fourth and fifth items: yours from ${my}, theirs from ${their} by Emerald+ players. Only gaps of 5 points or more.`),
    h("div", { class: "ip-scroll" }, h("table", { class: "ip-table" }, h("thead", null, h("tr", null, ["Item", "You", "Emerald+", "Your record"].map((t) => h("th", null, t)))),
      h("tbody", null, rows.map((r) => {
        const diff = r.c && Math.round((100 * (r.c[1] - r.c[2])) / r.c[0]);
        return h("tr", null, h("td", null, ipLabel(r.id)), h("td", null, pct(r.me)), h("td", null, pct(r.them)),
          h("td", { class: !r.c || r.c[0] < 8 ? "muted" : "" }, r.c ? `${r.c[1]}–${r.c[0] - r.c[1]} (${diff > 0 ? "+" : ""}${diff})` : "–"));
      })))),
    h("p", { class: "muted ip-note" }, "The number in brackets is points above or below the win chance your gold lead gave. You run above it with most items, so compare items with each other, not with zero."));
}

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
  fill(out, ipMatches(), ipTimeline(), h("div", { class: "ip-controls", id: "ip-controls" }), h("div", { id: "ip-body" }), ipHabits(), ipLessons(), ipSources());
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
  const changed = IP.whatIf.me != null || IP.whatIf.team != null || Object.values(IP.whatIf.enemies).some((e) => e.state != null || e.mr);
  fill($("#ip-controls"),
    ipStates("You", IP_STATES, st.myState, IP.whatIf.me, (v) => { IP.whatIf.me = v; ipUpdate(); },
      IP.minute < 3 ? "too early to tell" : `${Math.abs(Math.round(100 * (st.ratio - 1)))}% ${st.ratio >= 1 ? "more" : "less"} gold than the average carry`),
    ipStates("Your team", IP_STATES, st.teamState, IP.whatIf.team, (v) => { IP.whatIf.team = v; ipUpdate(); }, `${signed(st.lead)} gold`),
    ipSegment("Opening", [[true, "Liandry's, Riftmaker"], [false, "Engine's choice"]], IP.opening, (v) => { IP.opening = v; ipUpdate(); }),
    changed && h("button", { type: "button", class: "small", onclick: () => { IP.whatIf = { enemies: {} }; ipUpdate(); } }, "Back to the real game"),
    h("p", { class: "muted ip-note ip-rules" }, "These follow the game as you drag. Lillia usually has about 5% more gold than the average carry (everyone but supports), so you count as ahead from 10% more and behind below level. Your team counts as ahead or behind past 500 gold. Click one to pin it as a what-if, and click it again to let go."));
  fill($("#ip-body"), h("div", { class: "ip-cols" }, h("div", null, ipPath(st, plan), ipRead(st), ipPets(st)), h("div", null, ipNext(st)), h("div", null, ipEnemies(st), ipTeam(st))));
}

// ---------- web UI only ----------
async function ipLoad(form) {
  const status = $("#ip-status");
  setStatus(status, "Loading", { busy: true });
  try {
    const params = { riot_id: form.riot_id.value.trim(), count: Number(form.count.value), match_id: form.match_id.value.trim() };
    const data = await runJob("item_path", params, { statusEl: status });
    saved.set("itempath:account", data.riot_id);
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
