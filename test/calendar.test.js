// tools/calendar.js: the .ics feeds built at deploy time, from the committed data file and a
// small postseason of its own.
const test = require("node:test");
const assert = require("node:assert");
const Cal = require("../tools/calendar.js");
const DATA = require("../data.json");
const RIVALS = require("../rivals.json");

const NOW = new Date("2026-11-18T12:00:00Z");
const byPath = (list) => new Map(list.map((f) => [f.path, f]));
const events = (text) => text.split("BEGIN:VEVENT").slice(1).map((e) => e.split("END:VEVENT")[0]);
/** Unfolds an event's lines (RFC 5545 3.1) into { NAME: value }, parameters kept in the name. */
const props = (e) => Object.fromEntries(e.replace(/\r\n /g, "").split("\r\n").filter(Boolean).map((l) => {
  const i = l.indexOf(":");
  return [l.slice(0, i), l.slice(i + 1)];
}));

// The committed data has no postseason; this one is shaped like fetch.py's.
const side = (id, score = null, winner = false) => ({ id, score, winner });
const utah = DATA.teams.find((t) => t.abbr === "UTAH"), byu = DATA.teams.find((t) => t.abbr === "BYU");
const POST = {
  ...DATA,
  titles: [{ id: "900020", conf: "4", name: "Big 12 Championship", date: "2026-12-05T17:00Z", home: null, away: null, tbd: true, timeValid: true, tv: "ABC", venue: "AT&T Stadium", city: "Arlington, TX" }],
  playoff: {
    seeds: [{ seed: 2, id: utah.id }, { seed: 8, id: byu.id }],
    games: [
      { id: "900001", round: 1, bowl: "", date: "2026-12-19T01:00Z", timeValid: true, home: side(byu.id), away: side("84"), done: false, tv: "ESPN", spread: "", venue: "LaVell Edwards Stadium", city: "Provo, UT" },
      { id: "900002", round: 2, bowl: "Fiesta Bowl", date: "2026-12-31T23:30Z", timeValid: true, home: side(utah.id), away: side(null), done: false, tv: "ESPN", spread: "", venue: "State Farm Stadium", city: "Glendale, AZ" },
      { id: "900003", round: 4, bowl: "National Championship", date: "2027-01-19T00:30Z", timeValid: false, home: side(null), away: side(null), done: false, tv: "", spread: "" },
    ],
    bowls: [{ id: "900010", name: "Las Vegas Bowl", date: "2026-12-20T03:30Z", timeValid: true, home: side("2483", 31, true), away: side("26", 17), done: true, tv: "ABC", spread: "", venue: "Allegiant Stadium", city: "Las Vegas, NV" }],
  },
};

const LIST = Cal.feeds(DATA, RIVALS, { now: NOW });
const F = byPath(LIST);
const PF = byPath(Cal.feeds(POST, RIVALS, { now: NOW }));

test("every feed is a well-formed calendar: CRLF lines no longer than 75 octets, events closed", () => {
  for (const f of LIST) {
    assert.ok(f.text.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"), f.path);
    assert.ok(f.text.endsWith("END:VCALENDAR\r\n"), f.path);
    assert.ok(!/[^\r]\n/.test(f.text), `${f.path}: bare LF`);
    for (const l of f.text.split("\r\n")) assert.ok(Buffer.byteLength(l) <= 75, `${f.path}: ${l}`);
    assert.strictEqual(f.text.split("BEGIN:VEVENT").length, f.text.split("END:VEVENT").length, f.path);
    const uids = events(f.text).map((e) => props(e).UID);
    assert.strictEqual(new Set(uids).size, uids.length, `${f.path}: duplicate UID`);
  }
});

test("folding never splits a character, and unfolds to the original", () => {
  const line = "DESCRIPTION:" + "Root for Texas Tech ★★★★½ ".repeat(8);
  const folded = Cal.fold(line);
  for (const l of folded.split("\r\n")) assert.ok(Buffer.byteLength(l) <= 75);
  assert.strictEqual(folded.replace(/\r\n /g, ""), line);
  assert.ok(!folded.includes("�"));
});

test("text values escape commas, semicolons, backslashes and newlines", () => {
  assert.strictEqual(Cal.esc("a, b; c\\d\ne"), "a\\, b\\; c\\\\d\\ne");
});

test("the catalog: a feed per FBS team and league, the watch feed for every team a fan can pick", () => {
  const fbs = DATA.teams.filter((t) => t.abbr && t.conf && DATA.confs[t.conf]);
  for (const t of fbs) assert.ok(F.has(`team/${t.abbr}.ics`), t.abbr);
  for (const t of DATA.teams.filter((x) => x.pickable)) assert.ok(F.has(`team/${t.abbr}-watch.ics`), t.abbr);
  for (const p of ["conf/big-12.ics", "conf/big-12-bowls.ics", "conf/sec.ics", "conf/independents.ics", "top25.ics", "top25-bowls.ics", "playoff.ics", "bowls.ics", "must-watch.ics"]) assert.ok(F.has(p), p);
  assert.ok(!LIST.some((f) => /team\/null/.test(f.path)));
});

test("a team's feed has each of its games, finals with the score", () => {
  const mine = DATA.games.filter((g) => !g.canceled && (g.home === utah.id || g.away === utah.id));
  const evs = events(F.get("team/UTAH.ics").text).map(props);
  assert.strictEqual(evs.length, mine.length);
  const fin = mine.find((g) => g.done && g.winner && g.homeScore != null);
  const e = evs.find((x) => x.UID.startsWith(fin.id + "-"));
  assert.match(e.SUMMARY, /^[^:]+ \d+\\, .+ \d+$/); // "Utah 66, Idaho 14": the score says it's final
  assert.ok(e.SUMMARY.includes(String(Math.max(fin.homeScore, fin.awayScore))));
  assert.strictEqual(e.URL, "https://gamedaystakes.com/#UTAH");
});

test("a kickoff time not set yet is an all-day event on its Eastern date", () => {
  const g = DATA.games.find((x) => x.timeValid === false && !x.canceled);
  const t = DATA.teams.find((x) => x.id === g.home && x.abbr && DATA.confs[x.conf]) || DATA.teams.find((x) => x.id === g.away && x.abbr && DATA.confs[x.conf]);
  const e = events(F.get(`team/${t.abbr}.ics`).text).map(props).find((x) => x.UID.startsWith(g.id + "-"));
  assert.ok(e["DTSTART;VALUE=DATE"], "all-day");
  assert.match(e.SUMMARY, / \(TBA\)$/);
  // 05:00Z on the 28th is midnight Eastern: the 28th, not the 27th.
  if (g.date === "2026-11-28T05:00Z") assert.strictEqual(e["DTSTART;VALUE=DATE"], "20261128");
});

test("timed games run three and a half hours in UTC", () => {
  const e = events(F.get("conf/big-12.ics").text).map(props).find((x) => x.DTSTART);
  const at = (s) => Date.parse(s.replace(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/, "$1-$2-$3T$4:$5:$6Z"));
  assert.match(e.DTSTART, /Z$/);
  assert.strictEqual(at(e.DTEND) - at(e.DTSTART), 3.5 * 3600e3);
});

test("games that matter: the team's own game and three-star games, each saying who to root for", () => {
  const evs = events(F.get("team/UTAH-watch.ics").text).map(props);
  assert.ok(evs.length > 1);
  const own = evs.filter((e) => e.DESCRIPTION.startsWith("Utah's game"));
  assert.strictEqual(own.length, DATA.games.filter((g) => !g.done && !g.canceled && g.week >= DATA.week && (g.home === utah.id || g.away === utah.id)).length);
  for (const e of evs.filter((x) => !own.includes(x))) {
    assert.match(e.SUMMARY, / ★{3,5}½?$/); // the teams first, the stars after
    assert.match(e.DESCRIPTION, /^Root for /);
  }
});

test("league feeds hold the games with one of its teams; Top 25 the games with a ranked team, from this week on", () => {
  const big12 = new Set(DATA.teams.filter((t) => t.conf === "4").map((t) => t.id));
  const want = DATA.games.filter((g) => !g.canceled && (big12.has(g.home) || big12.has(g.away)));
  assert.strictEqual(events(F.get("conf/big-12.ics").text).length, want.length);
  const ranked = new Set(DATA.teams.filter((t) => t.rank).map((t) => t.id));
  const top = DATA.games.filter((g) => !g.canceled && g.week >= DATA.week && (ranked.has(g.home) || ranked.has(g.away)));
  assert.strictEqual(events(F.get("top25.ics").text).length, top.length);
});

test("the playoff: seeds, a campus first round, TBD sides, the venue; the bowls feed adds the other bowls", () => {
  const evs = events(PF.get("playoff.ics").text).map(props);
  assert.strictEqual(evs.length, 3);
  // Short titles, the teams first: a calendar's month view shows about 20 characters.
  assert.match(evs[0].SUMMARY, /^CFP: .+ at BYU$/);
  assert.match(evs[0].DESCRIPTION, /^.+ at \(8\) BYU\\n/); // the seeds in the description
  assert.strictEqual(evs[0].LOCATION, "LaVell Edwards Stadium\\, Provo\\, UT");
  assert.strictEqual(evs[1].SUMMARY, "CFP QF: TBD vs Utah · Fiesta Bowl");
  assert.match(evs[1].DESCRIPTION, /^TBD vs \(2\) Utah\\nFiesta Bowl\\, CFP quarterfinal\\n/);
  assert.strictEqual(evs[2].SUMMARY, "CFP final: TBD vs TBD (TBA)");
  assert.strictEqual(events(PF.get("bowls.ics").text).length, 4);
  assert.match(PF.get("bowls.ics").text, /SUMMARY:.+ 31\\, .+ 17 · Las Vegas Bowl/);
  // A team's own feed carries its playoff game; its league's bowl feed too.
  assert.ok(PF.get("team/UTAH.ics").text.includes("UID:900002-UTAH@"));
  assert.ok(PF.get("conf/big-12-bowls.ics").text.includes("UID:900002-big-12-bowls@"));
});

test("the index lists every feed without its text", () => {
  const fs = require("fs"), os = require("os"), path = require("path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cal-"));
  const list = Cal.write(DATA, RIVALS, dir, { now: NOW, site: "https://example.test/" });
  const idx = JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8"));
  assert.strictEqual(idx.length, list.length);
  assert.ok(idx.every((f) => f.path && f.name && f.kind && !("text" in f)));
  assert.ok(fs.readFileSync(path.join(dir, "team/UTAH.ics"), "utf8").includes("URL:https://example.test/#UTAH"));
  fs.rmSync(dir, { recursive: true });
});

test("a title game not set yet is in its league's feed, named, with TBD sides and its venue", () => {
  const e = events(PF.get("conf/big-12.ics").text).map(props).find((x) => x.UID.startsWith("900020-"));
  assert.strictEqual(e.SUMMARY, "Big 12 title: TBD vs TBD");
  assert.match(e.DESCRIPTION, /^Big 12 Championship\\n/);
  assert.strictEqual(e.LOCATION, "AT&T Stadium\\, Arlington\\, TX");
  assert.ok(!PF.get("conf/sec.ics").text.includes("UID:900020-"));
});

test("ESPN's values can't escape a file or a property: odd abbreviations and ids are skipped, breaks escaped", () => {
  const bad = { ...DATA, teams: [...DATA.teams, { ...utah, id: "999999", abbr: "../../x", pickable: true }],
    games: [...DATA.games, { ...DATA.games[0], id: "1\r\nX-EVIL:1", home: utah.id }] };
  const list = Cal.feeds(bad, RIVALS, { now: NOW });
  assert.ok(!list.some((f) => f.path.includes("..")));
  assert.ok(!list.some((f) => f.text.includes("X-EVIL")));
  assert.strictEqual(Cal.esc("a\rb"), "a\\nb");
});

// A whole 12-team bracket before the first round: Utah the 2 seed, BYU (a Utah rival) the 8.
const ID = (a) => DATA.teams.find((t) => t.abbr === a).id;
const SEEDED = ["UGA", "UTAH", "ND", "WAKE", "TEX", "TENN", "MIA", "BYU", "IU", "TTU", "IOWA", "OSU"];
function bracketData({ utahLost = false } = {}) {
  const s = (n) => ID(SEEDED[n - 1]);
  const g = (id, round, bowl, date, home, away, extra = {}) => ({ id, round, bowl, date, timeValid: true, home: side(home), away: side(away), done: false, tv: "", spread: "", ...extra });
  const games = [
    g("910001", 1, "", "2026-12-19T01:00Z", s(8), s(9)), g("910002", 1, "", "2026-12-19T20:00Z", s(5), s(12)),
    g("910003", 1, "", "2026-12-20T01:00Z", s(6), s(11)), g("910004", 1, "", "2026-12-20T17:00Z", s(7), s(10)),
    g("910011", 2, "Peach Bowl", "2027-01-01T01:00Z", s(1), null), g("910014", 2, "Rose Bowl", "2027-01-01T21:00Z", s(4), null),
    g("910013", 2, "Cotton Bowl", "2027-01-01T17:00Z", s(3), null),
    utahLost ? g("910012", 2, "Fiesta Bowl", "2026-12-31T23:30Z", s(2), s(7), { done: true, home: side(s(2), 10, false), away: side(s(7), 20, true) })
      : g("910012", 2, "Fiesta Bowl", "2026-12-31T23:30Z", s(2), null),
    g("910021", 3, "Orange Bowl", "2027-01-09T00:30Z", null, null), g("910022", 3, "Sugar Bowl", "2027-01-10T00:30Z", null, null),
    g("910031", 4, "National Championship", "2027-01-20T00:30Z", null, null),
  ];
  const bowls = [{ id: "910101", name: "Texas Bowl", date: "2026-12-28T02:00Z", timeValid: true, home: side(ID("KU")), away: side(ID("ALA")), done: false, tv: "ESPN", spread: "" }];
  return { ...DATA, playoff: { seeds: SEEDED.map((a, i) => ({ seed: i + 1, id: ID(a) })), games, bowls } };
}
const watchOf = (data, abbr) => {
  const f = Cal.feeds(data, RIVALS, { now: NOW }).find((x) => x.path === `team/${abbr}-watch.ics`);
  // The reasons only: not the seeds, the round's name, TV or the link.
  const why = /^(Utah's game|Its winner|Helps decide|Root for|Two )/;
  return new Map(events(f.text).map(props).filter((e) => /^91/.test(e.UID)).map((e) => [e.UID.split("-")[0], e.DESCRIPTION.split("\\n").filter((l) => why.test(l))]));
};

test("games that matter, postseason: the team's road, the games that decide who it meets, rivals and league", () => {
  const w = watchOf(bracketData(), "UTAH");
  assert.deepStrictEqual(w.get("910012"), ["Utah's game"]);
  assert.deepStrictEqual(w.get("910004"), ["Its winner plays Utah in the Fiesta Bowl quarterfinal", "Root for Texas Tech: Big 12 pride"]); // 7 vs 10
  assert.deepStrictEqual(w.get("910022"), ["Utah's game if it wins the Fiesta Bowl quarterfinal"]);
  assert.deepStrictEqual(w.get("910013"), ["Its winner plays Utah in the Sugar Bowl semifinal if Utah gets there"]); // the 3 seed
  assert.deepStrictEqual(w.get("910003"), ["Helps decide Utah's opponent in the Sugar Bowl semifinal"]); // 6 vs 11
  assert.deepStrictEqual(w.get("910021"), ["Its winner plays Utah in the title game if Utah gets there"]);
  assert.deepStrictEqual(w.get("910031"), ["Utah's game if it wins the Sugar Bowl semifinal"]);
  // BYU's game: the other half of the bracket, and a rival.
  assert.deepStrictEqual(w.get("910001"), ["Helps decide Utah's opponent in the title game", "Root for Indiana: BYU is a rival"]);
  assert.deepStrictEqual(w.get("910101"), ["Root for Kansas: Big 12 pride"]);
});

test("games that matter, postseason: a team out of the playoff keeps its league and rivals, and no bracket", () => {
  const w = watchOf(bracketData({ utahLost: true }), "UTAH");
  assert.ok(!w.has("910012"), "a played game isn't listed");
  assert.ok(!w.has("910022") && !w.has("910013") && !w.has("910031"));
  assert.deepStrictEqual(w.get("910001"), ["Root for Indiana: BYU is a rival"]);
  assert.deepStrictEqual(w.get("910101"), ["Root for Kansas: Big 12 pride"]);
});

test("the index counts each feed's games and the ones still to play", () => {
  const list = Cal.feeds(bracketData({ utahLost: true }), RIVALS, { now: NOW });
  const f = (p) => list.find((x) => x.path === p);
  assert.strictEqual(f("playoff.ics").events, 11);
  assert.strictEqual(f("playoff.ics").upcoming, 10);
  const mine = DATA.games.filter((g) => !g.canceled && (g.home === utah.id || g.away === utah.id));
  assert.strictEqual(f("team/UTAH.ics").events, mine.length + 1);
  assert.strictEqual(f("team/UTAH.ics").upcoming, mine.filter((g) => !(g.done && g.winner)).length);
});
