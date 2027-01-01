"use strict";
// Lillia item recommendations from one moment of a match. No DOM here, so Node can test it.
//
// A build is worth (damage it deals)^w * (time it survives)^(1-w) in a 12-second fight against these five enemies.
// An item's score is how much it raises that, plus a small utility bonus, divided by a power of its cost. The numbers
// in ITEM_FACTS and LILLIA come from Meraki / Data Dragon (patch 16.24); everything in JUDGEMENT is a hand-set opinion.
const ItemEngine = (() => {
  const LILLIA = {
    q: { base: [35, 45, 55, 65, 75], ap: 0.35, cd: [6, 5.5, 5, 4.5, 4] },     // plus the same again as true damage on the edge
    w: { base: [240, 300, 360, 420, 480], ap: 1.05, cd: [14, 13, 12, 11, 10] }, // centre hit
    e: { base: [60, 85, 110, 135, 160], ap: 0.5, cd: [12, 12, 12, 12, 12] },
    r: { base: [100, 150, 200], ap: 0.4 },
    burn: { pct: 0.05, perAp: 0.000125, seconds: 3 },
    heal: { lo: 6, hi: 90, ap: 0.3, seconds: 3, extraTarget: 0.15 },
    prance: 0.0012,           // bonus movement speed per ability power, at four stacks of her Q passive
  };
  const CONQUEROR = { lo: 1.8, hi: 4, stacks: 12, heal: 0.08, full: 5 }; // full: seconds of fighting until fully stacked
  const RUNE_AP = 18; // two adaptive shards

  // Ids used by name below.
  const ID = { liandry: 6653, rift: 4633, rylai: 3116, cosmic: 4629, zhonya: 3157, banshee: 3102, rabadon: 3089,
    void: 3135, crypt: 3137, blood: 8010, abyssal: 8020, blackfire: 2503, morello: 3165, orb: 3916, shadow: 4645, despair: 2502,
    visage: 3065, fon: 4401, kaenic: 2504, jaksho: 6665, frozen: 3110, randuin: 3143,
    greaves: 3008, swift: 3009, sorc: 3020, steel: 3047, mercs: 3111, lucid: 3158 };
  const UPGRADED_BOOTS = { 3168: 3008, 3170: 3009, 3175: 3020, 3174: 3047, 3173: 3111, 3171: 3158 };
  const DOUBLE_CRIT = ["Yasuo", "Yone"], FIXED_SPEED = ["Jhin"], INFINITY_EDGE = 3031; // Jhin's attack speed never changes
  // Only one Blight item can be owned.
  const BACKLINE = ["Assassin", "Mage", "Marksman"]; // never count as frontline, however tough
  const EXCLUSIVE = [[ID.void, ID.crypt, ID.blood]];

  const JUDGEMENT = {
    // Stored games: 7.4 seconds (median) from her first to last kill, assist or death in a fight, and it starts before that.
    fightSeconds: 12,
    hasteUsed: 0.7,           // share of the casts haste allows that really happen; over 970 high-rank games it was about half at most
    speedValue: 0.15,         // damage gained per point of bonus movement speed (a guess; 0.35 made Rabadon's the top third item far too often)
    targetsHit: 1.8,          // enemies an average ability reaches, for healing
    edgeHit: 0.75, centreHit: 0.6, ultShare: 0.5, // how often Q's edge / W's centre land, and fights where R is up
    weight: 0.5,              // damage vs staying alive
    // On 2,068 later high-rank purchases this helped, but leaning into damage behind two frontliners (+0.06) guessed worse.
    noFrontline: -0.07,
    aheadTogether: 0.14, aheadAlone: -0.04, behindWithLead: -0.14, behindTogether: -0.06,
    needsDamage: 0.03,        // an item with no damage costs Lillia this much: 3% of Emerald+ later items are like that;
                              // in full below 8% more damage, fading out by 15%
    rookernUp: 0.8,           // how much of Kaenic Rookern's shield counts: poke can use it up early, but that is still damage not taken
    needsBody: 0.02,          // and one with no health, armor or magic resist costs her this much: she fights up close
    carryNeedsDamage: 0.08,   // and up to this much more when fully ahead
    // How much price counts. The same when behind: high-rank second items cost 3,056 gold behind and 3,046 ahead, and
    // counting price for more there named the item 23% of the time instead of 39%.
    costPower: 0.5,
    stasisUsed: 0.5,          // I don't always press Hourglass; high-rank players are assumed to
    stasis: 0.1, stasisVsBurst: 0.3, spellShield: 0.05, spellShieldVsMagic: 0.1,
    slow: 0.06, cryptHeal: 0.025, swiftSpeed: 0.03, bootsHaste: 0.01,
    tenacityPerCc: 0.008,     // per point of enemy crowd control a minute
    // Healing matters late, or once a healer is fed: against heavy healing, Emerald+ Lillias bought an Oblivion Orb in 16 of
    // 48 games with a fed healer and 1 of 32 without. The Orb cuts as much as Morellonomicon, so only from woundsSlot on,
    // when item slots run short, does the full item get credit for it.
    wounds: 0.08, woundsFrom: 20, woundsFull: 35, woundsSlot: 5, orbFrom: 0.5,
    // Share of teammates' magic damage that lands on enemies I have already weakened. High-rank Lillias buy Bloodletter's for
    // the enemy's magic resist, hardly for teammates' damage. 0.3 put it first in 25% of games under 60 magic resist, where
    // they buy it about 9% of the time; 0.2 guesses the next item better. Less than that made Cosmic Drive fill later slots.
    teamCredit: 0.2,
    frozenTeam: 0.015,        // Frozen Heart for the whole team, against a team that only basic attacks
    clear: 0.06, clearUntil: 20, // burn items speed up camps; fades out by this minute
    usualGold: 1.05, goldSpread: 0.18, // a normal Lillia's gold against the average carry's, and how far is fully ahead
    mineEdge: 0.25, teamEdge: 0.1, fullLead: 5000, // where "ahead" starts: 9.5% more gold than the average carry; a 500 team lead
    critSoon: 0.2,            // whoever has started on crit has about this much more six minutes later; whoever hasn't rarely starts
    carryFocus: 0.3,          // how far the damage I expect to take moves from the team average to the fed carry
    // High-rank boots count for more the closer the enemy's magic damage was to this game's. On 967 purchases by players it
    // hadn't seen, the top guess was right 39% of the time, up from 36%. The same for items predicted no better.
    likeWidth: 0.1, likeSmooth: 20,
    profileDamage: 4000, usualMinutes: 10, carryShare: 0.35, carryLean: -0.06, // a fed enemy with this share of the threat is a carry to survive
    // After the first item, boots come before the next one unless she has a full item's worth of gold and parts: Emerald+
    // Lillias with less finished boots first 182 times in 193. The fight can't see that, so it discounts items by bootsWait.
    fullItem: 2800, bootsWait: 0.35,
    fedMargin: 0.15, fedGold: 500, // an enemy is fed with this much more gold than our player in the same role
    // Fitted on 979 purchases by 101 Emerald+ players, each predicted from the others: the fight alone named the item 42% of
    // the time, both together 72%, nearly all of that from the picks.
    pickFit: 2, pickSmooth: 5, fightFit: 12, bootFit: 2,
    closeCall: 0.9,           // alternatives within 90% of the best count as a close call
  };

  // How a usual game grows, every six minutes from 0:00: [health, armor, magic resist, level, takedowns]. Averages of 1,068
  // high-rank Lillia games, adding up minute-by-minute gains so that longer games don't skew it.
  const GROWTH = {
    me: [
      [605, 24, 32, 1, 0],
      [1053, 37.7, 36.3, 5.1, 1.3],
      [1663, 53.8, 42.8, 8.6, 4.1],
      [2233.7, 75.7, 51.1, 11.6, 7.5],
      [2728.2, 110.6, 59, 14.3, 11.6],
      [3139.6, 141.1, 67.6, 16.4, 16],
      [3443.2, 158.8, 75.2, 17.6, 20.6],
      [3539.4, 165.9, 78.6, 17.8, 24.5],
    ],
    ally: [
      [618.1, 29.2, 31.3, 1, 0],
      [1117.9, 45.9, 37.6, 5.2, 1.3],
      [1538.6, 63, 44.6, 8.3, 3.5],
      [1982.9, 83.1, 53.1, 11, 6.5],
      [2369.4, 104.3, 61.2, 13.3, 10.4],
      [2709, 126.7, 69.2, 15.3, 14.7],
      [3023.7, 147.7, 76.4, 17.1, 19.3],
      [3205, 162.9, 80.1, 18, 23.6],
    ],
    enemy: [
      [619, 29.5, 31.4, 1, 0],
      [1112.4, 46.2, 37.7, 5.2, 1.3],
      [1553.3, 62.8, 45, 8.3, 3.6],
      [2008, 82.5, 55.3, 11, 6.5],
      [2417.6, 103.9, 65.6, 13.4, 10.2],
      [2777.5, 125.6, 75.9, 15.5, 14.5],
      [3081.5, 144.8, 84, 17.1, 18.7],
      [3249.6, 155, 90.4, 17.7, 22.1],
    ],
  };
  const ITEM_MINUTES = [11, 19, 25, 30, 35]; // when those Lillias finished each item (median)

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const sum = (xs) => xs.reduce((a, b) => a + b, 0);
  const growth = (level) => (level - 1) * (0.7025 + 0.0175 * (level - 1));
  const byLevel = (lo, hi, level) => lo + ((hi - lo) * (level - 1)) / 17;
  // Average over a fight of T seconds of a bonus that gains `step` every second up to `max`.
  const ramp = (step, max, T) => { const t = max / step; return T <= t ? (step * T) / 2 : max * (1 - t / 2 / T); };
  const after = (seconds, T) => Math.max(0, 1 - seconds / T); // share of the fight left once something is switched on
  const profileOf = (data, champion) => data.profiles[champion] || { mix: [0.5, 0.5, 0], dpm: 700, cc: 0.8, heal: 0, tags: [] };

  // Skill order Q > W > E with R at 6 / 11 / 16, which is how she is played.
  function ranks(level) {
    const r = level >= 16 ? 3 : level >= 11 ? 2 : level >= 6 ? 1 : 0;
    let left = level - r;
    const out = { q: 1, w: 0, e: 0, r };
    left -= 1;
    for (const k of ["w", "e"]) if (left > 0) { out[k] = 1; left -= 1; }
    for (const k of ["q", "w", "e"]) { const add = Math.min(left, 5 - out[k]); out[k] += add; left -= add; }
    return out;
  }

  // The same game at a later minute if everyone grows as usual from here: what the later items of a path will face.
  function grown(game, from, to) {
    const usual = (rows, m, k) => { const i = Math.min(rows.length - 2, Math.floor(m / 6)); return rows[i][k] + (rows[i + 1][k] - rows[i][k]) * Math.min(1, m / 6 - i); };
    const gold = (500 + 430 * to) / (500 + 430 * from), times = [];
    times.length = to + 1;
    return { ...game, times, players: game.players.map((p) => {
      const f = p.frames[from], rows = GROWTH[p.me ? "me" : p.ally ? "ally" : "enemy"], more = (k) => usual(rows, to, k) - usual(rows, from, k);
      const frames = [];
      frames[to] = { ...f, hp: f.hp + more(0), armor: f.armor + more(1), mr: f.mr + more(2), lvl: Math.min(18, Math.round(f.lvl + more(3))),
        gold: f.gold * gold, kda: [f.kda[0] + more(4), f.kda[1], f.kda[2]] };
      return { ...p, frames };
    }) };
  }

  // ---------- reading the moment ----------
  // Who is ahead comes from the gold at this minute, in st.myState / st.teamState / enemy.state (-1 behind, 0 even, 1 ahead).
  // whatIf overrides any of them; leave one out to follow the game:
  // { me: -1|0|1, team: -1|0|1, enemies: { [index]: { state: -1|0|1, mr: true } } }
  const level = (v, edge) => (v > edge ? 1 : v < -edge ? -1 : 0);
  function goldState(theirs, ours) { // one enemy against our player in the same role
    if (Math.abs(theirs - ours) <= JUDGEMENT.fedGold) return 0;
    return theirs > ours * (1 + JUDGEMENT.fedMargin) ? 1 : ours > theirs * (1 + JUDGEMENT.fedMargin) ? -1 : 0;
  }
  function situation(data, game, minute, whatIf) {
    const wi = whatIf || {};
    const at = clamp(minute, 0, game.times.length - 1);
    const snap = (p, index) => {
      const f = p.frames[at], prof = profileOf(data, p.champion);
      const o = Object.assign({}, f, { champion: p.champion, role: p.role, ally: p.ally, me: p.me, prof, index });
      return o;
    };
    const all = game.players.map(snap);
    const me = all.find((p) => p.me), allies = all.filter((p) => p.ally && !p.me), enemies = all.filter((p) => !p.ally);

    enemies.forEach((e) => {
      const o = (wi.enemies || {})[e.index] || {};
      e.override = o;
      const rival = e.role && all.find((p) => p.ally && p.role === e.role);
      e.rivalGold = rival ? rival.gold : null;
      e.state = rival ? goldState(e.gold, rival.gold) : 0;
      if (o.state != null && o.state !== e.state) { // asking for the state they're already in changes nothing
        if (o.state > 0) e.hp *= 1.08;
        e.gold = o.state === 0 && rival ? rival.gold : e.gold * (o.state > 0 ? 1.3 : 0.75);
        e.state = o.state;
      }
      if (o.mr) e.mr += 45;
    });

    // Damage a minute and its mix: what the champion usually deals, moving to what this one really deals as the game goes
    // on. On 1,437 moments this predicted the next 6 minutes' damage better than the champion's average did.
    for (const p of all) {
      const J = JUDGEMENT, prior = J.profileDamage, seen = sum(p.dmg);
      p.rate = (p.prof.dpm * J.usualMinutes + seen) / (J.usualMinutes + at);
      p.mix = p.prof.mix.map((share, n) => (share * prior + p.dmg[n]) / (prior + seen));
    }
    const allyRate = sum(allies.map((p) => p.rate)) || 1;
    for (const p of allies) p.share = p.rate / allyRate;
    const allyMix = [0, 1, 2].map((n) => sum(allies.map((p) => p.share * p.mix[n])));
    const allyMagic = (allyRate * allyMix[1]) / Math.max(me.rate, 1); // teammates' magic damage, in multiples of all of mine

    // How much of their damage is magic, whoever deals it: for finding high-rank games like this one.
    const weight = (e) => JUDGEMENT.profileDamage + sum(e.dmg);
    const magicShare = sum(enemies.map((e) => e.mix[1] * weight(e))) / (sum(enemies.map(weight)) || 1);

    const avgGold = sum(enemies.map((e) => e.gold)) / enemies.length || 1;
    for (const e of enemies) {
      e.fed = e.gold / avgGold;
      e.threat = e.rate * Math.pow(e.fed, 1.5);
      e.healScore = e.prof.heal + Math.min(data.healing.item_cap,
        data.healing.item_weight * e.items.filter((i) => data.healing.items.includes(i)).length);
    }
    const threat = sum(enemies.map((e) => e.threat)) || 1;
    for (const e of enemies) e.share = e.threat / threat;
    const mix = [0, 1, 2].map((n) => sum(enemies.map((e) => e.share * e.mix[n])));
    const tagShare = (tag) => sum(enemies.filter((e) => e.prof.tags.includes(tag)).map((e) => e.share));
    // What they built: attack speed and crit, and how much of their damage rides on each.
    for (const e of enemies) {
      const stat = (n) => sum(e.items.map((i) => ((data.attack || {})[i] || [0, 0])[n]));
      e.attackSpeed = stat(0);
      e.crit = Math.min(1, stat(1) * (DOUBLE_CRIT.includes(e.champion) ? 2 : 1));
      const role = e.prof.tags[0], lean = role === "Marksman" ? [0.6, 0.3] : role === "Fighter" ? [0.25, 0.5] : [0.05, 0.5];
      e.attacks = FIXED_SPEED.includes(e.champion) ? 0 : clamp(lean[0] + lean[1] * e.attackSpeed, 0, 0.9);
      const hit = e.items.includes(INFINITY_EDGE) ? 2.3 : 2, soon = e.crit && Math.min(1, e.crit + JUDGEMENT.critSoon); // I own the counter for the rest of the game
      const landed = (soon * hit) / (1 + soon * (hit - 1)); // share of attack damage that is in crits
      e.crits = soon ? Math.max(e.attacks, 0.6) * landed : 0;
    }
    const healing = sum(enemies.map((e) => e.healScore));
    // 0 to 1: how much their healing matters by now.
    const late = clamp((at - JUDGEMENT.woundsFrom) / (JUDGEMENT.woundsFull - JUDGEMENT.woundsFrom), 0, 1);
    const wounds = healing < data.healing.consider ? 0
      : clamp(sum(enemies.map((e) => e.healScore * (e.state > 0 ? 1 : late))) / data.healing.high, 0, 1);

    // Standing: my gold against everyone who isn't a support, and the team gold difference.
    const carries = all.filter((p) => p.role !== "UTILITY" && !p.me);
    const carryGold = sum(carries.map((p) => p.gold)) / (carries.length || 1) || 1, ratio = me.gold / carryGold;
    const lead = me.gold + sum(allies.map((p) => p.gold)) - sum(enemies.map((p) => p.gold));
    let mine = at < 3 ? 0 : clamp((ratio - JUDGEMENT.usualGold) / JUDGEMENT.goldSpread, -1, 1), team = clamp(lead / JUDGEMENT.fullLead, -1, 1);
    let myState = level(mine, JUDGEMENT.mineEdge), teamState = level(team, JUDGEMENT.teamEdge);
    if (wi.me != null && wi.me !== myState) {
      me.lvl = clamp(me.lvl + Math.sign(wi.me - myState), 1, 18);
      mine = myState = wi.me;
    }
    if (wi.team != null && wi.team !== teamState) { teamState = wi.team; team = 0.8 * wi.team; }
    const ehp = (p) => p.hp * (1 + (p.armor + p.mr) / 200);
    const mid = all.map(ehp).sort((a, b) => a - b)[4] || 1;
    // Tanks, and tough fighters or supports. A tough assassin soaks damage too, but by diving, not by standing in front.
    const frontline = allies.filter((p) => p.prof.tags[0] === "Tank" || (ehp(p) > 1.25 * mid && !BACKLINE.includes(p.prof.tags[0])));

    const J = JUDGEMENT, why = [];
    let w = J.weight, utility = 1;
    const shift = (d, text) => { w += d; why.push({ d, text }); };
    if (!frontline.length) shift(J.noFrontline, "No ally can stand in front, so you have to survive longer.");
    const carry = enemies.slice().sort((a, b) => b.share - a.share)[0];
    const fedCarry = carry && carry.state > 0 && carry.share >= J.carryShare ? carry : null;
    // Averages over the team, leaning toward the fed carry like the damage I expect to take.
    const lean = (f) => { const v = sum(enemies.map((e) => e.share * f(e))); return fedCarry ? v + J.carryFocus * (f(fedCarry) - v) : v; };
    const autos = lean((e) => e.attacks), crits = lean((e) => e.mix[0] * e.crits) / (lean((e) => e.mix[0]) || 1);
    if (fedCarry) shift(J.carryLean, `${fedCarry.champion} is fed and about ${Math.round(100 * fedCarry.share)}% of the threat: you have to live through them to win a fight.`);
    if (myState > 0 && teamState >= 0) shift(J.aheadTogether * mine, "You're ahead and so is the team or it's even: buy damage and end it.");
    else if (myState > 0) shift(J.aheadAlone * mine, "You're ahead but the team isn't: you're the win condition and the target, so don't die.");
    else if (myState < 0 && teamState > 0) {
      shift(J.behindWithLead * -mine, "The team is ahead and you aren't: be the body and the crowd control, not the carry.");
      utility = 1 + 0.4 * -mine;
    } else if (myState < 0) shift(J.behindTogether * -mine, "You're behind: staying alive counts for a little more until you catch up.");

    // Later in this game, for planning ahead. Who is ahead stays as it is now: nobody knows how that will change.
    const later = (to) => (to <= at ? null : { ...situation(data, grown(game, at, to), to, whatIf), w: clamp(w, 0.3, 0.72), utility, mine, team, myState, teamState });

    return { later, minute: at, me, allies, allyMix, allyMagic, enemies, mix, magicShare, lead, mine, team, myState, teamState, ratio, carryGold, fedCarry, frontline, healing, wounds, crits,
      burst: tagShare("Assassin"), autos,
      cc: sum(enemies.map((e) => e.prof.cc)), enemyHp: sum(enemies.map((e) => e.hp)) / 5, enemyMr: sum(enemies.map((e) => e.mr)) / 5,
      w: clamp(w, 0.3, 0.72), utility, why };
  }

  // ---------- what a build does ----------
  function buildStats(data, st, build) {
    const level = st.me.lvl, g = growth(level), base = data.lillia, has = (id) => build.includes(id);
    const t = {};
    for (const id of build) for (const [k, v] of Object.entries((data.catalog[id] || {}).stats || {})) t[k] = (t[k] || 0) + v;
    const conq = byLevel(CONQUEROR.lo, CONQUEROR.hi, level) * CONQUEROR.stacks * ramp(1 / CONQUEROR.full, 1, JUDGEMENT.fightSeconds);
    let ap = (t.ap || 0) + RUNE_AP + conq;
    if (has(ID.rift)) ap += 0.02 * (t.hp || 0);
    if (has(ID.blackfire)) ap *= 1 + 0.04 * JUDGEMENT.targetsHit;
    if (has(ID.rabadon)) ap *= 1.3;
    let armor = t.armor || 0, mr = t.mr || 0;
    if (has(ID.fon)) mr += 70 * 0.55;      // stacks up over the fight
    if (has(ID.jaksho)) { armor *= 1.16; mr *= 1.16; } // 30%, but only after 5 seconds
    // Bonus movement speed as a share of her base: Prance, about 45 from any finished boots, and Cosmic Drive's 20 in a fight
    // plus 4% of about 375. Cosmic used to have a bonus of its own, three times what the same speed is worth elsewhere.
    const speed = LILLIA.prance * ap + (build.some((i) => (data.catalog[i] || {}).pick === "boots") ? 45 / 330 : 0) + (has(ID.cosmic) ? 35 / 330 : 0);
    return { level, ap, speed, haste: t.haste || 0, flatPen: t.magic_pen_flat || 0, pctPen: t.magic_pen_pct || 0, has,
      hp: base.hp + base.hpperlevel * g + (t.hp || 0), bonusHp: t.hp || 0, omnivamp: t.omnivamp || 0,
      armor: base.armor + base.armorperlevel * g + armor, mr: base.spellblock + base.spellblockperlevel * g + mr };
  }

  // Damage to one enemy over the fight, after resistances.
  function damageTo(b, e) {
    const J = JUDGEMENT, T = J.fightSeconds, L = LILLIA, r = ranks(b.level), at = (k) => Math.max(0, r[k] - 1);
    const casts = (k) => (r[k] ? 1 + T / (L[k].cd[at(k)] * (100 / (100 + J.hasteUsed * b.haste))) * 0.8 : 0);
    const hit = (k) => L[k].base[at(k)] + L[k].ap * b.ap;
    const q = casts("q") * hit("q");
    let magic = q + casts("w") * hit("w") * (J.centreHit + (1 - J.centreHit) / 3) + casts("e") * hit("e") * 0.7;
    let real = q * J.edgeHit;
    if (r.r) magic += J.ultShare * (L.r.base[r.r - 1] + L.r.ap * b.ap);
    magic += (T / L.burn.seconds) * (L.burn.pct + L.burn.perAp * b.ap) * e.hp;
    let amp = 1;
    // Dream Dust is ability damage, so its last tick starts an item burn that runs three seconds after the dust ends.
    const burning = T + 3;
    if (b.has(ID.liandry)) { magic += 0.02 * burning * e.hp; amp *= 1 + ramp(0.02, 0.06, T); }
    if (b.has(ID.blackfire)) magic += (burning / 3) * (60 + 0.06 * b.ap);
    if (b.has(ID.rift)) amp *= 1 + ramp(0.02, 0.08, T);
    if (b.has(ID.shadow)) amp *= 1 + 0.2 * 0.4;
    amp *= 1 + J.speedValue * b.speed;
    if (b.has(ID.despair)) magic += 2 * 0.03 * b.bonusHp;
    let mr = e.mr;
    if (b.has(ID.blood)) mr *= 1 - 0.3 * 0.75; // ramps up over four hits
    mr = Math.max(0, mr * (1 - b.pctPen) - b.flatPen);
    magic *= 100 / (100 + mr);
    if (b.has(ID.abyssal)) magic *= 1.12;
    if (b.has(ID.rylai)) amp *= 1 + J.slow; // slowed enemies eat more edges and centres
    return (magic + real) * amp;
  }

  function evaluate(data, st, build) {
    const J = JUDGEMENT, T = J.fightSeconds, b = buildStats(data, st, build);
    let offence = 0, dealt = 0;
    const weights = st.enemies.map((e) => 0.1 + 0.5 * e.share), total = sum(weights);
    st.enemies.forEach((e, n) => {
      const d = damageTo(b, e);
      offence += (weights[n] / total) * (d / Math.max(e.hp, 1));
      dealt += (weights[n] / total) * d;
    });
    // Healing over the fight: Dream Dust, omnivamp, Conqueror.
    let heal = (T / LILLIA.heal.seconds) * (byLevel(LILLIA.heal.lo, LILLIA.heal.hi, b.level) + LILLIA.heal.ap * b.ap)
      * (1 + LILLIA.heal.extraTarget * (J.targetsHit - 1));
    let vamp = b.omnivamp;
    if (b.has(ID.greaves)) vamp += 0.006 * Math.min(10, st.me.kda[0] + st.me.kda[2]);
    if (b.has(ID.rift)) vamp += 0.1 * after(4, T); // only at full stacks
    heal += dealt * J.targetsHit * (vamp + CONQUEROR.heal * after(CONQUEROR.full, T));
    if (b.has(ID.despair)) heal += 2 * 2.5 * 0.03 * b.bonusHp * J.targetsHit * 0.65;
    if (b.has(ID.visage)) heal *= 1.25;
    // Whoever is fed does most of the killing, so their damage type counts for more than their share of the team's.
    let [physical, magic, real] = st.fedCarry ? st.mix.map((v, n) => v + J.carryFocus * (st.fedCarry.mix[n] - v)) : st.mix;
    if (b.has(ID.steel)) physical *= 1 - 0.1 * st.autos;
    if (b.has(ID.frozen)) { const slow = 1 - 0.2 * st.autos; physical *= slow; magic *= slow; real *= slow; } // on-hit damage slows down too
    if (b.has(ID.randuin)) physical *= 1 - 0.3 * st.crits;
    const taken = physical * (100 / (100 + b.armor)) + magic * (100 / (100 + b.mr)) + real;
    let pool = b.hp + heal * 0.7; // some healing always comes too late
    if (b.has(ID.kaenic)) pool += J.rookernUp * 0.15 * b.hp * Math.min(1, magic * 1.5);
    let survive = pool / taken;
    if (b.has(ID.zhonya)) survive *= 1 + (st.stasisUsed ?? J.stasisUsed) * (J.stasis + J.stasisVsBurst * st.burst);
    if (b.has(ID.banshee)) survive *= 1 + J.spellShield + J.spellShieldVsMagic * st.mix[1];
    if (b.has(ID.rylai)) survive *= 1 + J.slow * 0.5;
    if (b.has(ID.randuin)) survive *= 1 + J.slow * 0.25; // one 70% slow a fight, for two seconds
    survive *= 1 + J.speedValue * b.speed * 0.5;
    return { offence, survive, stats: b };
  }

  // The one or two enemies an item counters, biggest threat first.
  const counters = (st, key, test) => st.enemies.filter(test).sort((a, b) => b.share * b[key] - a.share * a[key]).slice(0, 2)
    .map((e) => `${e.champion}${key === "crits" ? ` (${Math.round(100 * e.crit)}% crit)` : ""}`).join(" and ");
  // Teammates who already apply Grievous Wounds.
  const WOUNDS = [3916, 3165, 3123, 3033, 3076, 3075, 6609];
  const woundsAllies = (st) => st.allies.filter((p) => p.items.some((i) => WOUNDS.includes(i))).map((p) => p.champion);

  const legendaries = (data, ids) => ids.filter((i) => {
    const c = data.catalog[i];
    return c ? c.pick === "item" : (data.finished || []).includes(i);
  });
  const healers = (st) => st.enemies.filter((e) => e.healScore >= 0.25).sort((a, b) => b.healScore - a.healScore)
    .slice(0, 2).map((e) => e.champion).join(" and ") || "their team";

  // How much more magic damage teammates deal because of my Bloodletter's Curse; nothing if one of them already has it.
  // Abyssal Mask would help them too, but only right next to me, and crediting it ranked it far above what Emerald+
  // Lillias buy (under 1%).
  function teamGain(st, id) {
    if (id !== ID.blood || st.allies.some((p) => p.items.includes(id))) return 0;
    return Math.log((100 + st.enemyMr) / (100 + st.enemyMr * (1 - 0.3 * 0.75)));
  }

  function utilityOf(data, st, build, id) {
    const J = JUDGEMENT;
    let u = 0;
    if (id === ID.morello && legendaries(data, build).length >= J.woundsSlot - 1) u += J.wounds * st.wounds;
    if (id === ID.liandry || id === ID.blackfire) u += J.clear * clamp(1 - st.minute / J.clearUntil, 0, 1);
    if (id === ID.crypt) u += J.cryptHeal;
    if (id === ID.rylai) u += 0.015; // the slow helps the whole team
    if (id === ID.frozen) u += J.frozenTeam * st.autos; // their attackers hit everyone more slowly
    u += st.w * J.teamCredit * st.allyMagic * teamGain(st, id);
    if (id === ID.swift) u += J.swiftSpeed;
    if (id === ID.lucid) u += J.bootsHaste;
    if (id === ID.mercs) u += J.tenacityPerCc * st.cc;
    return u * st.utility;
  }

  // ---------- reasons in plain words ----------
  const pct = (x) => `${Math.round(x * 100)}%`;
  function reasons(data, st, build, id, gain) {
    const s = (data.catalog[id] || {}).stats || {}, out = [];
    const top = st.enemies.slice().sort((a, b) => b.share - a.share)[0];
    if (s.armor && st.mix[0] >= 0.45) out.push(`${pct(st.mix[0])} of their damage is physical`);
    if (s.mr && st.mix[1] >= 0.4) out.push(`${pct(st.mix[1])} of their damage is magic`);
    if ((id === ID.void || id === ID.crypt || id === ID.blood || id === ID.abyssal) && st.enemyMr >= 50) out.push(`they average ${Math.round(st.enemyMr)} magic resist`);
    if (teamGain(st, id) > 0 && st.enemyMr >= 50 && st.allyMagic >= 0.5) {
      const mages = st.allies.filter((p) => p.mix[1] >= 0.5).sort((a, b) => b.rate * b.mix[1] - a.rate * a.mix[1]).slice(0, 2).map((p) => p.champion);
      out.push(`your team's magic damage hits harder too${mages.length ? ` (${mages.join(" and ")})` : ""}`);
    }
    if ((id === ID.shadow || id === ID.sorc) && st.enemyMr < 50) out.push(`they average only ${Math.round(st.enemyMr)} magic resist, so flat penetration bites`);
    if (id === ID.liandry) out.push(`burns max health, and they average ${Math.round(st.enemyHp)}`);
    if (id === ID.rabadon) out.push(`multiplies the ${Math.round(buildStats(data, st, build).ap)} ability power you'd already have`);
    if (id === ID.zhonya && st.burst >= 0.15) out.push("stasis answers their assassin burst");
    else if (id === ID.zhonya) out.push("stasis lets you go in first and still live");
    if (id === ID.banshee) out.push("spell shield blocks the pick that starts their fight");
    if (id === ID.morello && st.healing >= data.healing.consider) {
      out.push(`cuts healing from ${healers(st)}`);
    }
    if (id === ID.visage) out.push("boosts your passive, Riftmaker and Conqueror healing");
    if (id === ID.rift) out.push("damage, health and healing in one slot");
    if (id === ID.rylai) out.push("the slow makes Q edges and W centres land");
    if (id === ID.cosmic) out.push("haste and speed for more Q passes");
    if (id === ID.kaenic && st.mix[1] >= 0.35) out.push(`the most magic resist, plus a shield for ${Math.round(0.15 * buildStats(data, st, build.concat(id)).hp)} magic damage`);
    if (id === ID.frozen) { const who = counters(st, "attacks", (e) => e.attackSpeed >= 0.4); if (who) out.push(`slows ${who}, who ${who.includes(" and ") ? "rely" : "relies"} on attack speed`); }
    if (id === ID.randuin) { const who = counters(st, "crits", (e) => e.crit >= 0.25); if (who) out.push(`takes 30% off crits from ${who}`); }
    if (id === ID.steel && st.autos >= 0.2) out.push("cuts basic-attack damage");
    if (id === ID.mercs) out.push(`tenacity against ${st.enemies.slice().sort((a, b) => b.prof.cc - a.prof.cc)[0].champion} and the rest of their crowd control`);
    if (id === ID.greaves) out.push("omnivamp, which grows with takedowns");
    if (top.fed >= 1.15 && ((s.armor && top.mix[0] > 0.5) || (s.mr && top.mix[1] > 0.5))) out.push(`${top.champion} is their biggest threat`);
    if (!out.length) out.push(gain.off >= gain.def ? "the most damage per gold left" : "the most survivability per gold left");
    return out.slice(0, 3);
  }

  // ---------- ranking and planning ----------
  const blocked = (build, id) => build.includes(id)
    || EXCLUSIVE.some((group) => group.includes(id) && group.some((g) => build.includes(g)));

  function rank(data, st, build, kind) {
    const before = evaluate(data, st, build), out = [];
    for (const key of Object.keys(data.catalog)) {
      const id = Number(key), item = data.catalog[key];
      if (item.pick !== kind || blocked(build, id)) continue;
      const after = evaluate(data, st, build.concat(id));
      const off = Math.log(after.offence / before.offence), def = Math.log(after.survive / before.survive);
      const util = utilityOf(data, st, build, id) - (kind === "item" ? clamp((0.15 - off) / 0.07, 0, 1) * (JUDGEMENT.needsDamage + JUDGEMENT.carryNeedsDamage * Math.max(0, st.mine)) : 0)
        - (kind === "item" && build.length && !["hp", "armor", "mr"].some((k) => (item.stats || {})[k]) ? JUDGEMENT.needsBody : 0);
      const value = st.w * off + (1 - st.w) * def + util;
      const ref = kind === "boots" ? 1100 : 3000;
      out.push({ id, name: item.name, cost: item.cost, off, def, util, value, score: value / Math.pow(item.cost / ref, JUDGEMENT.costPower) });
    }
    out.sort((a, b) => b.score - a.score);
    for (const r of out) { r.rel = r.score / out[0].score; r.reasons = reasons(data, st, build, r.id, r); }
    return out;
  }

  const ownedLegendaries = (data, st) => legendaries(data, st.me.items);
  // Oblivion Orb as a stopgap: their healing matters by now, she has an item, and nothing of hers cuts healing yet.
  const orbCase = (data, st) => (st.wounds >= JUDGEMENT.orbFrom && ownedLegendaries(data, st).length > 0
    && ![ID.orb, ID.morello].some((i) => st.me.items.includes(i)) ? healers(st) : null);
  const ownedBoots = (data, st) => {
    const i = st.me.items.find((x) => UPGRADED_BOOTS[x] || (data.catalog[x] || {}).pick === "boots");
    return i ? UPGRADED_BOOTS[i] || i : null;
  };

  // Full plan: what's owned, boots, and the best item for each slot still open (each pick assumes the ones before it).
  // The next item is for the fight right now; the ones after it are for the minute they're usually done by.
  // opening: item ids to take first if they aren't owned yet (the player's fixed start).
  function plan(data, st, opening) {
    const owned = ownedLegendaries(data, st), boots = ownedBoots(data, st);
    let build = owned.concat(boots || []);
    const bootsRanked = rank(data, st, build.filter((i) => i !== boots), "boots");
    const withBoots = boots ? build : build.concat(bootsRanked[0].id);
    build = withBoots.slice();
    const path = [], fixed = (opening || []).filter((i) => !owned.includes(i) && data.catalog[i]);
    let due = Math.max(st.minute, ITEM_MINUTES[owned.length]);
    for (let slot = owned.length + 1; slot <= 5; slot++) {
      if (slot > owned.length + 1) due += ITEM_MINUTES[slot - 1] - ITEM_MINUTES[slot - 2];
      const then = (slot > owned.length + 1 && st.later(due)) || st, ranked = rank(data, then, build, "item");
      if (!ranked.length) break;
      const forced = slot <= (opening || []).length && fixed.length ? ranked.find((r) => r.id === fixed[0]) : null;
      const pick = forced || ranked[0];
      if (forced) fixed.shift();
      path.push({ slot, minute: then.minute, pick, fixed: !!forced, ranked, options: ranked.filter((r) => r.id !== pick.id && r.rel >= JUDGEMENT.closeCall).slice(0, 3) });
      build.push(pick.id);
    }
    return { owned, boots, bootsRanked, path };
  }

  // The item choice to compare right now: the next open slot, given what's really owned. While the player's fixed
  // opening isn't finished its next item leads the list, whatever it scores. null when the build is full.
  // boots: the pairs to choose from, scored on the same scale as the items; empty once a pair is finished.
  function nextChoice(data, st, opening) {
    const owned = ownedLegendaries(data, st), slot = owned.length + 1;
    if (slot > 5) return null;
    const have = ownedBoots(data, st), boots = have ? [] : rank(data, st, owned, "boots");
    const worn = owned.concat(have || boots[0].id), ranked = rank(data, st, worn, "item");
    const pressed = new Map(rank(data, { ...st, stasisUsed: 1 }, worn, "item").map((r) => [r.id, r.rel]));
    for (const r of ranked) r.highRel = pressed.get(r.id); // for the high-rank bar
    for (const r of boots) r.score *= Math.pow(3000 / 1100, JUDGEMENT.costPower); // rank() prices boots against other boots
    const planned = slot <= (opening || []).length && opening.find((i) => !owned.includes(i) && data.catalog[i]);
    const fixed = planned ? ranked.find((r) => r.id === planned) : null;
    const rich = (st.me.saved || 0) >= JUDGEMENT.fullItem;
    return { slot, owned, boots, rich, magicShare: st.magicShare, bootsFirst: boots.length > 0 && owned.length > 0 && !rich, fixed: !!fixed, ranked: fixed ? [fixed, ...ranked.filter((r) => r !== fixed)] : ranked };
  }

  // Sets `conf` on each option of a nextChoice: the chance that a high-rank Lillia in this spot finishes it next. Their
  // picks (group: one group of the evidence), nudged by how well each option fits this fight. Also sets `fight`, the same
  // chance from the fight alone. Each adds up to 1 over items and boots. Returns { buys, boots }: how many purchases that
  // rests on, and the chance that boots come next.
  // Boots bought by high-rank players, leaning toward games with a similar share of magic damage: same total, moved around.
  function bootsLikeThis(g, ids, magicShare) {
    const J = JUDGEMENT, bins = Object.keys(g).filter((k) => k.startsWith("boots|")), n = (cell, id) => ((cell || {})[id] || [0])[0];
    const total = sum(ids.map((id) => n(g.boots, id)));
    if (!bins.length || !total || magicShare == null) return g.boots;
    const near = bins.map((k) => [g[k], Math.exp(-0.5 * Math.pow((Number(k.slice(6)) / 100 - magicShare) / J.likeWidth, 2))]);
    const like = ids.map((id) => sum(near.map(([cell, w]) => w * n(cell, id)))), all = sum(like);
    return Object.fromEntries(ids.map((id, i) => [id, [(total * (like[i] + (J.likeSmooth * n(g.boots, id)) / total)) / (all + J.likeSmooth)]]));
  }
  function addConfidence(choice, group) {
    const J = JUDGEMENT, { slot, ranked, boots } = choice, g = group || {}, all = ranked.concat(boots);
    const count = (cell) => sum(Object.values(cell || {}).map((c) => c[0]));
    const share = (rows, cell, fit, total) => {
      const n = (r) => ((cell || {})[r.id] || [0])[0], seen = sum(rows.map(n));
      const weigh = (r) => Math.exp(fit * ((r.highRel ?? r.rel) - 1)) * (n(r) + J.pickSmooth / rows.length) / (seen + J.pickSmooth);
      const sumAll = sum(rows.map(weigh)) || 1;
      for (const r of rows) r.conf = (total * weigh(r)) / sumAll;
      return seen;
    };
    const at = `${slot}${slot > 1 && choice.rich ? "+" : ""}`, before = count(g[`boots@${at}`]), bare = count(g[`bare@${at}`]);
    const chance = boots.length ? (before + J.pickSmooth / 2) / (before + bare + J.pickSmooth) : 0;
    // What they were clearly building when the game ended counts as a pick too.
    const cell = { ...g[slot] }, parts = g[`parts@${slot}`] || {};
    for (const id of Object.keys(parts)) cell[id] = [((cell[id] || [0])[0]) + parts[id][0]];
    const unfinished = sum(ranked.map((r) => (parts[r.id] || [0])[0])), seen = share(ranked, cell, J.pickFit, 1 - chance) - unfinished;
    share(boots, bootsLikeThis(g, boots.map((r) => r.id), choice.magicShare), J.bootFit, chance);
    const score = (r) => r.score * (choice.bootsFirst && !boots.includes(r) ? J.bootsWait : 1);
    const top = Math.max(...all.map(score)), fit = (r) => Math.exp(J.fightFit * (score(r) / top - 1)), fits = sum(all.map(fit)) || 1;
    for (const r of all) r.fight = fit(r) / fits;
    return { buys: boots.length ? before + bare : seen, unfinished, boots: chance };
  }

  return { ID, JUDGEMENT, UPGRADED_BOOTS, situation, evaluate, rank, plan, nextChoice, addConfidence, orbCase, woundsAllies, ownedLegendaries, ownedBoots };
})();
if (typeof module !== "undefined") module.exports = ItemEngine;
