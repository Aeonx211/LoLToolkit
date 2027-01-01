"use strict";
// Behaviour of the browser's item engine on a made-up game. Run by test_item_path.py, or: node tests/test_item_engine.js
const assert = require("assert");
const path = require("path");
const E = require(path.join(__dirname, "..", "webui", "static", "item_engine.js"));
const data = JSON.parse(require("fs").readFileSync(process.argv[2], "utf8"));
const { ID } = E;

const TEAMS = {
  ad: ["Zed", "Talon", "Jinx", "Garen", "Leona"], ap: ["Ahri", "Karthus", "Velkoz", "Malphite", "Soraka"],
};
function game(enemies, { mine = 9000, theirs = 9000, mr = 50, hp = 2400, items = [], cash = 1300 } = {}) {
  const frame = (o) => [0, 1].map(() => Object.assign({ lvl: 12, gold: 9000, cash: 0, hp: 2200, armor: 70, mr: 50, ap: 0, kda: [3, 3, 3], items: [], dmg: [0, 0, 0] }, o));
  const roles = ["TOP", "MIDDLE", "BOTTOM", "JUNGLE", "UTILITY"];
  const allies = ["Garen", "Ahri", "Jinx", "Lillia", "Leona"].map((champion, i) => ({ champion, role: roles[i], ally: true, me: champion === "Lillia",
    frames: frame(champion === "Lillia" ? { gold: mine, items, cash } : {}) }));
  return { times: [0, 60], players: allies.concat(enemies.map((champion, i) => ({ champion, role: roles[i], ally: false, me: false, frames: frame({ gold: theirs, mr, hp }) }))) };
}
const at = (g, whatIf) => E.situation(data, g, 1, whatIf);
const open = [ID.liandry, ID.rift];
const scores = (st, kind) => Object.fromEntries(E.rank(data, st, open, kind || "item").map((r) => [r.id, r.score]));

const tests = {
  "armor against physical teams, magic resist against magic teams"() {
    const ad = scores(at(game(TEAMS.ad))), ap = scores(at(game(TEAMS.ap)));
    assert(ad[ID.zhonya] > ad[ID.banshee] && ap[ID.banshee] > ap[ID.zhonya]);
    const adB = scores(at(game(TEAMS.ad)), "boots"), apB = scores(at(game(TEAMS.ap)), "boots");
    assert(adB[ID.steel] > adB[ID.mercs] && apB[ID.mercs] > apB[ID.steel]);
  },
  "penetration gains value as they buy magic resist"() {
    const low = scores(at(game(TEAMS.ad, { mr: 40 }))), high = scores(at(game(TEAMS.ad, { mr: 130 })));
    assert(high[ID.void] / high[ID.shadow] > low[ID.void] / low[ID.shadow]);
  },
  "anti-heal waits for late or fed healers, and the Orb does it before the last slots"() {
    const four = [...open, ID.zhonya, ID.rylai];
    const util = (st, build) => E.rank(data, st, build, "item").find((r) => r.id === ID.morello).util;
    const long = (team, whatIf) => at(game(team, { items: four }), whatIf);
    const fedHealer = { enemies: Object.fromEntries(at(game(TEAMS.ap)).enemies.map((e) => [e.index, { state: 1 }])) };
    const calm = long(TEAMS.ap, { enemies: Object.fromEntries(Object.keys(fedHealer.enemies).map((k) => [k, { state: 0 }])) }), fed = long(TEAMS.ap, fedHealer); // Soraka
    assert(fed.wounds > calm.wounds);
    assert(util(fed, four) > util(fed, open) && util(fed, open) === 0);
    assert(Math.abs(util(long(TEAMS.ad, fedHealer), four)) < 0.001); // nobody heals; it can sit a hair into the low-damage penalty
    assert(E.orbCase(data, fed) && !E.orbCase(data, { ...fed, me: { ...fed.me, items: [...four, ID.orb] } }));
  },
  "standing moves the damage and survival weights"() {
    const g = game(TEAMS.ad), w = (whatIf) => at(g, whatIf).w;
    assert(w({ me: 1, team: 1 }) > w({}), "both ahead leans to damage");
    assert(w({ me: 1, team: -1 }) < w({ me: 1, team: 1 }), "carrying a losing team means staying alive");
    assert(w({ me: -1, team: 1 }) < w({}), "behind on a winning team plays for the others");
  },
  "price counts the same when behind"() {
    const price = (whatIf) => { const r = E.rank(data, at(game(TEAMS.ad), whatIf), open, "item").find((x) => x.id === ID.zhonya); return (r.value / r.score).toFixed(9); };
    assert.strictEqual(price({ me: -1 }), price({ me: 1 }));
  },
  "ahead, damage gains on pure resists; behind on a winning team it's the reverse"() {
    const g = game(TEAMS.ap), edge = (whatIf) => { const s = scores(at(g, whatIf)); return s[ID.shadow] / s[ID.kaenic]; };
    assert(edge({ me: 1, team: 1 }) > edge({}) && edge({ me: -1, team: 1 }) < edge({}));
  },
  "a tough assassin or mage is no frontline, a tough fighter is"() {
    const g = game(TEAMS.ad), ally = (champion, tag) => { // everyone else is squishy, and the other frontliners are gone
      const d = { ...data, profiles: { ...data.profiles, Leona: { ...data.profiles.Ahri }, Garen: { ...data.profiles.Ahri }, [champion]: { ...data.profiles.Ahri, tags: [tag] } } };
      const players = g.players.map((p) => (p.ally && p.champion === champion ? { ...p, frames: p.frames.map((f) => ({ ...f, hp: 5000 })) } : p));
      return E.situation(d, { ...g, players }, 1);
    };
    const fighter = ally("Garen", "Fighter"), assassin = ally("Garen", "Assassin"), mage = ally("Garen", "Mage");
    assert.deepStrictEqual([fighter, assassin, mage].map((s) => s.frontline.length), [1, 0, 0]);
    assert(assassin.w < fighter.w, "with nobody in front, survival counts for more");
  },
  "Cosmic Drive's speed is worth what the same speed is worth elsewhere"() {
    const st = at(game(TEAMS.ad)), plain = { ...data, catalog: { ...data.catalog, [ID.cosmic]: { ...data.catalog[ID.cosmic], stats: {} } } };
    const before = E.evaluate(plain, st, open), after = E.evaluate(plain, st, [...open, ID.cosmic]), speed = after.stats.speed - before.stats.speed;
    assert(Math.abs(speed - 35 / 330) < 1e-9);
    const worth = (s) => 1 + E.JUDGEMENT.speedValue * s;
    assert(Math.abs(after.offence / before.offence - worth(after.stats.speed) / worth(before.stats.speed)) < 1e-9);
  },
  "only part of the casts that haste allows really happen"() {
    const st = at(game(TEAMS.ad)), J = E.JUDGEMENT, used = J.hasteUsed;
    const hasty = (haste) => ({ ...data, catalog: { ...data.catalog, [ID.cosmic]: { ...data.catalog[ID.cosmic], stats: { haste } } } });
    const dmg = (haste) => E.evaluate(hasty(haste), st, [...open, ID.cosmic]).offence;
    const gain = dmg(25) / dmg(0);
    assert(gain > 1);
    try { J.hasteUsed = 1; assert(dmg(25) / dmg(0) > gain); } finally { J.hasteUsed = used; }
  },
  "states follow the gold as the game goes on, unless pinned"() {
    const g = game(TEAMS.ad), zed = 5;
    g.times = [0, 60, 120, 180, 240];
    for (const p of g.players) p.frames = [0, 1, 2, 3, 4].map(() => Object.assign({}, p.frames[0]));
    g.players.find((p) => p.me).frames[4].gold = 12000;
    g.players[zed].frames[4].gold = 11000;
    const read = (m, whatIf) => { const s = E.situation(data, g, m, whatIf); return [s.myState, s.teamState, s.enemies[0].state]; };
    assert.deepStrictEqual([read(3), read(4)], [[-1, 0, 0], [1, 1, 1]]);
    assert.deepStrictEqual(read(4, { me: -1, team: -1, enemies: { [zed]: { state: 0 } } }), [-1, -1, 0]);
    // Pinning what is already true changes nothing.
    assert.strictEqual(E.situation(data, g, 4, { me: 1, team: 1, enemies: { [zed]: { state: 1 } } }).w, E.situation(data, g, 4, {}).w);
  },
  "later items in a path are for a grown-up game, and who is ahead stays the same"() {
    const st = at(game(TEAMS.ad, { hp: 700, mr: 31 })), then = st.later(30), path = E.plan(data, st, open).path;
    assert(then.enemyHp > st.enemyHp + 1500 && then.enemyMr > st.enemyMr + 30 && then.me.lvl > st.me.lvl);
    assert.deepStrictEqual([then.w, then.myState, then.teamState], [st.w, st.myState, st.teamState]);
    assert.strictEqual(st.later(st.minute), null);
    assert(path[0].minute === st.minute && path.slice(1).every((p, n) => p.minute > path[n].minute), "the next item is for right now");
  },
  "the next choice follows the items really owned"() {
    const choice = (items) => E.nextChoice(data, at(game(TEAMS.ad, { items })), open);
    assert.deepStrictEqual([choice([]).slot, choice([]).fixed, choice([]).ranked[0].id], [1, true, ID.liandry]);
    assert.deepStrictEqual([choice([ID.liandry]).slot, choice([ID.liandry]).ranked[0].id], [2, ID.rift]);
    const swapped = choice([ID.liandry, ID.rylai]), rookern = (c) => c.ranked.find((r) => r.id === ID.kaenic).off;
    assert(swapped.slot === 3 && !swapped.fixed);
    assert(rookern(choice(open)) > 0 && rookern(swapped) === 0, "health only adds damage through Riftmaker");
    const fourth = choice([...open, ID.zhonya]);
    assert(fourth.slot === 4 && !fourth.ranked.some((r) => r.id === ID.zhonya));
    assert.strictEqual(choice([...open, ID.zhonya, ID.jaksho, ID.banshee]), null);
    for (const items of [[], [ID.blackfire], open, [...open, ID.zhonya]]) { // both columns must agree
      const c = choice(items), p = E.plan(data, at(game(TEAMS.ad, { items })), open).path.find((x) => x.slot === c.slot);
      assert.strictEqual(p.pick.id, c.ranked[0].id);
    }
  },
  "long fights are what make Riftmaker and Liandry's good"() {
    const J = E.JUDGEMENT, was = J.fightSeconds;
    const rel = (seconds, id, items) => { J.fightSeconds = seconds; return E.nextChoice(data, at(game(TEAMS.ad, { items })), []).ranked.find((r) => r.id === id).rel; };
    try {
      assert(rel(12, ID.rift, [ID.liandry]) > rel(4, ID.rift, [ID.liandry]));
      assert(rel(12, ID.liandry, []) >= rel(4, ID.liandry, []));
    } finally { J.fightSeconds = was; }
  },
  "Bloodletter's doesn't claim to help the team when they have little magic resist"() {
    const why = (mr) => E.rank(data, at(game(TEAMS.ad, { mr })), open, "item").find((r) => r.id === ID.blood).reasons.join();
    assert(!why(40).includes("magic"));
  },
  "Bloodletter's is worth more with teammates who deal magic damage"() {
    const blood = (champions, item) => { const g = game(TEAMS.ad, { mr: 80 }); g.players.filter((p) => p.ally && !p.me).forEach((p, n) => { p.champion = champions[n]; if (item) for (const f of p.frames) f.items = [item]; });
      const st = at(g); return { st, r: E.rank(data, st, open, "item").find((r) => r.id === ID.blood) }; };
    const mages = blood(["Ahri", "Karthus", "Velkoz", "Soraka"]), fighters = blood(["Zed", "Talon", "Jinx", "Garen"]);
    assert(mages.st.allyMix[1] > 0.6 && fighters.st.allyMix[1] < 0.3 && mages.r.util > 2 * fighters.r.util);
    assert(mages.r.reasons.some((t) => t.includes("your team's magic damage")));
    assert.strictEqual(blood(["Ahri", "Karthus", "Velkoz", "Soraka"], ID.blood).r.util, 0); // a teammate already brings it
  },
  "Frozen Heart helps the team against attackers, and teammates' anti-heal is noticed"() {
    const util = (team) => E.rank(data, at(game(team)), open, "item").find((r) => r.id === ID.frozen).util;
    assert(util(TEAMS.ad) > util(TEAMS.ap));
    const g = game(TEAMS.ap);
    assert.deepStrictEqual(E.woundsAllies(at(g)), []);
    for (const f of g.players[0].frames) f.items = [3076];
    assert.deepStrictEqual(E.woundsAllies(at(g)), [g.players[0].champion]);
  },
  "a fed mage makes Kaenic Rookern worth it, a fed marksman doesn't"() {
    const rel = (team, champion) => { const g = game(team), i = g.players.findIndex((p) => !p.ally && p.champion === champion);
      for (const f of g.players[i].frames) f.dmg = TEAMS.ap.includes(champion) ? [0, 60000, 0] : [60000, 0, 0];
      const pin = at(g, { enemies: { [i]: { state: 1 } } }); assert.strictEqual(pin.fedCarry.champion, champion);
      return [pin, at(g, { enemies: { [i]: { state: 0 } } })].map((st) => E.rank(data, st, open, "item").find((r) => r.id === ID.kaenic).rel); };
    const [fedMage, calmMage] = rel(TEAMS.ap, "Ahri"), [fedShooter] = rel(TEAMS.ad, "Jinx");
    assert(fedMage > calmMage && fedMage > fedShooter);
  },
  "the penalty for adding no damage fades out instead of stopping at a line"() {
    const was = E.JUDGEMENT.needsDamage, st = at(game(TEAMS.ad)), ids = [ID.randuin, ID.despair, ID.rylai];
    const read = () => { const r = E.rank(data, st, open, "item"); return ids.map((id) => r.find((x) => x.id === id)); };
    const now = read(); let free;
    try { E.JUDGEMENT.needsDamage = 0; free = read(); } finally { E.JUDGEMENT.needsDamage = was; }
    const cost = now.map((r, i) => free[i].util - r.util);
    assert(Math.abs(cost[0] - was) < 1e-9, "no damage pays in full");
    assert(now[1].off > 0.05 && now[1].off < 0.1 && cost[1] > was * 0.7, "a sliver of damage doesn't buy a way out");
    assert(now[2].off > 0.15 && Math.abs(cost[2]) < 1e-9, "real damage pays nothing");
  },
  "after the first item, damage with no health or resists costs her something"() {
    const util = (build, id) => E.rank(data, at(game(TEAMS.ad)), build, "item").find((r) => r.id === id).util, was = E.JUDGEMENT.needsBody;
    const read = () => [util(open, ID.blackfire), util(open, ID.shadow), util(open, ID.cosmic), util([], ID.blackfire)];
    const now = read(); let before;
    try { E.JUDGEMENT.needsBody = 0; before = read(); } finally { E.JUDGEMENT.needsBody = was; }
    assert(now[0] < before[0] && now[1] < before[1], "Torch and Shadowflame");
    assert.deepStrictEqual(now.slice(2), before.slice(2), "not Cosmic Drive, which has health, and not a first item");
  },
  "stasis I might not press counts for half in my ranking, and not in the high-rank bar"() {
    const g = game(TEAMS.ad, { items: open }), pick = (used) => { const c = E.nextChoice(data, { ...at(g), ...(used == null ? {} : { stasisUsed: used }) }, open);
      E.addConfidence(c, {}); return c.ranked.find((r) => r.id === ID.zhonya); };
    const [none, half, full] = [pick(0), pick(), pick(1)];
    assert(none.def < half.def && half.def < full.def && half.fight < full.fight);
    assert(Math.abs(half.conf - full.conf) < 1e-9);
  },
  "Randuin's answers crit, Frozen Heart answers attack speed without it"() {
    const IE = 3031, COLLECTOR = 6676, LDR = 3036, GUINSOO = 3124, WITS = 3091;
    const rels = (...builds) => { const g = game(TEAMS.ad); for (const [champion, items] of builds) for (const f of g.players.find((p) => !p.ally && p.champion === champion).frames) f.items = items;
      const i = g.players.findIndex((p) => !p.ally && p.champion === "Jinx"), st = at(g, { enemies: { [i]: { state: 1 } } }), r = E.rank(data, st, open, "item");
      return { st, randuin: r.find((x) => x.id === ID.randuin), frozen: r.find((x) => x.id === ID.frozen) }; };
    const none = rels(), crit = rels(["Jinx", [IE, COLLECTOR, LDR]]), two = rels(["Jinx", [IE, COLLECTOR, LDR]], ["Garen", [IE, COLLECTOR]]), onHit = rels(["Jinx", [GUINSOO, WITS]]);
    assert.deepStrictEqual([none.st.crits, crit.st.enemies.find((e) => e.champion === "Jinx").crit], [0, 0.75]);
    assert(crit.randuin.def > none.randuin.def && two.randuin.def > crit.randuin.def);
    const jinx = (r) => r.st.enemies.find((e) => e.champion === "Jinx").crits, share = (c) => 2 * c / (1 + c);
    assert(jinx(rels(["Jinx", [COLLECTOR]])) > 0.6 * share(0.25) + 0.05 && jinx(none) === 0, "someone building crit will have more soon");
    assert(onHit.frozen.def > none.frozen.def && Math.abs(onHit.randuin.def - none.randuin.def) < 0.02);
    assert(crit.randuin.reasons.some((t) => t.includes("Jinx (75% crit)")) && onHit.frozen.reasons.some((t) => t.includes("slows Jinx")));
  },
  "after the first item boots come first, unless a full item is affordable"() {
    const lead = (items, saved) => { const st = at(game(TEAMS.ad, { items })); st.me.saved = saved; const c = E.nextChoice(data, st, []); E.addConfidence(c, {}); const all = c.ranked.concat(c.boots); return c.boots.includes(all.reduce((a, r) => (r.fight > a.fight ? r : a))); };
    assert.deepStrictEqual([lead([ID.liandry], 900), lead([ID.liandry], 3100), lead([], 900)], [true, false, false]);
  },
  "a fed enemy who really deals the damage becomes the carry to survive"() {
    const g = game(TEAMS.ad), i = at(g).enemies[0].index, pin = { enemies: { [i]: { state: 1 } } }, quiet = at(g, pin);
    for (const f of g.players[i].frames) f.dmg = [60000, 0, 0];
    const loud = at(g, pin);
    const share = (st) => st.enemies.find((e) => e.index === i).share;
    assert(share(loud) > share(quiet) && loud.fedCarry && loud.fedCarry.index === i && loud.w < quiet.w + 1e-9);
  },
  "confidence follows what good players buy, then the fight"() {
    const choice = (items) => E.nextChoice(data, at(game(TEAMS.ad, { items })), open), get = (c, id) => c.ranked.concat(c.boots).find((r) => r.id === id).conf;
    const adds = (c) => { for (const key of ["conf", "fight"]) assert(Math.abs(c.ranked.concat(c.boots).reduce((t, r) => t + r[key], 0) - 1) < 1e-9); };
    const buys = { 3: { [ID.zhonya]: [80, 0, 0], [ID.blood]: [20, 0, 0] } };
    const a = choice([...open, ID.greaves]);
    assert.deepStrictEqual([a.boots.length, E.addConfidence(a, buys)], [0, { buys: 100, unfinished: 0, boots: 0 }]);
    adds(a);
    assert(get(a, ID.zhonya) > 0.6 && get(a, ID.blood) > get(a, ID.morello) && get(a, ID.morello) < 0.02);
    const b = choice([...open, ID.greaves]); // nobody's data: the better fit gets the bigger share
    assert.strictEqual(E.addConfidence(b, undefined).buys, 0);
    const ud = (group) => { const c = E.nextChoice(data, at(game(TEAMS.ad, { items: [...open, ID.steel] })), open), sure = E.addConfidence(c, group); return [sure.unfinished, sure.buys, c.ranked.find((r) => r.id === ID.rylai).conf]; };
    const [none, some] = [ud({ 3: { [ID.zhonya]: [20, 10, 10] } }), ud({ 3: { [ID.zhonya]: [20, 10, 10] }, "parts@3": { [ID.rylai]: [10, 4, 0] } })];
    const byMagic = { boots: { [ID.mercs]: [50, 0, 0], [ID.steel]: [50, 0, 0] }, "boots|20": { [ID.steel]: [45, 0, 0], [ID.mercs]: [5, 0, 0] }, "boots|80": { [ID.mercs]: [45, 0, 0], [ID.steel]: [5, 0, 0] } };
    const boot = (team, group) => { const c = E.nextChoice(data, at(game(team, { items: [ID.liandry] })), open); E.addConfidence(c, { ...group, "boots@2": { [ID.mercs]: [50, 0, 0] } }); return (id) => c.boots.find((r) => r.id === id).conf; };
    const [vsMagic, vsPhysical, flat] = [boot(TEAMS.ap, byMagic), boot(TEAMS.ad, byMagic), boot(TEAMS.ap, { boots: byMagic.boots })];
    assert(vsMagic(ID.mercs) > flat(ID.mercs) && vsPhysical(ID.steel) > vsPhysical(ID.mercs), "boots follow games like this one");
    assert(some[0] === 10 && some[1] === none[1] && some[2] > none[2], "unfinished items count as picks");
    assert(b.ranked[0].conf > b.ranked[b.ranked.length - 1].conf);
    // No boots yet: they take their share of the same 100%, and the likeliest pair leads them.
    const c = choice(open), sure = E.addConfidence(c, { ...buys, "boots@3": { [ID.steel]: [60, 0, 0] }, "bare@3": { [ID.zhonya]: [40, 0, 0] }, boots: { [ID.steel]: [90, 0, 0], [ID.mercs]: [10, 0, 0] } });
    assert(sure.buys === 100 && sure.boots > 0.55 && sure.boots < 0.65);
    adds(c);
    assert(Math.abs(c.boots.reduce((t, r) => t + r.conf, 0) - sure.boots) < 1e-9 && get(c, ID.steel) > get(c, ID.mercs));
  },
  "a fed enemy shifts the damage mix"() {
    const g = game(["Zed", "Ahri", "Jinx", "Garen", "Leona"]);
    const ahri = g.players.findIndex((p) => p.champion === "Ahri" && !p.ally);
    assert(at(g, { enemies: { [ahri]: { state: 1 } } }).mix[1] > at(g).mix[1]);
  },
  "what-ifs don't change the loaded game"() {
    const g = game(TEAMS.ad), before = JSON.stringify(g);
    at(g, { me: 1, team: -1, enemies: { 5: { state: 1, mr: true } } });
    assert.strictEqual(JSON.stringify(g), before);
  },
  "plan keeps owned items, never repeats and allows one Blight item"() {
    const st = at(game(TEAMS.ap, { items: [ID.liandry, ID.greaves], mr: 120 })), p = E.plan(data, st, open);
    assert.deepStrictEqual([p.owned, p.boots], [[ID.liandry], ID.greaves]);
    assert.strictEqual(p.path[0].pick.id, ID.rift);
    const all = p.owned.concat(p.path.map((s) => s.pick.id));
    assert.strictEqual(all.length, 5);
    assert.strictEqual(new Set(all).size, 5);
    assert(all.filter((i) => [ID.void, ID.crypt, ID.blood].includes(i)).length <= 1);
  },
};
for (const [name, run] of Object.entries(tests)) {
  try { run(); } catch (e) { console.error(`FAILED: ${name}\n${e.stack}`); process.exitCode = 1; }
}
