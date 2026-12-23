const test = require("node:test");
const assert = require("node:assert");
const S = require("../score.js");

// A tiny league: X (the fan's team), R (its rival), A and B, plus an outsider O from another conference.
function fixture(over = {}) {
  const team = (id, extra = {}) => ({ id, abbr: id, name: id, short: id, conf: "4", record: [6, 4, 4, 3], fpi: 10, rank: null, pickable: true, ...extra });
  const data = {
    season: 2026, week: 12,
    confs: { 4: { name: "Big 12", p4: true }, 8: { name: "SEC", p4: true } },
    teams: [team("X", { rank: 11 }), team("R", { rank: 6 }), team("A", { rank: 9 }), team("B"), team("O", { conf: "8" })],
    games: [
      // X beat B in week 3.
      { id: "g0", week: 3, date: "2026-09-12T19:00Z", home: "X", away: "B", conf: true, done: true, winner: "X", homeScore: 30, awayScore: 20 },
      { id: "g1", week: 12, date: "2026-11-21T19:00Z", home: "A", away: "B", conf: true, done: false, pHome: 0.6 },
      { id: "g2", week: 12, date: "2026-11-21T22:00Z", home: "R", away: "O", conf: false, done: false, pHome: 0.8 },
      { id: "g3", week: 12, date: "2026-11-22T01:00Z", home: "X", away: "A", conf: true, done: false, pHome: 0.5 },
    ],
    confOdds: {
      4: {
        name: "Big 12", url: "https://titlepaths.com/",
        teams: { X: { p: 0.4 }, R: { p: 0.9 }, A: { p: 0.5 }, B: { p: 0.01 } },
        // X's odds: 30% if A beats B, 55% if B wins.
        games: { g1: { X: [0.3, 0.55], R: [0.92, 0.88] }, g3: { X: [0.6, 0.1] } },
      },
    },
    ...over,
  };
  return S.index(data);
}
const fan = (ix, rivals = []) => ({ team: "X", rivals, rivalsOf: () => [] });

test("stars rise with the raw value and keep its sign", () => {
  const steps = S.STAR_STEPS.conf;
  assert.strictEqual(S.toStars(0, steps), 0);
  assert.ok(S.toStars(0.02, steps) > S.toStars(0.01, steps));
  assert.strictEqual(S.toStars(-1, steps), -5);
  assert.strictEqual(S.toStars(0.07, steps), 3);
});

test("conference signal roots for the result that helps your title odds", () => {
  const ix = fixture();
  const r = S.scoreGame(ix, fan(ix), ix.data.games[1]);
  const conf = r.signals.find((s) => s.key === "conf");
  assert.ok(conf.stars < 0, "B winning helps X, and B is the away team");
  assert.strictEqual(r.pick, "B");
  assert.match(conf.short, /B win is .* for your Big 12 title shot/);
  assert.match(conf.text, /30% if A wins, 55% if B wins/);
});

test("résumé signal wants a team you beat to win", () => {
  const ix = fixture();
  const r = S.scoreGame(ix, fan(ix), ix.data.games[1]);
  const res = r.signals.find((s) => s.key === "resume");
  assert.ok(res.stars < 0, "B is away; X beat B, so X wants B to win");
});

test("own game is pinned first and picks your team", () => {
  const ix = fixture();
  const { rows } = S.scoreWeek(ix, fan(ix), 12);
  assert.strictEqual(rows[0].game.id, "g3");
  assert.strictEqual(rows[0].pick, "X");
  assert.ok(rows[0].mine);
});

test("rivals signal roots against a rival", () => {
  const ix = fixture();
  const r = S.scoreGame(ix, fan(ix, ["R"]), ix.data.games[2]);
  assert.strictEqual(r.pick, "O");
  assert.ok(r.heart);
  assert.match(r.signals.find((s) => s.key === "rivals").short, /^A loss|^It'd|^They're/);
  assert.deepStrictEqual(r.rival, { id: "R", playing: true }, "rooting against R, who is playing");
});

test("two rivals playing each other: no pick from rivals, just a note", () => {
  const ix = fixture();
  const s = S.scoreGame(ix, fan(ix, ["A", "B"]), ix.data.games[1]).signals.find((x) => x.key === "rivals");
  assert.ok(s.both);
  assert.strictEqual(s.stars, 0);
});

test("own game carries no stars", () => {
  const ix = fixture();
  assert.strictEqual(S.scoreGame(ix, fan(ix), ix.data.games[3]).stars, null);
});

test("headline names the stakes and the teams to pull for", () => {
  const ix = fixture();
  const { rows } = S.scoreWeek(ix, fan(ix), 12);
  const h = S.headline(ix, fan(ix), 12, rows);
  assert.match(h.stake, /X is in the thick of the Big 12 race: 40%/);
  assert.match(h.pull, /^Beat A/);
});

test("live interest: an underdog leading late is flagged", () => {
  const ix = fixture();
  const g = { ...ix.data.games[1], state: "in", period: 4, homeScore: 10, awayScore: 17, pHome: 0.8 };
  const r = S.scoreGame(ix, fan(ix), g);
  const li = S.liveInterest(ix, r);
  assert.match(li.why, /Upset watch: B leads in the 4th/);
  assert.strictEqual(li.going, "yes");
});

test("a rival's title odds count in games it isn't playing", () => {
  const ix = fixture();
  const r = S.scoreGame(ix, fan(ix, ["R"]), ix.data.games[1]);
  const riv = r.signals.find((s) => s.key === "rivals");
  assert.ok(riv.stars < 0, "R is better off when A wins, so root for B");
});

test("conference reputation only counts non-conference games of your league", () => {
  const ix = fixture();
  const rep = S.scoreGame(ix, fan(ix), ix.data.games[2]).signals.find((s) => s.key === "rep");
  assert.ok(rep && rep.stars > 0 && rep.soft, "R is a Big 12 team at home against the SEC");
  assert.ok(!S.scoreGame(ix, fan(ix), ix.data.games[1]).signals.find((s) => s.key === "rep"));
});

test("ranking signal: a team ranked just above you losing helps", () => {
  const ix = fixture();
  // A is No. 9, X is No. 11: A losing to unranked B helps X.
  const rank = S.scoreGame(ix, fan(ix), ix.data.games[1]).signals.find((s) => s.key === "rank");
  assert.ok(rank.stars < 0);
});

test("conflicting strong signals are flagged", () => {
  const ix = fixture();
  // Make B a team X lost to... and still want A to lose: flip X's odds so conf wants A.
  ix.data.confOdds[4].games.g1.X = [0.6, 0.3];
  const r = S.scoreGame(ix, fan(ix), ix.data.games[1]);
  assert.ok(r.conflict);
});

test("finished games score whether your pick won", () => {
  const ix = fixture();
  const g = ix.data.games[1];
  Object.assign(g, { done: true, winner: "B", homeScore: 10, awayScore: 20 });
  const r = S.scoreGame(ix, fan(ix), g);
  assert.strictEqual(r.result, "won");
});

test("live odds: a tie at kickoff keeps the line; a late deficit sinks the favorite", () => {
  const ix = fixture();
  const g = (o) => ({ home: "A", away: "B", pHome: 0.9, state: "in", ...o });
  assert.ok(Math.abs(S.liveP(ix, g({ period: 1, clock: "15:00", homeScore: 0, awayScore: 0 })) - 0.9) < 0.01);
  assert.ok(S.liveP(ix, g({ period: 4, clock: "3:00", homeScore: 10, awayScore: 17 })) < 0.1);
  assert.strictEqual(S.liveP(ix, g({ liveP: 0.42, homeScore: 0, awayScore: 0 })), 0.42, "ESPN's live number wins");
});

test("live re-scoring: an upset under way in a game you care about climbs", () => {
  const ix = fixture();
  const pre = ix.data.games[1];
  Object.assign(pre, { pHome: 0.9 });
  const before = S.scoreGame(ix, fan(ix), pre);
  const live = { ...pre, state: "in", period: 4, clock: "4:00", homeScore: 10, awayScore: 20 };
  const after = S.scoreGame(ix, fan(ix), live);
  assert.ok(after.pNow < 0.1);
  assert.strictEqual(after.preStars, before.stars);
  assert.ok(after.priority > before.priority * 1.2, `${after.priority} vs ${before.priority}`);
});

test("live odds come from the last point of ESPN's chart when there is one", () => {
  const ix = fixture();
  const g = { home: "A", away: "B", pHome: 0.9, state: "in", period: 2, clock: "5:00", homeScore: 0, awayScore: 0, wp: { pts: [[0, 900], [1500, 612]], final: false } };
  assert.strictEqual(S.liveP(ix, g), 0.612);
});

// Rankings move relative to each other: a team below you beating an unranked team only passes
// you if you lose; a team above you losing only drops below you if you win.
function ladderFixture() {
  const ix = fixture();
  const d = ix.data;
  d.teams.push({ id: "C", abbr: "C", name: "C", short: "C", conf: "8", record: [8, 2, 5, 2], fpi: 12, rank: 13, pickable: true },
    { id: "D", abbr: "D", name: "D", short: "D", conf: "8", record: [5, 5, 3, 4], fpi: 0, rank: null, pickable: true },
    { id: "E", abbr: "E", name: "E", short: "E", conf: "8", record: [9, 1, 6, 1], fpi: 15, rank: 9, pickable: true });
  // X (No. 11) hosts unranked B this week, 70% to win.
  Object.assign(d.games[3], { away: "B", pHome: 0.7 });
  d.games.push({ id: "g5", week: 12, date: "2026-11-21T20:00Z", home: "D", away: "C", conf: true, done: false, pHome: 0.4 },
    { id: "g6", week: 12, date: "2026-11-21T21:00Z", home: "D", away: "E", conf: true, done: false, pHome: 0.2 });
  return S.index(d);
}

test("rankings: a team below you beating an unranked team only matters if you lose", () => {
  const ix = ladderFixture();
  const s = S.scoreGame(ix, fan(ix), ix.data.games.find((g) => g.id === "g5")).signals.find((x) => x.key === "rank");
  assert.ok(s, "still a reason to root for D");
  assert.match(s.text, /No\. 13 C beating unranked D won't lift it past you \(No\. 11\) unless you lose to B/);
});

test("rankings: a team above you losing helps, as long as you win", () => {
  const ix = ladderFixture();
  const r = S.scoreGame(ix, fan(ix), ix.data.games.find((g) => g.id === "g6"));
  const s = r.signals.find((x) => x.key === "rank");
  assert.strictEqual(r.pick, "D");
  assert.match(s.text, /No\. 9 E losing to unranked D could drop it below you \(No\. 11\), as long as you beat B/);
});

test("rankings: if you've already won, the 'only if you lose' case has no effect", () => {
  const ix = ladderFixture();
  Object.assign(ix.data.games[3], { done: true, winner: "X", homeScore: 30, awayScore: 10 });
  const s = S.scoreGame(ix, fan(ix), ix.data.games.find((g) => g.id === "g5")).signals.find((x) => x.key === "rank");
  assert.ok(!s, "C can't pass X this week");
});

test("headline names both biggest games when they're within half a star", () => {
  const ix = fixture();
  const f = fan(ix, ["R"]);
  const { rows } = S.scoreWeek(ix, f, 12);
  const others = rows.filter((r) => !r.mine);
  others.forEach((r, i) => { r.stars = [4.5, 4][i] ?? 1; });
  let h = S.headline(ix, f, 12, rows);
  assert.strictEqual(h.biggest.length, 2);
  assert.match(h.talk, /^Two biggest games you're not in, about even: /);
  others[1].stars = 3;
  h = S.headline(ix, f, 12, rows);
  assert.strictEqual(h.biggest.length, 1);
  assert.match(h.talk, /^Biggest game you're not in: /);
});

test("résumé: only ranked or top-30 opponents count, and only for a team in the hunt", () => {
  const ix = fixture();
  const byId = (id) => ix.data.teams.find((t) => t.id === id);
  byId("X").sor = 12;
  byId("B").sor = 60; // X beat B, but B is nowhere near the poll
  ["R", "A", "O"].forEach((id, i) => { byId(id).sor = 20 + i; });
  let s = S.scoreGame(ix, fan(ix), ix.data.games[1]).signals.find((x) => x.key === "resume");
  assert.ok(!s, "a win over a team ranked 60th in résumé doesn't count");
  byId("B").sor = 28;
  s = S.scoreGame(S.index(ix.data), fan(ix), ix.data.games[1]).signals.find((x) => x.key === "resume");
  assert.match(s.text, /could get it ranked/);
  byId("X").sor = 70;
  byId("X").rank = null;
  s = S.scoreGame(S.index(ix.data), fan(ix), ix.data.games[1]).signals.find((x) => x.key === "resume");
  assert.ok(!s, "an unranked team outside the top 30 has no résumé to protect");
});

test("ladder: a ranked favorite against an unranked team is routine, unless an upset is under way", () => {
  const ix = ladderFixture();
  const g6 = ix.data.games.find((g) => g.id === "g6"); // unranked D hosts No. 9 E, which is 80% to win
  assert.strictEqual(S.scoreGame(ix, fan(ix), g6).routine, true);
  const live = { ...g6, state: "in", period: 4, clock: "5:00", homeScore: 24, awayScore: 17 };
  assert.strictEqual(S.scoreGame(ix, fan(ix), live).routine, false, "D leads late: worth watching");
  const upset = { ...g6, state: "post", done: true, winner: "D", homeScore: 27, awayScore: 24 };
  assert.strictEqual(S.scoreGame(ix, fan(ix), upset).routine, false, "D won: the upset stays out of the chalk fold");
  const chalk = { ...g6, state: "post", done: true, winner: "E", homeScore: 10, awayScore: 31 };
  assert.strictEqual(S.scoreGame(ix, fan(ix), chalk).routine, true, "E won as expected: still chalk");
});

test("a game that was chalk before kickoff but isn't now came out of the fold", () => {
  const ix = ladderFixture();
  const g6 = ix.data.games.find((g) => g.id === "g6"); // unranked D hosts No. 9 E, which is 80% to win
  assert.strictEqual(S.scoreGame(ix, fan(ix), g6).unfolded, false, "still chalk");
  const live = { ...g6, state: "in", period: 4, clock: "5:00", homeScore: 24, awayScore: 17 };
  assert.strictEqual(S.scoreGame(ix, fan(ix), live).unfolded, true, "an upset under way");
  const won = { ...g6, state: "post", done: true, winner: "D", homeScore: 27, awayScore: 24 };
  assert.strictEqual(S.scoreGame(ix, fan(ix), won).unfolded, true, "an upset that happened");
});

test("a big upset is a winner given under 25% before kickoff, and only once it's final", () => {
  const ix = ladderFixture();
  const g6 = ix.data.games.find((g) => g.id === "g6");
  const done = (winner) => ({ ...g6, state: "post", done: true, winner, homeScore: 1, awayScore: 0 });
  const r = S.scoreGame(ix, fan(ix), done("D"));
  assert.strictEqual(r.upset.winner, "D");
  assert.ok(Math.abs(r.upset.pre - r.p) < 1e-9, "D is home: its odds are pHome");
  assert.strictEqual(S.scoreGame(ix, fan(ix), done("E")).upset, null, "the favorite won");
  assert.strictEqual(S.scoreGame(ix, fan(ix), { ...g6, state: "in", homeScore: 28, awayScore: 0 }).upset, null, "not final yet");
  assert.strictEqual(S.scoreGame(ix, fan(ix), { ...done("D"), pHome: 0.3 }).upset, null, "30% winning isn't a big upset");
});

test("ladder: two ranked teams near you meeting is not routine", () => {
  const ix = ladderFixture();
  ix.data.games.push({ id: "g7", week: 12, date: "2026-11-21T23:00Z", home: "C", away: "E", conf: true, done: false, pHome: 0.45 });
  const ix2 = S.index(ix.data);
  const r = S.scoreGame(ix2, fan(ix2), ix2.data.games.find((g) => g.id === "g7"));
  assert.strictEqual(r.group, "rank");
  assert.strictEqual(r.routine, false);
});

test("headline for a past week gives your result, not 'Beat X'", () => {
  const ix = fixture();
  Object.assign(ix.data.games[3], { done: true, winner: "A", homeScore: 17, awayScore: 24 });
  const { rows } = S.scoreWeek(S.index(ix.data), fan(ix), 12);
  const h = S.headline(ix, fan(ix), 12, rows);
  assert.match(h.pull, /^Lost to A 17-24/);
});

test("a rival affected from the outside is named, but not as playing", () => {
  const ix = fixture();
  const r = S.scoreGame(ix, fan(ix, ["R"]), ix.data.games[1]);
  const s = r.signals.find((x) => x.key === "rivals");
  assert.deepStrictEqual(s.rivals, ["R"]);
  assert.strictEqual(s.playing, null);
});

test("a split involving a rival is said in fan terms", () => {
  const ix = fixture();
  ix.data.confOdds[4].games.g1.X = [0.6, 0.3];
  const r = S.scoreGame(ix, fan(ix, ["R"]), ix.data.games[1]);
  if (r.split) assert.doesNotMatch(r.split, /rivals says|matters more/);
});

test("teams you've played: a heavy favorite against an unranked team is chalk", () => {
  const ix = fixture();
  const g = ix.data.games[1]; // A hosts B; X beat B
  Object.assign(g, { pHome: 0.15 }); // B is an 85% favorite on the road
  ix.data.confOdds[4].games.g1 = {}; // no title-race reason, so the résumé leads
  ix.data.teams.find((t) => t.id === "A").rank = null;
  const r = S.scoreGame(S.index(ix.data), fan(ix), g);
  assert.strictEqual(r.group, "resume");
  assert.strictEqual(r.routine, true);
  const live = { ...g, state: "in", period: 4, clock: "4:00", homeScore: 24, awayScore: 20 };
  assert.strictEqual(S.scoreGame(S.index(ix.data), fan(ix), live).routine, false, "upset under way");
  const upset = { ...g, state: "post", done: true, winner: "A", homeScore: 24, awayScore: 20 };
  assert.strictEqual(S.scoreGame(S.index(ix.data), fan(ix), upset).routine, false, "upset happened");
  const chalk = { ...g, state: "post", done: true, winner: "B", homeScore: 10, awayScore: 31 };
  assert.strictEqual(S.scoreGame(S.index(ix.data), fan(ix), chalk).routine, true, "favorite won: still chalk");
  Object.assign(g, { pHome: 0.45 });
  assert.strictEqual(S.scoreGame(S.index(ix.data), fan(ix), g).routine, false, "a real game");
});

test("a card's reason always agrees with its pick", () => {
  const ix = fixture();
  ix.data.confOdds[4].games.g1.X = [0.6, 0.3]; // title race says A; résumé and rankings say B
  const r = S.scoreGame(ix, fan(ix, ["R"]), ix.data.games[1]);
  const lead = r.signals.find((s) => s.short === r.reason);
  assert.ok(lead && lead.rel > 0, `reason "${r.reason}" should support the pick`);
});

test("FCS teams never move in the rankings, and don't count for league pride", () => {
  const ix = fixture();
  ix.data.teams.push({ id: "F", abbr: "F", name: "F", short: "F", conf: "29", record: [5, 5, 3, 3], fpi: null, rank: null, pickable: false });
  ix.data.games.push({ id: "g8", week: 12, date: "2026-11-21T18:00Z", home: "R", away: "F", conf: false, done: false, pHome: 0.98 });
  const ix2 = S.index(ix.data);
  const r = S.scoreGame(ix2, fan(ix2), ix2.data.games.find((g) => g.id === "g8"));
  const rank = r.signals.find((s) => s.key === "rank");
  assert.ok(!rank || !/^F /.test(rank.text), "F can't climb past anyone");
  assert.ok(!r.signals.find((s) => s.key === "rep"), "no league pride against an FCS team");
});

test("a finished game keeps its title-race reason, rebuilt from the odds recorded at the final", () => {
  const ix = fixture();
  const g = ix.data.games[1]; // X: 30% if A wins, 55% if B wins; A is a 60% favorite
  const before = S.scoreGame(ix, fan(ix), g);
  Object.assign(g, { done: true, winner: "B", homeScore: 10, awayScore: 20 });
  delete ix.data.confOdds[4].games.g1; // Title Paths drops a finished game from its odds
  ix.data.confOdds[4].moved = { g1: { X: [0.40, 0.55] } }; // and records before/after instead
  const after = S.scoreGame(S.index(ix.data), fan(ix), g);
  const conf = after.signals.find((s) => s.key === "conf");
  assert.ok(conf, "title-race reason kept");
  assert.strictEqual(after.pick, before.pick, "same pick");
  assert.ok(Math.abs(after.stars - before.stars) <= 0.5, `rating about the same (${before.stars} -> ${after.stars})`);
  assert.match(conf.text, /40% before, 55% after B won/);
});

// ---- aftermath: records before and after a finished game ----

function afterFixture() {
  const team = (id, conf = "4") => ({ id, abbr: id, name: id, short: id, conf, record: [0, 0], fpi: 10, rank: null, pickable: true });
  const g = (id, date, home, away, winner, conf = false) => ({ id, week: 1, date, home, away, conf, done: true, winner, homeScore: 1, awayScore: 0 });
  return S.index({
    season: 2026, week: 5,
    confs: { 4: { name: "Big 12", p4: true }, 8: { name: "SEC", p4: true }, 18: { name: "FBS Independents" } },
    teams: [team("X"), team("B"), team("C"), team("O", "8"), team("P", "8"), team("ND", "18"), team("ARMY", "18"), team("F", "999")].map((t) => (t.id === "ND" ? { ...t, id: "87" } : t)),
    games: [
      g("a", "2026-09-05T19:00Z", "X", "B", "X", true), // X beat B
      g("b", "2026-09-06T19:00Z", "B", "O", "B"), // league 1-0
      g("c", "2026-09-07T19:00Z", "C", "P", "P"), // league 1-1
      g("d", "2026-09-08T19:00Z", "B", "87", "87"), // Notre Dame counts: league 1-2
      g("e", "2026-09-09T19:00Z", "C", "ARMY", "C"), // other independents don't
      g("f", "2026-09-10T19:00Z", "C", "F", "C"), // nor FCS
      g("h", "2026-09-12T19:00Z", "O", "B", "B"), // the game under test
      g("i", "2026-09-20T19:00Z", "B", "P", "P"), // after it: not counted
    ],
  });
}

test("a cross-league result moves your league's record, counted up to that game", () => {
  const ix = afterFixture();
  const h = ix.data.games.find((x) => x.id === "h");
  const a = S.aftermath(ix, { team: "X" }, h);
  const rep = a.find((x) => x.key === "rep");
  assert.deepStrictEqual(rep.items[0], { tag: "Big 12", was: [1, 2], now: [2, 2], good: true });
});

test("no league line for an unfinished game or a conference game", () => {
  const ix = afterFixture();
  const h = { ...ix.data.games.find((x) => x.id === "h") };
  assert.deepStrictEqual(S.aftermath(ix, { team: "X" }, { ...h, done: false }), []);
  assert.ok(!S.aftermath(ix, { team: "X" }, { ...h, conf: true }).some((x) => x.key === "rep"));
});

// A league of eight, ranked by the CFP on Nov 3; each team has played three games by then.
function rankFixture(extra = [], history) {
  const ids = ["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8"];
  const teams = ids.map((id, i) => ({ id, abbr: id, short: id, conf: "4", fpi: 20 - 3 * i, rank: i < 6 ? i + 1 : null }));
  const games = [];
  let n = 0;
  const day = (d) => `2026-${d}T19:00Z`;
  // Three rounds before the poll: the better team wins at home.
  for (const [d, pairs] of [["10-10", [[0, 1], [2, 3], [4, 5], [6, 7]]], ["10-17", [[0, 2], [1, 3], [4, 6], [5, 7]]], ["10-24", [[0, 3], [1, 2], [4, 7], [5, 6]]]]) {
    for (const [h, a] of pairs) games.push({ id: "p" + n++, week: 8, date: day(d), home: ids[h], away: ids[a], conf: true, done: true, winner: ids[h] });
  }
  games.push(...extra.map((g, k) => ({ id: "x" + k, week: 10, date: day(g.d), home: g.home, away: g.away, conf: true, done: true, winner: g.winner })));
  return S.index({ season: 2026, week: 10, poll: { poll: "CFP", date: "2026-11-03T08:00Z" }, confs: { 4: { name: "Big 12", p4: true } }, teams, games, history });
}
const rankOut = (ix, team, gid) => S.aftermath(ix, { team }, ix.data.games.find((g) => g.id === gid)).find((x) => x.key === "rank") || {};
const rankLine = (ix, team, gid) => rankOut(ix, team, gid).items || [];

test("losing to an unranked team drops your estimated poll rank and SOR", () => {
  const ix = rankFixture([{ d: "11-07", home: "T7", away: "T3", winner: "T7" }]);
  const [cfp, sor] = rankLine(ix, "T3", "x0");
  assert.strictEqual(cfp.tag, "CFP");
  assert.strictEqual(cfp.was, 3);
  assert.ok(cfp.now >= 6, `fell from 3 to ${cfp.now}`); // below everyone ranked 4-6
  assert.strictEqual(cfp.good, false);
  assert.strictEqual(sor.tag, "SOR");
  assert.ok(sor.now > sor.was && !sor.good);
});

test("a team ranked just above you losing moves you up", () => {
  const ix = rankFixture([{ d: "11-07", home: "T8", away: "T4", winner: "T8" }]);
  const cfp = rankLine(ix, "T5", "x0").find((x) => x.tag === "CFP");
  assert.deepStrictEqual([cfp.was, cfp.now, cfp.good], [5, 4, true]);
});

test("games before the poll don't move the poll estimate, and SOR waits for three games", () => {
  const ix = rankFixture([{ d: "11-01", home: "T8", away: "T4", winner: "T8" }]);
  assert.ok(!rankLine(ix, "T5", "x0").some((x) => x.tag === "CFP"));
  assert.deepStrictEqual(rankLine(ix, "T1", "p4"), []); // T1's second game
});

// ESPN's releases around T3's loss to T7 on Nov 7: CFP No. 3 on Nov 3, No. 9 on Nov 10; SOR 5th
// after three games, 14th after four.
const CFP_REL = [{ week: 10, date: "2026-11-03T08:00Z", ranks: { T3: 3, T5: 5 } }, { week: 11, date: "2026-11-10T08:00Z", ranks: { T3: 9, T5: 4 } }];
const SOR_REL = [{ week: 9, ranks: { T3: [5, 3] } }, { week: 10, ranks: { T3: [14, 4] } }];

test("once ESPN publishes, your own game shows the real move", () => {
  const ix = rankFixture([{ d: "11-07", home: "T7", away: "T3", winner: "T7" }], { CFP: CFP_REL, SOR: SOR_REL });
  const out = rankOut(ix, "T3", "x0");
  assert.strictEqual(out.label, "Rank");
  assert.deepStrictEqual(out.items.map((it) => [it.tag, it.was, it.now, it.good, it.est]), [["CFP", 3, 9, false, false], ["SOR", 5, 14, false, false]]);
});

test("the poll can be real while SOR is still an estimate", () => {
  const ix = rankFixture([{ d: "11-07", home: "T7", away: "T3", winner: "T7" }], { CFP: CFP_REL, SOR: SOR_REL.slice(0, 1) });
  const out = rankOut(ix, "T3", "x0");
  assert.strictEqual(out.label, "Rank");
  assert.deepStrictEqual(out.items.map((it) => [it.tag, it.est]), [["CFP", false], ["SOR", true]]);
});

test("someone else's game keeps the estimate, and so do two games of yours in one week", () => {
  const other = rankFixture([{ d: "11-07", home: "T8", away: "T4", winner: "T8" }], { CFP: CFP_REL, SOR: SOR_REL });
  assert.strictEqual(rankOut(other, "T5", "x0").label, "Est. rank");
  const two = rankFixture([{ d: "11-05", home: "T3", away: "T8", winner: "T3" }, { d: "11-07", home: "T7", away: "T3", winner: "T7" }], { CFP: CFP_REL });
  const cfp = rankLine(two, "T3", "x1").find((it) => it.tag === "CFP");
  assert.strictEqual(cfp.est, true);
});

test("games before the committee's first ranking show the AP poll's real move", () => {
  const AP = [{ week: 8, date: "2026-10-18T07:00Z", ranks: { T4: 4 } }, { week: 9, date: "2026-10-25T07:00Z", ranks: { T4: 7 } }];
  const ix = rankFixture([], { AP, CFP: CFP_REL });
  const ap = rankLine(ix, "T4", "p8"); // T4 loses at T1 on Oct 24
  assert.deepStrictEqual(ap.find((it) => it.tag === "AP"), { tag: "AP", was: 4, now: 7, good: false, est: false });
});

// ---- around the country -------------------------------------------------------------------

// Two games with the same stakes (neither touches a title race or a ranked team) differing only
// in the odds and the result.
function pair(a, b) {
  const ix = fixture();
  ix.data.games.push({ id: "n1", week: 12, date: "2026-11-21T19:00Z", home: "B", away: "O", conf: false, ...a });
  ix.data.games.push({ id: "n2", week: 12, date: "2026-11-21T19:00Z", home: "B", away: "O", conf: false, ...b });
  const ix2 = S.index(ix.data);
  const by = new Map(S.scoreNationalWeek(ix2, 12).map((r) => [r.game.id, r]));
  return [by.get("n1"), by.get("n2")];
}

test("national: a coin flip outranks a mismatch with the same stakes", () => {
  const [flip, lock] = pair({ pHome: 0.5 }, { pHome: 0.9 });
  assert.ok(flip.priority > lock.priority);
});

test("national: a finished upset outranks a coin flip landing, however big the margin", () => {
  const [upset, flip] = pair(
    { pHome: 0.85, done: true, winner: "O", homeScore: 3, awayScore: 45 },
    { pHome: 0.5, done: true, winner: "B", homeScore: 24, awayScore: 21 });
  assert.ok(upset.priority > flip.priority);
  assert.ok(upset.upset, "marked as a big upset");
});

test("national: an underdog leading big ranks above the same game before kickoff", () => {
  const [live, pre] = pair(
    { pHome: 0.8, state: "in", period: 3, clock: "5:00", homeScore: 3, awayScore: 31 },
    { pHome: 0.8 });
  assert.ok(live.priority > pre.priority);
});

test("national: title-race stakes come from every team the result moves", () => {
  const ix = fixture();
  ix.teams.get("A").rank = null; // no playoff line in play, so the title race leads
  const r = S.scoreNational(ix, ix.data.games.find((g) => g.id === "g1"));
  assert.ok(Math.abs(r.title.raw - (0.25 + 0.04) / 2) < 1e-9);
  assert.strictEqual(r.lead, "title");
  assert.strictEqual(r.reason, "X's Big 12 title-game odds: 30% if A wins, 55% if B wins");
});

test("national: a ranked favorite near a line carries playoff stakes", () => {
  const ix = fixture();
  const r = S.scoreNational(ix, ix.data.games.find((g) => g.id === "g2"));
  assert.ok(r.playoff && r.playoff.lines[0].team === "R" && r.playoff.lines[0].line === 12);
  assert.match(r.reason, /No\. 6 R out of the top 12/);
});

test("national: filters by Top 25 and by conference", () => {
  const ix = fixture();
  const g = (id) => ix.data.games.find((x) => x.id === id);
  assert.ok(S.inFilter(ix, g("g1"), "top25")); // A is ranked
  assert.ok(S.inFilter(ix, g("g2"), "8")); // O is SEC
  assert.ok(!S.inFilter(ix, g("g1"), "8"));
  assert.ok(S.inFilter(ix, g("g1"), "all"));
});

test("national: about() says who a team is", () => {
  const ix = fixture();
  const lines = S.about(ix, "X", ix.data.games.find((g) => g.id === "g3"));
  assert.deepStrictEqual(lines, ["6-4 (4-3 Big 12)", "40% to reach the Big 12 title game", "last beat B 30-20"]);
});

// ---- title weekend: the playoff field ---------------------------------------------------------

// Fourteen ranked teams and two title games: a Power 4 one between No. 3 and No. 12, and a Group
// of Five one between two unranked teams, whose winner is the fifth-best champion.
function titleFixture(over = {}) {
  const team = (id, conf, rank, extra = {}) => ({ id, abbr: id, name: id, short: id, conf, record: [10, 2, 7, 1], fpi: 10, rank, sor: rank || 60, pickable: true, ...extra });
  const teams = [];
  for (let r = 1; r <= 14; r++) teams.push(team("R" + r, "8", r));
  teams[2] = team("P", "4", 3); teams[11] = team("Q", "4", 12);
  teams.push(team("G", "37", null, { sor: 40 }), team("H", "37", null, { sor: 50 }));
  const data = {
    season: 2026, week: 14,
    confs: { 4: { name: "Big 12", p4: true }, 8: { name: "SEC", p4: true }, 37: { name: "Sun Belt", p4: false } },
    teams,
    games: [
      { id: "t1", week: 14, date: "2026-12-05T01:00Z", home: "P", away: "Q", conf: false, done: false, pHome: 0.7, title: "4" },
      { id: "t2", week: 14, date: "2026-12-05T17:00Z", home: "G", away: "H", conf: false, done: false, pHome: 0.6, title: "37" },
    ],
    titles: [], confOdds: {},
    ...over,
  };
  return S.index(data);
}

test("field: the Group of Five title game's winner takes the fifth champion's spot", () => {
  const ix = titleFixture();
  const m = S.bracket(ix, 14);
  const g = m.games.get("t2");
  assert.ok(g.ifHome.get("G").pIn > 0.95, "G is in when it wins");
  assert.ok(g.ifAway.get("G").pIn < 0.05, "and out when it loses");
  assert.ok(g.ifAway.get("H").pIn > 0.95);
  // Its auto bid pushes out an at-large team: No. 12 Q is a long shot without its own title.
  assert.ok(m.teams.get("Q").pIn < 0.6);
  assert.strictEqual(m.chalk.length, 12);
  assert.ok(m.chalk.find((x) => x.id === "G").champ);
  assert.strictEqual(S.bracketReason(ix, ix.data.games[1], S.bracketImpact(ix, ix.data.games[1], m)), "Winner's in the playoff, loser's out");
});

test("field: a bubble team's title game decides its spot, and the odds are the same every time", () => {
  const ix = titleFixture();
  const g = S.bracket(ix, 14).games.get("t1");
  assert.ok(g.ifAway.get("Q").pIn > 0.9, "Q (No. 12) wins its title and is in");
  assert.ok(g.ifHome.get("Q").pIn < 0.4);
  const again = S.bracket(titleFixture(), 14).teams.get("Q").pIn;
  assert.strictEqual(again, S.bracket(ix, 14).teams.get("Q").pIn);
});

test("field: a finished title game is settled, and still knows what the other result would have done", () => {
  const ix = titleFixture();
  Object.assign(ix.data.games[1], { done: true, winner: "H", homeScore: 10, awayScore: 24 });
  const m = S.bracket(ix, 14);
  assert.ok(m.teams.get("H").pIn > 0.95 && m.teams.get("G").pIn < 0.05);
  const b = S.bracketImpact(ix, ix.data.games[1], m);
  assert.ok(b && b.raw > 0.5, "the stakes it had stay");
  assert.match(S.bracketReason(ix, ix.data.games[1], b), /after the (win|loss).*had it gone the other way/);
});

test("field: a fan's weekend roots for the result that helps its spot", () => {
  const ix = titleFixture();
  const fb = S.fanBracket(ix, S.bracket(ix, 14), "R11");
  const t1 = fb.games.find((x) => x.g.id === "t1");
  assert.strictEqual(t1.pick, "P", "No. 11 wants the No. 12 team to lose its title game");
  assert.ok(t1.ifPick > t1.ifOther);
});

test("field: title games rank by the field model on the national page", () => {
  const ix = titleFixture();
  const rows = S.scoreNationalWeek(ix, 14);
  assert.ok(rows.every((r) => r.field), "both title games carry field stakes");
  assert.ok(rows.every((r) => r.stars >= 3));
});

test("field: no model outside title weekend or under another format", () => {
  assert.strictEqual(S.bracket(fixture(), 12), null);
  assert.strictEqual(S.bracket(titleFixture({ season: 2027 }), 14), null);
});

// ---- in hindsight ----------------------------------------------------------------------------

/** A finished week-10 game, A (ranked 9 going in) losing at home to B, with the polls either side. */
function hindsightFixture(over = {}) {
  const team = (id, extra = {}) => ({ id, abbr: id, name: id, short: id, conf: "4", record: [6, 4, 4, 3], fpi: 10, rank: null, pickable: true, ...extra });
  const g = { id: "h1", week: 10, date: "2026-11-07T19:00Z", home: "A", away: "B", conf: true, done: true, winner: "B", homeScore: 17, awayScore: 24, pHome: 0.85 };
  return S.index({
    season: 2026, week: 12,
    confs: { 4: { name: "Big 12", p4: true } },
    teams: [team("A", { rank: 15, record: [8, 2, 6, 2] }), team("B", { record: [3, 7, 2, 5] })],
    games: [
      ...[1, 2, 3, 4, 5, 6].map((w) => ({ id: "a" + w, week: w, date: `2026-09-${10 + w}T19:00Z`, home: "A", away: "Z" + w, done: true, winner: "A", homeScore: 30, awayScore: 10 })),
      g,
    ],
    confOdds: { 4: { name: "Big 12", teams: {}, games: {}, moved: { h1: { A: [0.6, 0.2], B: [0, 0] } } } },
    history: {
      AP: [{ week: 10, date: "2026-11-03T00:00Z", ranks: { A: 9 } }, { week: 11, date: "2026-11-10T00:00Z", ranks: { A: 15 } }],
    },
    ...over,
  });
}

test("hindsight: a finished game says what it did, from the real polls and title odds", () => {
  const ix = hindsightFixture();
  const texts = S.hindsight(ix, ix.data.games.find((g) => g.id === "h1")).map((x) => x.text);
  assert.ok(texts.includes("B won as a 15% underdog"), texts.join(" / "));
  assert.ok(texts.includes("A's Big 12 title-game odds went 60% → 20%"), texts.join(" / "));
  assert.ok(texts.includes("A fell from No. 9 to No. 15 in the AP poll, outside the top 12"), texts.join(" / "));
  assert.ok(texts.includes("A's first loss (6-1)"), texts.join(" / "));
  assert.ok(texts.includes("A is No. 15 now (8-2), a win that has aged well for B"), texts.join(" / "));
  assert.strictEqual(texts[0], "A's Big 12 title-game odds went 60% → 20%", "a 40-point swing leads");
  const unranked = hindsightFixture({ teams: [{ id: "A", abbr: "A", short: "A", conf: "4", record: [8, 2, 6, 2], fpi: 20 }, { id: "B", abbr: "B", short: "B", conf: "4", record: [3, 7, 2, 5], fpi: 1 }] });
  assert.ok(S.hindsight(unranked, unranked.data.games.find((g) => g.id === "h1")).some((x) => x.text === "B is 3-7 now, a loss that has aged badly for A"));
});

test("hindsight: clinching and elimination, and nothing before the final", () => {
  const ix = hindsightFixture({ confOdds: { 4: { name: "Big 12", teams: {}, games: {}, moved: { h1: { B: [0.4, 1], A: [0.3, 0] } } } } });
  const g = ix.data.games.find((x) => x.id === "h1");
  const texts = S.hindsight(ix, g).map((x) => x.text);
  assert.ok(texts.includes("The win put B in the Big 12 title game"), texts.join(" / "));
  assert.ok(texts.includes("The loss knocked A out of the Big 12 title race"), texts.join(" / "));
  assert.deepStrictEqual(S.hindsight(ix, { ...g, done: false, winner: null }), []);
});

test("hindsight: no poll line until the next poll is out, and none across two games", () => {
  const one = hindsightFixture({ history: { AP: [{ week: 10, date: "2026-11-03T00:00Z", ranks: { A: 9 } }] } });
  assert.ok(!S.hindsight(one, one.data.games.find((g) => g.id === "h1")).some((x) => x.key === "poll"));
  const two = hindsightFixture();
  two.played.get("A").push({ id: "x", date: "2026-11-08T19:00Z", home: "A", away: "Q", done: true, winner: "A" });
  assert.ok(!S.hindsight(two, two.data.games.find((g) => g.id === "h1")).some((x) => x.key === "poll"));
});

test("a past game's teams carry the rank they had going in and the record it left them", () => {
  const ix = hindsightFixture();
  const g = ix.data.games.find((x) => x.id === "h1");
  assert.strictEqual(S.rankAt(ix, "A", g), 9, "the poll before kickoff, not today's 15");
  assert.deepStrictEqual(S.recordAt(ix, "A", g), [6, 1], "six wins, then this loss");
  assert.deepStrictEqual(S.recordAt(ix, "A", ix.data.games.find((x) => x.id === "a3")), [3, 0]);
  const ahead = { id: "n", week: 12, date: "2026-11-21T19:00Z", home: "A", away: "B", done: false };
  assert.strictEqual(S.rankAt(ix, "A", ahead), 15, "a game to come: today's rank");
  assert.deepStrictEqual(S.recordAt(ix, "A", ahead), [8, 2]);
  const bare = hindsightFixture({ history: undefined });
  assert.strictEqual(S.rankAt(bare, "A", g), 15, "no poll history: today's rank");
});

test("estimate: ESPN's odds worked out from FPI, site, rest and travel", () => {
  const at = (loc, fpi, id) => ({ id, abbr: id, name: id, short: id, conf: "4", record: [0, 0], fpi, loc });
  const utah = at([40.76, -111.89], 20.03, "U"), miami = at([25.94, -80.25], 23.57, "M");
  const po = (id, round, date, home, away, loc) => ({ id, round, date, loc, home: { id: home }, away: { id: away } });
  const data = {
    season: 2026, confs: { 4: { name: "Big 12", p4: true } }, teams: [utah, miami],
    games: [{ id: "u", date: "2026-12-05T01:00Z", home: "U", away: "x", canceled: false }],
    playoff: { games: [po("fr", 1, "2026-12-20T00:30Z", "M", "y"), po("qf", 2, "2026-12-31T00:30Z", "U", "M", [33.54, -112.19])], bowls: [] },
  };
  const ix = S.index(data), qf = { id: "qf", date: "2026-12-31T00:30Z", home: "U", away: "M", neutral: true };
  // ESPN's own number for this game (the 2026 Fiesta Bowl) was 49.55%, a margin of -0.15
  assert.ok(Math.abs(S.estimate(ix, qf) - 0.4955) < 0.01, String(S.estimate(ix, qf)));
  assert.strictEqual(S.pHome(ix, { ...qf, pHome: 0.4 }), 0.4, "ESPN's odds win when there are any");
  // the same matchup from either side
  const flip = { ...qf, home: "M", away: "U" };
  assert.ok(Math.abs(S.estimate(ix, qf) + S.estimate(ix, flip) - 1) < 1e-6);
  // rest: a team that played more recently does worse, and past the cap it stops mattering
  const last = (d) => S.estimate(ix, { ...qf, lastHome: d });
  assert.ok(last("2026-12-24T00:30Z") < last("2026-12-05T01:00Z"));
  assert.strictEqual(last("2026-12-05T01:00Z"), last("2026-11-28T01:00Z"));
  // a campus game gives the host home field, and the visitor all the travel
  assert.ok(S.estimate(ix, { id: "z", date: "2026-10-01T00:00Z", home: "U", away: "M", neutral: false }) > 0.5);
  // no locations or schedule: ratings alone
  const bare = S.index({ season: 2026, confs: {}, teams: [{ id: "a", fpi: 5 }, { id: "b", fpi: 5 }], games: [] });
  assert.ok(Math.abs(S.estimate(bare, { home: "a", away: "b", neutral: true, date: "2026-10-01T00:00Z" }) - 0.5) < 1e-6);
});

test("bracketReach: every team's odds of each round, over every way the bracket can go", () => {
  const side = (id) => ({ id: id || null });
  const mk = (over = {}) => {
    const s1 = { key: "s1", top: side("A"), bot: side("B"), game: over.s1 }, s2 = { key: "s2", top: side("C"), bot: side("D") };
    return [s1, s2, { key: "final", top: side(over.top), bot: side(), feeds: [s1, s2] }];
  };
  const str = { A: 4, B: 1, C: 3, D: 2 }, p = (m, a, b) => str[a] / (str[a] + str[b]);
  const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-12, `${x} vs ${y}`);
  const r = S.bracketReach(mk(), p), fin = r.get("final");
  near(fin.in.get("A"), 0.8);
  near(fin.win.get("A"), 0.8 * (0.6 * 4 / 7 + 0.4 * 4 / 6));
  near([...fin.win.values()].reduce((a, b) => a + b, 0), 1);
  // a team your picks put in the final doesn't change anyone's odds
  assert.deepStrictEqual(S.bracketReach(mk({ top: "B" }), p).get("final"), fin);
  // the odds of an exact bracket: its picks' odds multiplied
  const odds = (only, g) => [...S.bracketReach(g || mk(), p, only).get("final").win.values()].reduce((a, b) => a + b, 0);
  near(odds({ s1: "A", s2: "D", final: "A" }), 0.8 * 0.4 * 4 / 6);
  // some games unpicked: every way they can go counts, so a champion alone is its title odds
  near(odds({ final: "A" }), fin.win.get("A"));
  near(odds({ s1: "A" }), 0.8);
  // a finished game is certain, and its loser is out
  const done = { done: true, home: { id: "A" }, away: { id: "B", winner: true } };
  const after = S.bracketReach(mk({ s1: done }), p).get("final");
  assert.strictEqual(after.in.get("B"), 1);
  assert.strictEqual(after.win.has("A"), false);
});
