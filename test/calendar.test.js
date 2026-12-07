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
  assert.match(e.SUMMARY, /\(final\)$/);
  assert.ok(e.SUMMARY.includes(String(Math.max(fin.homeScore, fin.awayScore))));
  assert.strictEqual(e.URL, "https://gamedaystakes.com/#UTAH");
});

test("a kickoff time not set yet is an all-day event on its Eastern date", () => {
  const g = DATA.games.find((x) => x.timeValid === false && !x.canceled);
  const t = DATA.teams.find((x) => x.id === g.home && x.abbr && DATA.confs[x.conf]) || DATA.teams.find((x) => x.id === g.away && x.abbr && DATA.confs[x.conf]);
  const e = events(F.get(`team/${t.abbr}.ics`).text).map(props).find((x) => x.UID.startsWith(g.id + "-"));
  assert.ok(e["DTSTART;VALUE=DATE"], "all-day");
  assert.match(e.SUMMARY, /time TBA/);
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
    assert.match(e.SUMMARY, /^★{3,5}½? /);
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
  assert.match(evs[0].SUMMARY, /^CFP first round: .+ at \(8\) BYU$/);
  assert.strictEqual(evs[0].LOCATION, "LaVell Edwards Stadium\\, Provo\\, UT");
  assert.strictEqual(evs[1].SUMMARY, "Fiesta Bowl\\, CFP quarterfinal: TBD vs (2) Utah");
  assert.match(evs[2].SUMMARY, /^CFP National Championship: TBD vs TBD \(time TBA\)$/);
  assert.strictEqual(events(PF.get("bowls.ics").text).length, 4);
  assert.match(PF.get("bowls.ics").text, /SUMMARY:Las Vegas Bowl: .+ 31\\, .+ 17 \(final\)/);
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
  assert.strictEqual(e.SUMMARY, "Big 12 Championship: TBD vs TBD");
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
