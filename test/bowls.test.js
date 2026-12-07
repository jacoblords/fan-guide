// The bowls page's pure parts in score.js: each league's postseason record, and the filter.
const test = require("node:test");
const assert = require("node:assert");
const S = require("../score.js");

const IX = S.index({ season: 2026, week: 15, games: [], confs: { 8: { name: "SEC" }, 4: { name: "Big 12" }, 5: { name: "Big Ten" } },
  teams: [{ id: "1", conf: "8", rank: 5 }, { id: "2", conf: "4" }, { id: "3", conf: "8" }, { id: "4", conf: "5" }] });
const g = (h, a, done, homeWon) => ({ home: { id: h, winner: !!(done && homeWon) }, away: { id: a, winner: !!(done && !homeWon) }, done });

test("a league's record counts its wins, losses and games left", () => {
  const r = S.bowlRecords(IX, [g("1", "2", true, true), g("3", "4", true, false), g("2", "4", false)]);
  assert.deepStrictEqual(r["8"], { w: 1, l: 1, left: 0 });
  assert.deepStrictEqual(r["4"], { w: 0, l: 1, left: 1 });
  assert.deepStrictEqual(r["5"], { w: 1, l: 0, left: 1 });
});

test("a game inside one league, or with a side not placed, counts for nobody", () => {
  assert.deepStrictEqual(S.bowlRecords(IX, [g("1", "3", true, true), { home: { id: null }, away: { id: "2" }, done: false }]), {});
});

test("the filter reads postseason games' sides", () => {
  assert.ok(S.postInFilter(IX, g("1", "2"), "top25"));
  assert.ok(!S.postInFilter(IX, g("2", "4"), "top25"));
  assert.ok(S.postInFilter(IX, g("2", "4"), "5"));
  assert.ok(S.postInFilter(IX, g("2", "4"), "all"));
});
