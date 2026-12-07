#!/usr/bin/env node
/* Calendar feeds (.ics) a fan can subscribe to, built from the deployed data.json at deploy time.
 * The site is static, so every feed is a file of its own:
 *
 *   cal/team/<ABBR>.ics          a team's games: regular season, title game, bowl or playoff
 *   cal/team/<ABBR>-watch.ics    the games that matter to it, from this week on: its own game and
 *                                every game this site rates three stars or more for it, each with
 *                                who to root for (default weights and rivals, as a first visit sees);
 *                                then the postseason: its own games, the playoff games that decide
 *                                who it would meet, its rivals' and its league's (postWatch)
 *   cal/conf/<slug>.ics          every regular-season game with one of a league's teams, title game included
 *   cal/conf/<slug>-bowls.ics    its teams' postseason: bowls and the playoff
 *   cal/top25.ics                games with a ranked team, from this week on (ranks as they stand now)
 *   cal/top25-bowls.ics          postseason games with a ranked team
 *   cal/playoff.ics              the 12-team playoff, sides not set yet as TBD
 *   cal/bowls.ics                the whole postseason, playoff included
 *   cal/must-watch.ics           the nationally top-rated games (four stars or more), this week and next
 *   cal/index.json               every feed: { path, name, kind, team?, conf?, events, upcoming }
 *
 * Usage: node tools/calendar.js data.json rivals.json <out dir> [site URL]
 */
"use strict";
const fs = require("fs");
const path = require("path");
const S = require("../score.js");

const SITE = "https://gamedaystakes.com";
const GAME_HOURS = 3.5; // how long an event blocks out
const WATCH_STARS = 3; // a team's "games that matter": this many stars or more
const MUST_WATCH_STARS = 4;
const ROUNDS = { 1: "CFP first round", 2: "CFP quarterfinal", 3: "CFP semifinal", 4: "CFP National Championship" };

// ---- iCalendar text -----------------------------------------------------------------------

const esc = (s) => String(s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n|\r/g, "\\n");
/** A value written raw (UID, URL): no line breaks or control characters can end the property. */
const raw = (s) => String(s).replace(/[\x00-\x1f\x7f]/g, "");
// ESPN's data goes into file names, UIDs and URLs: only well-formed ids and abbreviations do.
const OK_ABBR = /^[A-Z0-9][A-Z0-9&-]{0,9}$/, OK_ID = /^\d{1,12}$/;

/** Folds a content line at 75 octets (RFC 5545 3.1), never inside a UTF-8 character. */
function fold(line) {
  const out = [];
  let cur = "", bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = "";
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join("\r\n ");
}

const stamp = (d) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
/** The calendar date a game is listed under, in Eastern time (where ESPN's TBA placeholders sit). */
const eastDate = (iso) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(iso)).replace(/-/g, "");
const nextDay = (ymd) => {
  const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8) + 1));
  return d.toISOString().slice(0, 10).replace(/-/g, "");
};

/** One VEVENT: e = { uid, date, timeValid, summary, description, location, url }. A kickoff
 * not set yet is an all-day event on its date. */
function vevent(e, now) {
  const L = ["BEGIN:VEVENT", `UID:${raw(e.uid)}`, `DTSTAMP:${stamp(now)}`];
  if (e.timeValid === false) {
    const d = eastDate(e.date);
    L.push(`DTSTART;VALUE=DATE:${d}`, `DTEND;VALUE=DATE:${nextDay(d)}`, "TRANSP:TRANSPARENT");
  } else {
    const start = new Date(e.date);
    L.push(`DTSTART:${stamp(start)}`, `DTEND:${stamp(new Date(start.getTime() + GAME_HOURS * 3600e3))}`);
  }
  L.push(`SUMMARY:${esc(e.summary)}`);
  if (e.description) L.push(`DESCRIPTION:${esc(e.description)}`);
  if (e.location) L.push(`LOCATION:${esc(e.location)}`);
  if (e.url) L.push(`URL:${raw(e.url)}`);
  L.push("END:VEVENT");
  return L;
}

/** A whole feed. Events sort by kickoff so the file diffs quietly from one deploy to the next. */
function ics(name, desc, events, now) {
  const L = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Gameday Stakes//Calendar feeds//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    `X-WR-CALNAME:${esc(name)}`, `X-WR-CALDESC:${esc(desc)}`, "X-WR-TIMEZONE:UTC",
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H",
  ];
  for (const e of [...events].sort((a, b) => a.date.localeCompare(b.date) || a.uid.localeCompare(b.uid))) L.push(...vevent(e, now));
  L.push("END:VCALENDAR");
  return L.map(fold).join("\r\n") + "\r\n";
}

// ---- games as events ----------------------------------------------------------------------

/** Regular-season and postseason games in one shape: { id, date, timeValid, home, away, neutral,
 * done, homeScore, awayScore, tv, spread, venue, city, label, post }, home and away team ids
 * (null: not set yet). */
function allGames(data) {
  // Conference title games: a set one is in games (flagged title), one not set yet only in titles.
  const titles = new Map((data.titles || []).map((t) => [t.id, t]));
  const reg = data.games.filter((g) => !g.canceled).map((g) => ({
    id: g.id, date: g.date, timeValid: g.timeValid, home: g.home, away: g.away, neutral: !!g.neutral,
    done: !!(g.done && g.winner), homeScore: g.homeScore, awayScore: g.awayScore, tv: g.tv, spread: g.spread,
    venue: (titles.get(g.id) || {}).venue || null, city: (titles.get(g.id) || {}).city || null,
    label: g.note || null, headline: !!g.title, title: g.title || null, week: g.week,
  }));
  const have = new Set(reg.map((g) => g.id));
  for (const t of titles.values()) {
    if (have.has(t.id) || !t.date) continue;
    reg.push({ id: t.id, date: t.date, timeValid: t.timeValid, home: t.home || null, away: t.away || null, neutral: true,
      done: false, tv: t.tv, spread: null, venue: t.venue || null, city: t.city || null, label: t.name, headline: true,
      title: t.conf, week: ((data.calendar || []).find((c) => t.date >= c.start && t.date <= c.end) || {}).week || data.lastWeek + 1 });
  }
  const po = (data.playoff || {});
  // First-round playoff games are on the higher seed's campus; every other postseason game is neutral.
  const post = (x, label, cfp) => ({
    id: x.id, date: x.date, timeValid: x.timeValid, home: x.home.id || null, away: x.away.id || null, neutral: !(cfp && x.round === 1),
    done: !!x.done, homeScore: x.home.score, awayScore: x.away.score, tv: x.tv, spread: x.spread,
    venue: x.venue, city: x.city, label, headline: true, post: true, cfp, round: x.round || null, bowl: x.bowl || null,
    winner: x.home.winner ? x.home.id : x.away.winner ? x.away.id : null,
  });
  const playoff = (po.games || []).map((x) => post(x, x.round === 4 ? ROUNDS[4] : x.bowl ? `${x.bowl}, ${ROUNDS[x.round]}` : ROUNDS[x.round] || "College Football Playoff", true));
  const bowls = (po.bowls || []).map((x) => post(x, x.name, false));
  return { reg, playoff, bowls, post: [...playoff, ...bowls] };
}

function makeEventOf(ix, site, now) {
  const team = (id) => (id && ix.teams.get(id)) || null;
  const nm = (id) => (team(id) ? S.name(ix, id) : "TBD");
  // A playoff team goes by its seed, everyone else by the poll.
  const seeds = new Map(((ix.data.playoff || {}).seeds || []).map((x) => [x.id, x.seed]));
  const rk = (id, g) => (g.done || !team(id) ? "" : g.cfp && seeds.has(id) ? `(${seeds.get(id)}) ` : !g.cfp && team(id).rank ? `No. ${team(id).rank} ` : "") + nm(id);
  const vs = (g) => (g.neutral ? "vs" : "at");
  const matchup = (g) => `${nm(g.away)} ${vs(g)} ${nm(g.home)}`;
  const ranked = (g) => !g.done && [g.home, g.away].some((id) => team(id) && (g.cfp ? seeds.has(id) : team(id).rank));
  // A calendar's month view shows a title's first 20-odd characters, so the teams come first, after
  // at most a short tag; the bowl's name and the stars go last, seeds and ranks to the description.
  const CFP_TAG = { 1: "CFP", 2: "CFP QF", 3: "CFP semi", 4: "CFP final" };
  const tagOf = (g) => (g.cfp ? CFP_TAG[g.round] || "CFP" : g.title && ix.data.confs[g.title] ? `${ix.data.confs[g.title].name} title` : null);
  const trailOf = (g) => (g.cfp ? (g.round === 2 || g.round === 3) && g.bowl ? g.bowl : null : g.post ? g.label : null);
  const result = (g) => {
    const [w, l] = g.homeScore >= g.awayScore ? [g.home, g.away] : [g.away, g.home];
    const [ws, ls] = g.homeScore >= g.awayScore ? [g.homeScore, g.awayScore] : [g.awayScore, g.homeScore];
    return `${nm(w)} ${ws}, ${nm(l)} ${ls}`;
  };
  /** extra = { tag (for the uid), stars, lines, url } */
  return (g, extra = {}) => {
    const head = g.done && g.homeScore != null ? result(g) : matchup(g);
    const tag = tagOf(g), trail = trailOf(g);
    const summary = (tag ? `${tag}: ` : "") + head + (extra.stars ? ` ${extra.stars}` : "") + (g.timeValid === false && !g.done ? " (TBA)" : "") + (trail ? ` · ${trail}` : "");
    const lines = [...(extra.lines || [])];
    if (ranked(g)) lines.push(`${rk(g.away, g)} ${vs(g)} ${rk(g.home, g)}`); // after who to root for
    if (g.label && !(g.post && !g.cfp)) lines.push(g.label); // the full name: a playoff round, a title game, a note
    if (!g.done) {
      if (g.tv) lines.push(`TV: ${g.tv}`);
      if (g.spread) lines.push(`Line: ${g.spread}`);
    }
    const url = extra.url || site + "/";
    lines.push(url);
    return {
      uid: `${g.id}-${extra.tag || "game"}@gamedaystakes.com`, date: g.date, timeValid: g.timeValid, done: !!g.done,
      summary, description: lines.join("\n"), location: [g.venue, g.city].filter(Boolean).join(", ") || null, url,
    };
  };
}

// ---- the postseason, for one team -----------------------------------------------------------

const ROUND_NAME = { 1: "first round", 2: "quarterfinal", 3: "semifinal", 4: "title game" };
/** A playoff matchup's name in a sentence: "the Fiesta Bowl quarterfinal", "the title game". */
const roundName = (m) => "the " + (m.game && m.game.bowl && m.round < 4 ? `${m.game.bowl} ${ROUND_NAME[m.round]}` : ROUND_NAME[m.round]);

/**
 * The 12-team bracket as the page draws it (index.html's playoffBracket): seeds 5-8 host 12-9 in
 * the first round, whose winners meet the byes 1-4; the halves (1/8/9 with 4/5/12, 2/7/10 with
 * 3/6/11) meet in the semifinals, whose bowls come from score.js's SEMI_BOWLS. Each matchup is
 * { key, round, seeds (who can reach it), feeds (the matchups its sides come from), game }. Null
 * until the committee's twelve seeds are out.
 */
function bracketOf(data, playoff) {
  const bySeed = new Map(((data.playoff || {}).seeds || []).map((x) => [x.seed, x.id]));
  if (bySeed.size < 12) return null;
  const has = (g, ids) => ids.some((id) => id && (g.home === id || g.away === id));
  const at = (round, seeds) => playoff.find((g) => g.round === round && has(g, seeds.map((x) => bySeed.get(x)))) || null;
  const M = {};
  for (const b of [1, 4, 3, 2]) {
    const h = 9 - b, v = 17 - h;
    M[`fr${b}`] = { key: `fr${b}`, round: 1, seeds: [h, v], feeds: [], game: at(1, [h, v]) };
    M[`qf${b}`] = { key: `qf${b}`, round: 2, seeds: [b, h, v], feeds: [M[`fr${b}`]], game: at(2, [b]) };
  }
  const pinned = S.SEMI_BOWLS[data.season] || {};
  const semis = playoff.filter((g) => g.round === 3);
  for (const [k, a, b] of [["a", 1, 4], ["b", 3, 2]]) {
    const seeds = [...M[`qf${a}`].seeds, ...M[`qf${b}`].seeds];
    const game = at(3, seeds) || (pinned[k] && semis.find((g) => (g.bowl || "").toLowerCase() === pinned[k].toLowerCase())) || null;
    M[`sf${k}`] = { key: `sf${k}`, round: 3, seeds, feeds: [M[`qf${a}`], M[`qf${b}`]], game };
  }
  // A semifinal not pinned yet: the other one's leftover.
  for (const [k, o] of [["a", "b"], ["b", "a"]]) if (!M[`sf${k}`].game && M[`sf${o}`].game) M[`sf${k}`].game = semis.find((g) => g !== M[`sf${o}`].game) || null;
  M.final = { key: "final", round: 4, seeds: [...M.sfa.seeds, ...M.sfb.seeds], feeds: [M.sfa, M.sfb], game: playoff.find((g) => g.round === 4) || null };
  return { M, bySeed, seedOf: new Map([...bySeed].map(([s, id]) => [id, s])) };
}

/**
 * The postseason games that matter to team `tid`, not yet played: { id: { g, lines } }.
 *   its own     its bowl or playoff game, and the playoff games it plays if it keeps winning
 *   feeders     playoff games that decide who it would meet next, or later on
 *   rivals      a rival's bowl or playoff game: root for the other side
 *   its league  its conference's other teams in bowls and the playoff: root for them (two of them
 *               meeting: no side), unless the other side is a rival of yours
 */
function postWatch(ix, data, playoff, post, tid, rivals) {
  const out = new Map();
  const note = (g, line, first) => {
    if (!g || g.done) return;
    const e = out.get(g.id) || out.set(g.id, { g, lines: [] }).get(g.id);
    if (!e.lines.includes(line)) first ? e.lines.unshift(line) : e.lines.push(line);
  };
  const n = S.name(ix, tid), X = ix.teams.get(tid) || {};
  const plays = (g) => g.home === tid || g.away === tid;
  for (const g of post) if (plays(g)) note(g, `${n}'s game`, true);

  // The bracket: while the team is alive, its road to the title and who could meet it on the way.
  const B = bracketOf(data, playoff);
  const seed = B && B.seedOf.get(tid);
  const out_ = playoff.some((g) => g.done && g.winner && plays(g) && g.winner !== tid);
  if (seed && !out_) {
    const path = Object.values(B.M).filter((m) => m.seeds.includes(seed)).sort((a, b) => a.round - b.round);
    path.forEach((m, i) => {
      if (!m.game || m.game.done) return;
      const placed = plays(m.game), prev = path[i - 1];
      if (!placed && prev) note(m.game, `${n}'s game if it wins ${roundName(prev)}`, true);
      // The other side of this matchup comes from the feeds that don't hold the team's seed.
      const walk = (f, direct) => {
        if (f.seeds.includes(seed)) return;
        if (f.game && !f.game.done) note(f.game, direct ? `Its winner plays ${n} in ${roundName(m)}${placed ? "" : ` if ${n} gets there`}` : `Helps decide ${poss(n)} opponent in ${roundName(m)}`);
        for (const x of f.feeds) walk(x, false);
      };
      for (const f of m.feeds) walk(f, true);
    });
  }

  // Rivals and the league, in everyone's bowls and the playoff.
  const rv = new Set(rivals);
  const lg = (data.confs[X.conf] || {}).name;
  for (const g of post) {
    if (g.done || plays(g) || !g.home || !g.away) continue;
    const r = [g.home, g.away].find((id) => rv.has(id));
    if (r) { note(g, `Root for ${S.name(ix, r === g.home ? g.away : g.home)}: ${S.name(ix, r)} is a rival`); continue; }
    if (!lg || X.conf === "18") continue;
    const ours = [g.home, g.away].filter((id) => (ix.teams.get(id) || {}).conf === X.conf);
    if (ours.length === 1) note(g, `Root for ${S.name(ix, ours[0])}: ${lg} pride`);
    else if (ours.length === 2) note(g, `Two ${lg} teams`);
  }
  return out;
}
const poss = (n) => (n.endsWith("s") ? n + "'" : n + "'s");

// ---- the catalog --------------------------------------------------------------------------

const slugOf = (s) => String(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9&]+/g, " ").trim().replace(/ /g, "-");
/** A league's slug, as the page writes it in #around/<slug>. */
const confSlug = (data, c) => (c === "18" ? "independents" : slugOf(data.confs[c].name));

/** Every feed: [{ path, name, kind, team?, conf?, text }]. opts = { site, now }. */
function feeds(data, rivalsJson, opts = {}) {
  const site = (opts.site || SITE).replace(/\/$/, "");
  const now = opts.now || new Date();
  const ix = S.index(data);
  const all = allGames(data), okId = (g) => OK_ID.test(String(g.id));
  const reg = all.reg.filter(okId), playoff = all.playoff.filter(okId), post = all.post.filter(okId);
  const ev = makeEventOf(ix, site, now);
  const T = (id) => (id && ix.teams.get(id)) || {};
  const has = (g, f) => f(T(g.home)) || f(T(g.away));
  const upcoming = (g) => g.week >= data.week; // from this week on
  const out = [];
  // upcoming: the feed's games not played yet (the page offers no feed without one).
  const add = (p, name, desc, kind, events, more = {}) => out.push({ path: p, name, kind, ...more, events: events.length, upcoming: events.filter((e) => !e.done).length, text: ics(name, desc, events, now) });

  // Teams: every FBS team the data names.
  const fbs = data.teams.filter((t) => OK_ABBR.test(t.abbr || "") && t.conf && data.confs[t.conf]);
  for (const t of fbs) {
    const n = S.name(ix, t.id), url = `${site}/#${t.abbr}`;
    const mine = (g) => g.home === t.id || g.away === t.id;
    add(`team/${t.abbr}.ics`, `${n} football`, `Every ${n} game, postseason included, from Gameday Stakes.`, "team",
      [...reg, ...post].filter(mine).map((g) => ev(g, { tag: t.abbr, url })), { team: t.abbr });
  }

  // Games that matter to a team: the teams a fan can pick, scored as a first visit would.
  const weeks = [...new Set(data.games.map((g) => g.week))].filter((w) => w >= data.week).sort((a, b) => a - b);
  for (const t of data.teams.filter((x) => x.pickable && OK_ABBR.test(x.abbr || ""))) {
    const n = S.name(ix, t.id), url = `${site}/#${t.abbr}`;
    const fan = { team: t.id, rivals: S.defaultRivals(ix, rivalsJson, t.id) };
    const events = [];
    for (const w of weeks) {
      for (const r of S.scoreWeek(ix, fan, w).rows) {
        const g = reg.find((x) => x.id === r.game.id);
        if (!g || g.done) continue;
        if (r.mine) events.push(ev(g, { tag: `${t.abbr}-watch`, url, lines: [`${n}'s game`] }));
        else if (r.pick && r.stars >= WATCH_STARS) {
          const stars = "★".repeat(Math.floor(r.stars)) + (r.stars % 1 ? "½" : "");
          const lines = [`Root for ${S.name(ix, r.pick)} ${stars}`];
          if (r.reason) lines.push(r.reason);
          if (r.split) lines.push(r.split);
          events.push(ev(g, { tag: `${t.abbr}-watch`, url, stars, lines }));
        }
      }
    }
    for (const { g, lines } of postWatch(ix, data, playoff, post, t.id, fan.rivals).values()) events.push(ev(g, { tag: `${t.abbr}-watch`, url, lines }));
    add(`team/${t.abbr}-watch.ics`, `${n}: games that matter`, `${n}'s games and the ones to root in, from this week through the title game, from Gameday Stakes. Weights and rivals are the site's defaults.`, "watch", events, { team: t.abbr });
  }

  // Leagues.
  for (const c of Object.keys(data.confs)) {
    const n = c === "18" ? "FBS Independents" : data.confs[c].name, s = confSlug(data, c);
    const inC = (x) => x.conf === c;
    add(`conf/${s}.ics`, `${n} football`, `Every regular-season game with a ${n} team, from Gameday Stakes.`, "conf",
      reg.filter((g) => has(g, inC) || g.title === c).map((g) => ev(g, { tag: s, url: `${site}/#around/${s}` })), { conf: s });
    add(`conf/${s}-bowls.ics`, `${n} bowls`, `${n} teams' bowl and playoff games, from Gameday Stakes.`, "conf-bowls",
      post.filter((g) => has(g, inC)).map((g) => ev(g, { tag: `${s}-bowls`, url: `${site}/#bowls/${s}` })), { conf: s });
  }

  // Top 25, the playoff and the bowls.
  const ranked = (x) => !!x.rank;
  add("top25.ics", "Top 25 football", "Games with a ranked team, from this week on, from Gameday Stakes.", "top25",
    reg.filter((g) => upcoming(g) && has(g, ranked)).map((g) => ev(g, { tag: "top25", url: `${site}/#around/top25` })));
  add("top25-bowls.ics", "Top 25 bowls", "Bowl and playoff games with a ranked team, from Gameday Stakes.", "top25-bowls",
    post.filter((g) => has(g, ranked)).map((g) => ev(g, { tag: "top25-bowls", url: `${site}/#bowls/top25` })));
  add("playoff.ics", "College Football Playoff", "Every playoff game, teams filled in as they're set, from Gameday Stakes.", "playoff",
    playoff.map((g) => ev(g, { tag: "playoff", url: `${site}/#playoffs` })));
  add("bowls.ics", "Bowl season", "Every bowl game, the playoff included, from Gameday Stakes.", "bowls",
    post.map((g) => ev(g, { tag: "bowls", url: `${site}/#bowls` })));

  // Must-watch: the national ratings, this week and next.
  const must = [];
  for (const w of weeks.slice(0, 2)) {
    for (const r of S.scoreNationalWeek(ix, w)) {
      const g = reg.find((x) => x.id === r.game.id);
      if (!g || g.done || !(r.stars >= MUST_WATCH_STARS)) continue;
      const stars = "★".repeat(Math.floor(r.stars)) + (r.stars % 1 ? "½" : "");
      must.push(ev(g, { tag: "must-watch", url: `${site}/#around`, stars, lines: r.reason ? [r.reason] : [] }));
    }
  }
  add("must-watch.ics", "Must-watch college football", "The games that matter most nationally, this week and next, from Gameday Stakes.", "must-watch", must);

  return out;
}

/** Writes every feed under <dir>/, and <dir>/index.json listing them. */
function write(data, rivalsJson, dir, opts) {
  const list = feeds(data, rivalsJson, opts);
  const root = path.resolve(dir);
  for (const f of list) {
    if (!path.resolve(root, f.path).startsWith(root + path.sep)) throw new Error(`feed path outside ${dir}: ${f.path}`);
    fs.mkdirSync(path.join(dir, path.dirname(f.path)), { recursive: true });
    fs.writeFileSync(path.join(dir, f.path), f.text);
  }
  fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify(list.map(({ text, ...f }) => f)));
  return list;
}

module.exports = { feeds, write, ics, fold, esc, allGames, confSlug };

if (require.main === module) {
  const [dataPath, rivalsPath, dir, site] = process.argv.slice(2);
  if (!dataPath || !rivalsPath || !dir) {
    console.error("usage: node tools/calendar.js data.json rivals.json <out dir> [site URL]");
    process.exit(2);
  }
  const t0 = Date.now();
  const list = write(JSON.parse(fs.readFileSync(dataPath, "utf8")), JSON.parse(fs.readFileSync(rivalsPath, "utf8")), dir, { site });
  const events = list.reduce((n, f) => n + (f.text.match(/BEGIN:VEVENT/g) || []).length, 0);
  console.log(`${list.length} calendar feeds, ${events} events -> ${dir} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
}
