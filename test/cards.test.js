// cards.js: this site's games in cfb-ui's model, and the shared card drawing every game in the
// committed data file. Needs the cfb-kit submodule (git submodule update --init).
const test = require("node:test");
const assert = require("node:assert");
const S = require("../score.js");
const C = require("../cards.js");
const UI = require("../vendor/cfb-kit/ui/cfb-ui.js");
const DATA = require("../data.json");

const IX = S.index(DATA);
const find = (f) => DATA.games.find(f);

test("every game converts and draws as a card", () => {
  for (const g of DATA.games) {
    const m = C.gameOf(IX, g);
    assert.ok(["pre", "in", "post"].includes(m.state), g.id);
    const html = UI.card(m);
    assert.match(html, /^<article class="cfb-card cfb-(pre|in|post|canceled)"/, g.id);
    assert.ok(html.includes(UI.esc(S.name(IX, g.home))), g.id);
  }
});

test("a finished game: post, its winner, both scores", () => {
  const g = find((x) => x.done && !x.canceled && x.winner && x.homeScore != null);
  const m = C.gameOf(IX, g);
  assert.strictEqual(m.state, "post");
  assert.strictEqual(m.winner, g.winner === g.home ? "home" : "away");
  assert.deepStrictEqual([m.away.score, m.home.score], [g.awayScore, g.homeScore]);
});

test("before kickoff: pregame odds from the score model, or the card's own", () => {
  const g = find((x) => !x.done && x.state !== "in");
  const m = C.gameOf(IX, g);
  assert.strictEqual(m.state, "pre");
  assert.ok(Math.abs(m.home.winOdds + m.away.winOdds - 1) < 1e-9);
  assert.strictEqual(C.gameOf(IX, g, { p: 0.8 }).home.winOdds, 0.8);
});

test("the pick is tagged, 'you' on the fan's own game; teams link to their week, or else their season", () => {
  const g = find((x) => !x.done);
  assert.strictEqual(C.gameOf(IX, g, { pick: g.home }).home.badge, "pick");
  assert.strictEqual(C.gameOf(IX, g, { pick: g.home, mine: true }).home.badge, "you");
  assert.strictEqual(C.gameOf(IX, g).home.badge, undefined);
  const withPage = DATA.teams.find((t) => t.pickable);
  const without = DATA.teams.find((t) => !t.pickable && !t.abbr);
  const other = DATA.teams.find((t) => !t.pickable && t.abbr);
  const h = find((x) => x.home === withPage.id || x.away === withPage.id);
  const side = (m) => (m.home.id === withPage.id ? m.home : m.away);
  assert.strictEqual(side(C.gameOf(IX, h, { links: true })).href, "#" + encodeURIComponent(withPage.abbr));
  assert.strictEqual(side(C.gameOf(IX, h)).href, undefined);
  const n = find((x) => x.home === without.id || x.away === without.id);
  if (n) {
    const m = C.gameOf(IX, n, { links: true });
    assert.strictEqual((m.home.id === without.id ? m.home : m.away).href, undefined);
  }
  const o = find((x) => x.home === other.id || x.away === other.id);
  const om = C.gameOf(IX, o, { links: true });
  assert.strictEqual((om.home.id === other.id ? om.home : om.away).href, "#" + encodeURIComponent(other.abbr) + "/season");
});

test("a game under way: the ball goes to the team that has it", () => {
  const g = { ...find((x) => !x.done), state: "in", possession: null, homeScore: 7, awayScore: 3 };
  g.possession = g.home;
  const m = C.gameOf(IX, g);
  assert.strictEqual(m.state, "in");
  assert.deepStrictEqual([m.home.ball, m.away.ball], [true, false]);
  assert.match(UI.teams(m), /cfb-ball/);
});

test("a canceled game is over, with no winner", () => {
  const g = { ...find((x) => !x.done), canceled: true, done: true, winner: null };
  const m = C.gameOf(IX, g);
  assert.strictEqual(m.state, "post");
  assert.strictEqual(m.canceled, true);
  assert.strictEqual(m.winner, null);
  assert.match(UI.card(m), /cfb-canceled/);
});

test("a finished game's card shows each team's rank going in and its record after", () => {
  const S = require("../score.js");
  const g = { id: "c1", week: 10, date: "2026-11-07T19:00Z", home: "H", away: "V", done: true, winner: "V", homeScore: 10, awayScore: 20 };
  const team = (id, rank) => ({ id, abbr: id, name: id, short: id, conf: "4", record: [8, 2, 5, 2], rank, pickable: true });
  const ix = S.index({ season: 2026, week: 12, confs: { 4: { name: "Big 12" } }, teams: [team("H", 20), team("V", 3)], games: [g], confOdds: {},
    history: { AP: [{ week: 10, date: "2026-11-01T00:00Z", ranks: { H: 7 } }] } });
  const m = C.gameOf(ix, g);
  assert.strictEqual(m.home.rank, 7);
  assert.strictEqual(m.away.rank, undefined, "unranked then, whatever it is now");
  assert.strictEqual(m.home.record, "0-1");
  assert.strictEqual(m.away.record, "1-0");
});
