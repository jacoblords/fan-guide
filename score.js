/* Fan guide scoring: for one fan (a team and its rivals), how much each game matters and who
 * to root for, broken into signals that can disagree.
 *
 * Every signal returns a signed, continuous star value on a 0-5 scale: positive means root for
 * the home team. Each also carries a plain one-line reason (`short`, for the collapsed card) and
 * the numbers behind it (`text`, for the expanded card).
 *
 * Signals:
 *   conf    exact: how the result moves your conference title-game odds (Title Paths)
 *   rank    estimate: teams near you in the rankings losing, or passing you by winning
 *   resume  estimate: teams you played winning makes your record look better
 *   rep     soft: your conference's non-conference results
 *   rivals  heart: your rivals losing, or games that hurt their title odds
 * plus `spectacle` (not a rooting signal): ranked teams, a close line, prime time.
 */
(function (root) {
  "use strict";

  const SIGNALS = [
    { key: "conf", label: "Title race", group: "Conference title race", kind: "head" },
    { key: "rank", label: "Rankings", group: "Playoff ladder", kind: "head" },
    { key: "resume", label: "Teams you played", group: "Teams you've played", kind: "head" },
    { key: "rep", label: "League pride", group: "League pride", kind: "head", soft: true },
    { key: "rivals", label: "Rivals", group: "Rival watch", kind: "heart" },
  ];
  const DEFAULT_WEIGHTS = { conf: 1, rank: 0.8, resume: 0.6, rep: 0.3, rivals: 0.8 };

  // Raw value at which a signal earns 1..5 stars; interpolated in between, capped at 5.
  const STAR_STEPS = {
    conf: [0.01, 0.03, 0.07, 0.15, 0.3], // change in title-game odds
    rank: [0.2, 0.5, 1, 1.6, 2.4], // expected ranking spots gained
    resume: [0.5, 1, 1.8, 2.6, 3.5], // leverage units
    rep: [0.6, 1.2, 1.8, 2.4, 3], // soft: tops out around 2 stars in practice
    rivals: [0.8, 1.6, 2.5, 3.5, 4.5], // pain units
  };

  // Overall "how much to care" stars from a game's priority, and how many games a week may
  // have five (the rest are capped at four and a half).
  const OVERALL_STEPS = [1, 2, 3, 4.5, 6.5];
  const MAX_FIVES = 3;

  // Ranking lines that matter: the 12-team bracket's byes (top 4) and bubble (about 12); from
  // 2027 the 24-team bracket's byes (8), home games (16) and the field (24).
  const lines = (season) => (season >= 2027 ? [8, 16, 24] : [4, 12]);

  const sigmoid = (x) => 1 / (1 + Math.exp(-x));
  const pct = (p) => (p >= 0.995 && p < 1 ? ">99%" : p > 0 && p < 0.005 ? "<1%" : Math.round(p * 100) + "%");

  function toStars(raw, steps) {
    const x = Math.abs(raw);
    if (!x) return 0;
    let s;
    if (x < steps[0]) s = x / steps[0];
    else if (x >= steps[4]) s = 5;
    else {
      const i = steps.findIndex((t, j) => x >= t && x < steps[j + 1]);
      s = i + 1 + (x - steps[i]) / (steps[i + 1] - steps[i]);
    }
    return Math.sign(raw) * s;
  }

  /** Indexes built once per data file. */
  function index(data) {
    const teams = new Map(data.teams.map((t) => [t.id, t]));
    const fpiRank = new Map(
      data.teams.filter((t) => t.fpi != null).sort((a, b) => b.fpi - a.fpi).map((t, i) => [t.id, i + 1])
    );
    const played = new Map(); // team id -> completed games
    const remaining = new Map(); // team id -> count of unplayed games
    for (const g of data.games) {
      for (const tid of [g.home, g.away]) {
        if (g.done && !g.canceled && g.winner) {
          if (!played.has(tid)) played.set(tid, []);
          played.get(tid).push(g);
        } else if (!g.done) remaining.set(tid, (remaining.get(tid) || 0) + 1);
      }
    }
    const byAbbr = new Map(data.teams.filter((t) => t.abbr).map((t) => [t.abbr, t.id]));
    return { data, teams, fpiRank, played, remaining, byAbbr };
  }

  function name(ix, tid) {
    const t = ix.teams.get(tid);
    return (t && (t.short || t.school || t.abbr)) || "their opponent";
  }
  function ranked(ix, tid) {
    const t = ix.teams.get(tid);
    const n = name(ix, tid);
    return t && t.rank ? `No. ${t.rank} ${n}` : n;
  }
  const poss = (n) => (n.endsWith("s") ? n + "'" : n + "'s");

  /** FBS: in one of the FBS conferences the data lists (independents included). FCS teams carry
   * their own conference ids in ESPN's data, so "has a conference" isn't enough. */
  const isFBS = (ix, tid) => { const t = ix.teams.get(tid); return !!(t && t.conf && ix.data.confs[t.conf]); };

  /** ESPN's pre-game odds for the home team, or our estimate of them. */
  function pHome(ix, g) {
    return g.pHome != null ? g.pHome : estimate(ix, g);
  }

  // How ESPN gets from FPI to a game's odds. It has published the ingredients: a point per 5.5 extra
  // days of rest, a point per 1,000 extra miles of travel, plus the site and the type of game. These
  // values are fitted to the margins and odds in its 2026 predictions (tools/fit_espn.py).
  const ODDS = {
    gap: 1.054, postGap: 0.825, // points per point of FPI between them; ESPN shrinks it in the postseason
    home: 1.88, // points for playing at home
    rest: 0.1735, restCap: 17, // points per extra day since the last game; days past the cap don't count
    miles: 1.165, // points per 1,000 miles the other team traveled farther
    sd: 13.65, sdGrow: 0.0026, // the margin's spread, a little wider for a lopsided game
    fcs: -30, // a typical FCS team's rating, which the data doesn't carry
  };

  /** Miles (in thousands) between two [latitude, longitude] places. */
  function kmiles(a, b) {
    const r = Math.PI / 180, s = (x) => Math.sin(x * r / 2) ** 2;
    return 7.9176 * Math.asin(Math.sqrt(s(b[0] - a[0]) + Math.cos(a[0] * r) * Math.cos(b[0] * r) * s(b[1] - a[1])));
  }

  /** What the estimate needs of the schedule: each team's kickoffs, and the postseason's games. */
  function schedule(ix) {
    if (ix.schedule) return ix.schedule;
    const po = ix.data.playoff || {}, post = new Map(), kicks = new Map();
    const add = (tid, date) => { if (tid) kicks.set(tid, [...(kicks.get(tid) || []), Date.parse(date)]); };
    for (const g of ix.data.games) if (!g.canceled) { add(g.home, g.date); add(g.away, g.date); }
    for (const g of [...(po.games || []), ...(po.bowls || [])]) { post.set(g.id, g); add(g.home && g.home.id, g.date); add(g.away && g.away.id, g.date); }
    return (ix.schedule = { post, kicks });
  }

  /** The home team's odds as ESPN would likely put them, for a game it hasn't predicted yet: from
   * both teams' FPI, the site, rest and travel. Anything the data doesn't know is left out.
   * g: { id, home, away, neutral, date, loc: [lat, lon] of a neutral site, post: a bowl or playoff
   * game, lastHome / lastAway: when each last played, if the schedule can't say }. */
  function estimate(ix, g) {
    const { post, kicks } = schedule(ix), H = ix.teams.get(g.home) || {}, A = ix.teams.get(g.away) || {};
    const pg = post.get(g.id), f = (t) => (t.fpi != null ? t.fpi : ODDS.fcs);
    const neutral = pg && pg.round === 1 ? false : g.neutral; // the playoff's first round is on campus
    let m = (f(H) - f(A)) * (g.post || pg ? ODDS.postGap : ODDS.gap) + (neutral ? 0 : ODDS.home);
    const at = Date.parse(g.date);
    const rest = (tid, last) => {
      const t = last ? Date.parse(last) : Math.max(...(kicks.get(tid) || []).filter((x) => x < at));
      return Number.isFinite(t) && Number.isFinite(at) ? Math.min(ODDS.restCap, (at - t) / 864e5) : null;
    };
    const rh = rest(g.home, g.lastHome), ra = rest(g.away, g.lastAway);
    if (rh != null && ra != null) m += ODDS.rest * (rh - ra);
    const site = neutral ? g.loc || (pg && pg.loc) : H.loc;
    if (site && H.loc && A.loc) m += ODDS.miles * (kmiles(A.loc, site) - kmiles(H.loc, site));
    return normCdf(m / (ODDS.sd + ODDS.sdGrow * m * m));
  }

  // Normal CDF (Abramowitz-Stegun 7.1.26), accurate to about 1e-7.
  function normCdf(x) {
    const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
    const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
    return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
  }
  const MARGIN_SD = 14; // spread of a college game's final margin around the line, in points

  /** Seconds of regulation left (overtime counts as five minutes). */
  function secondsLeft(g) {
    const period = g.period || 1;
    const m = /^(\d+):(\d+)/.exec(g.clock || "");
    const clock = m ? +m[1] * 60 + +m[2] : 900;
    return period >= 5 ? 300 : (4 - period) * 900 + clock;
  }

  /** The home team's chance to win right now. ESPN's live number when the fetcher has it
   * (`g.liveP`, or the last point of the `g.wp` chart); otherwise the pre-game line, shrunk by the time left, plus the current margin. */
  function liveP(ix, g) {
    if (g.state !== "in") return pHome(ix, g);
    if (g.liveP != null) return g.liveP;
    const pts = g.wp && g.wp.pts;
    if (pts && pts.length) return pts[pts.length - 1][1] / 1000; // ESPN's latest in-game number
    if (g.homeScore == null) return pHome(ix, g);
    const pre = Math.min(0.995, Math.max(0.005, pHome(ix, g)));
    const line = (MARGIN_SD * Math.log(pre / (1 - pre))) / 1.702; // expected home margin before kickoff
    const f = Math.max(secondsLeft(g) / 3600, 0.004);
    const margin = g.homeScore - g.awayScore;
    return normCdf((margin + line * f) / (MARGIN_SD * Math.sqrt(f)));
  }

  // ---- signals -----------------------------------------------------------------------------

  /** Team tid's title-game odds in `race` if the home team wins and if the away team wins:
   * { swing: [ifHome, ifAway], done }, or null. A finished game is gone from Title Paths' odds;
   * its swing is rebuilt from what Title Paths recorded at the final (odds before, and after), so
   * the game keeps its reason and rating: after - before = (1 - p) x (odds if the winner wins -
   * odds if the loser wins), where p is the winner's pre-game chance. `done` is then
   * { before, after }. */
  function raceSwing(ix, race, g, tid) {
    const sw = race && race.games && race.games[g.id] && race.games[g.id][tid];
    if (sw) return sw[0] == null ? null : { swing: sw, done: null };
    const mv = race && race.moved && race.moved[g.id] && race.moved[g.id][tid];
    if (!mv || !g.done || !g.winner) return null;
    const p = pHome(ix, g), pw = g.winner === g.home ? p : 1 - p;
    const d = Math.max(-1, Math.min(1, (mv[1] - mv[0]) / Math.max(1 - pw, 0.02)));
    const ifW = mv[1], ifL = Math.max(0, Math.min(1, mv[1] - d));
    return { swing: g.winner === g.home ? [ifW, ifL] : [ifL, ifW], done: { before: mv[0], after: mv[1] } };
  }

  function confSignal(ix, fan, g) {
    const X = ix.teams.get(fan.team);
    const race = X && ix.data.confOdds[X.conf];
    const mine = race && race.teams[fan.team];
    const rs = raceSwing(ix, race, g, fan.team);
    const swing = rs && rs.swing, done = rs && rs.done;
    if (!swing || (!done && (!mine || mine.clinched || mine.eliminated))) return null;
    const [ifH, ifA] = swing;
    const raw = ifH - ifA;
    if (Math.abs(raw) < 0.005) return null;
    const winner = name(ix, raw > 0 ? g.home : g.away);
    const d = Math.abs(raw);
    const size = d >= 0.15 ? "huge" : d >= 0.07 ? "big" : d >= 0.02 ? "good" : "a little good";
    let short = `${winner} win is ${size} for your ${race.name} title shot`;
    if (g.home === fan.team || g.away === fan.team) {
      const [ifWin, ifLose] = g.home === fan.team ? [ifH, ifA] : [ifA, ifH];
      short = ifWin >= 0.995 && ifLose < 0.995 ? `Win and you're in the ${race.name} title game`
        : ifLose <= 0.005 && ifWin > 0.005 ? `Lose and you're out of the ${race.name} title race`
        : `Title-game odds: ${pct(ifWin)} with a win, ${pct(ifLose)} with a loss`;
    }
    if (done) {
      short = g.home === fan.team || g.away === fan.team
        ? `Title-game odds went ${pct(done.before)} → ${pct(done.after)}`
        : `${winner} win was ${size} for your ${race.name} title shot`;
      return { raw, short, text: `${race.name} title-game odds: ${pct(done.before)} before, ${pct(done.after)} after ${name(ix, g.winner)} won`, link: race.url };
    }
    return {
      raw,
      short,
      text: `${race.name} title-game odds: ${pct(ifH)} if ${name(ix, g.home)} wins, ${pct(ifA)} if ${name(ix, g.away)} wins`,
      link: race.url,
    };
  }

  // ---- rankings ----------------------------------------------------------------------------
  // Teams move relative to each other, so whether a game can change your spot depends on who
  // each side beats and on your own result. A team's movement this week, in ranking spots (up
  // positive): a win over a ranked team lifts it, more if that team was ranked higher; a win over
  // an unranked team about holds; a loss drops it, more as a bigger favorite, less to a better
  // ranked team. Unranked teams sit at 26.
  const UNRANKED = 26;
  const RANK_NOISE = 0.7; // how sharp "passes" is, in spots

  function movement(ix, tid, opp, won, pWin) {
    const r = (ix.teams.get(tid) || {}).rank || UNRANKED;
    const ro = (ix.teams.get(opp) || {}).rank || null;
    if (won) return ro ? Math.min(6, 1.5 + Math.max(0, r - ro) * 0.25) : 0.3;
    if (ro && ro < r) return -1.5; // lost to a better ranked team
    return -(2 + (ro ? 3 : 5) * pWin); // an upset loss costs more
  }

  /** Your own game this week as [chance, your movement] outcomes ([[1, 0]] for a bye). */
  function myOutcomes(ix, fan, week) {
    const g = ix.data.games.find((x) => x.week === week && !x.canceled && (x.home === fan.team || x.away === fan.team));
    if (!g) return { game: null, outcomes: [[1, 0]] };
    const opp = g.home === fan.team ? g.away : g.home;
    const p = g.home === fan.team ? pHome(ix, g) : 1 - pHome(ix, g);
    const up = movement(ix, fan.team, opp, true, p), down = movement(ix, fan.team, opp, false, p);
    if (g.done && g.winner) return { game: g, opp, outcomes: [[1, g.winner === fan.team ? up : down]] };
    return { game: g, opp, outcomes: [[p, up], [1 - p, down]], up, down, p };
  }

  /** Chance T ends the week on the other side of you, given each side's movement. Above you:
   * the chance it falls below (good for you). Below you: the chance it climbs past (bad). */
  function crosses(rT, rX, dT, dX) {
    return rT < rX ? sigmoid((dX - dT - (rX - rT)) / RANK_NOISE) : sigmoid((dT - dX - (rT - rX)) / RANK_NOISE);
  }

  function rankSignal(ix, fan, g, p) {
    const X = ix.teams.get(fan.team);
    if (!X) return null;
    if (!X.rank && !inHunt(ix, fan.team)) return null; // no ranking in play
    const rX = X.rank || UNRANKED;
    const mine = myOutcomes(ix, fan, g.week);
    // Your gain in ranking terms if `winner` beats `loser`, for one outcome of your own game.
    const gainIf = (winner, loser, pW, dX) => {
      let v = 0;
      for (const [tid, won] of [[winner, true], [loser, false]]) {
        const T = ix.teams.get(tid);
        if (tid === fan.team || !T || !isFBS(ix, tid) || !T.rank && !won) continue; // FCS teams don't get ranked
        const rT = T.rank || UNRANKED + 0.5; // an unranked team has to climb into the poll first
        if (rT === rX) continue;
        const dT = movement(ix, tid, won ? loser : winner, won, won ? pW : 1 - pW);
        const c = crosses(rT, rX, dT, dX);
        v += rT < rX ? c - crosses(rT, rX, 0, 0) : -(c - crosses(rT, rX, 0, 0));
      }
      return v;
    };
    const expect = (winner, loser, pW) => mine.outcomes.reduce((s, [q, dX]) => s + q * gainIf(winner, loser, pW, dX), 0);
    const ifH = expect(g.home, g.away, p), ifA = expect(g.away, g.home, 1 - p);
    let raw = ifH - ifA;
    const nearLine = X.rank && lines(ix.data.season).some((L) => Math.abs(rX - L) <= 2);
    raw *= X.rank ? (nearLine ? 1.3 : 1) : 0.5;
    if (Math.abs(raw) < 0.1) return null; // under half a star: not worth a sentence

    // Explain the team that matters most, and whether it depends on your own result.
    const want = raw > 0 ? g.home : g.away, other = want === g.home ? g.away : g.home;
    const rw = (ix.teams.get(want) || {}).rank, ro = (ix.teams.get(other) || {}).rank;
    // The team you're rooting against: above you, its loss helps; below you, its win threatens.
    const subject = { tid: other, kind: ro && ro < rX ? "loss" : "win" };
    const S = subject.tid, sName = name(ix, S), sRank = (ix.teams.get(S) || {}).rank;
    const oppDesc = (tid) => { const t = ix.teams.get(tid) || {}; return t.rank ? `No. ${t.rank} ${name(ix, tid)}` : t.short || t.school ? `unranked ${name(ix, tid)}` : "its opponent"; };
    const you = X.rank ? `No. ${X.rank}` : "unranked";
    // How much it hinges on your game: the effect if you win vs if you lose.
    let hinge = null;
    if (mine.outcomes.length === 2) {
      const eff = (dX) => Math.abs(gainIf(g.home, g.away, p, dX) - gainIf(g.away, g.home, 1 - p, dX));
      const ifWin = eff(mine.up), ifLose = eff(mine.down);
      if (ifLose > 0.25 && ifWin < 0.35 * ifLose) hinge = "lose";
      else if (ifWin > 0.25 && ifLose < 0.35 * ifWin) hinge = "win";
    }
    const myOpp = mine.opp ? name(ix, mine.opp) : null;
    let short, text;
    if (subject.kind === "loss") {
      short = hinge === "win" ? `${sName} loss could move you up, if you beat ${myOpp}` : `${sName} loss could move you up the rankings`;
      text = `${sRank ? "No. " + sRank + " " : ""}${sName} losing to ${oppDesc(want)} could drop it below you (${you})${hinge === "win" ? `, as long as you beat ${myOpp}` : ""}`;
    } else if (hinge === "lose") {
      short = `${sName} win only threatens your spot if you lose`;
      text = `${sRank ? "No. " + sRank + " " : ""}${sName} beating ${oppDesc(want)} won't lift it past you (${you}) unless you lose to ${myOpp}`;
    } else {
      short = ro || rw ? `${sName} win over ${oppDesc(want)} could lift it past you` : `${sName} win could lift it past you`;
      text = `${sRank ? "No. " + sRank + " " : ""}${sName} beating ${oppDesc(want)} could lift it past you (${you})${mine.game && !mine.game.done ? `, more so if you lose to ${myOpp}` : ""}`;
    }
    // A playoff line only gets a mention when this game could move you across it.
    for (const L of X.rank ? lines(ix.data.season) : []) {
      if (subject.kind === "loss" && rX === L + 1) text += `, which would move you into the top ${L}`;
      if (subject.kind === "win" && rX === L && hinge !== "lose") text += `, which would push you out of the top ${L}`;
    }
    return { raw, short, text, ladder: true };
  }

  // A team's standing for résumé purposes: ranked, or in the top 30 of ESPN's Strength of Record
  // (FPI rank when the data has no SOR). Beating, or losing to, anyone below that line barely
  // registers with the committee, so their games don't count.
  const RESUME_LINE = 30;
  function resumeRank(ix, tid) {
    const t = ix.teams.get(tid);
    if (!t) return null;
    if (ix.hasSor === undefined) ix.hasSor = ix.data.teams.some((x) => x.sor != null);
    return ix.hasSor ? t.sor ?? null : ix.fpiRank.get(tid) ?? null;
  }
  const inHunt = (ix, tid) => {
    const t = ix.teams.get(tid);
    const r = resumeRank(ix, tid);
    return !!(t && (t.rank || (r != null && r <= RESUME_LINE)));
  };

  function resumeLeverage(ix, oid) {
    const O = ix.teams.get(oid);
    if (!O || !isFBS(ix, oid) || !inHunt(ix, oid)) return null;
    if (O.rank && O.rank >= 20) return { L: 2, why: "keeps it in the Top 25" };
    if (O.rank) return { L: 1.5, why: "" };
    return { L: 1.7, why: "could get it ranked" };
  }

  function resumeSignal(ix, fan, g) {
    if (!inHunt(ix, fan.team)) return null; // a résumé only matters to a team in the ranking hunt
    const games = ix.played.get(fan.team) || [];
    let raw = 0;
    const notes = [], shorts = [];
    for (const [tid, sign] of [[g.home, 1], [g.away, -1]]) {
      if (tid === fan.team) continue;
      const met = games.find((x) => x.home === tid || x.away === tid);
      if (!met) continue;
      const beat = met.winner === fan.team;
      const lev = resumeLeverage(ix, tid);
      if (!lev) continue;
      const { L, why } = lev;
      raw += sign * L * (beat ? 1 : 0.6);
      const mine = met.home === fan.team ? met.homeScore : met.awayScore;
      const theirs = met.home === fan.team ? met.awayScore : met.homeScore;
      const score = mine != null ? ` ${mine}-${theirs}` : "";
      const n = name(ix, tid);
      shorts.push(beat ? `You beat ${n}; ${poss(n)} wins make that look better` : `You lost to ${n}; the better ${n} looks, the better that loss looks`);
      notes.push(`${beat ? "Beat" : "Lost to"} ${n}${score} in week ${met.week}${why ? `; a win here ${why}` : ""}`);
    }
    if (!notes.length) return null;
    return { raw, short: shorts.join(". "), text: notes.join(". ") };
  }

  function repSignal(ix, fan, g) {
    const X = ix.teams.get(fan.team);
    const H = ix.teams.get(g.home), A = ix.teams.get(g.away);
    if (!X || !X.conf || X.conf === "18" || !H || !A || g.conf || H.conf === A.conf) return null;
    const mineH = H.conf === X.conf && g.home !== fan.team;
    const mineA = A.conf === X.conf && g.away !== fan.team;
    if (mineH === mineA) return null;
    const theirTeam = mineH ? A : H;
    if (!theirTeam.conf || !ix.data.confs[theirTeam.conf] || (theirTeam.conf === "18" && theirTeam.id !== "87")) return null; // FCS or independents
    const ours = mineH ? H : A, theirs = mineH ? A : H;
    const confs = ix.data.confs;
    const theirsP4 = (confs[theirs.conf] || {}).p4 || theirs.id === "87";
    const L = 1 + (theirsP4 ? 0.5 : 0) + (H.rank || A.rank ? 0.5 : 0);
    const cn = (c) => (confs[c] || {}).name || "their league";
    const other = theirs.id === "87" ? "Notre Dame" : `the ${cn(theirs.conf)}`;
    return {
      raw: mineH ? L : -L,
      soft: true,
      short: `One for the ${cn(X.conf)} against ${other}`,
      text: `${ours.short} is a ${cn(X.conf)} team; league records against other leagues shape how the committee sees everyone in it`,
    };
  }

  /** How much a loss hurts rival R, with plain reasons. Driven by real stakes, so a sure
   * winner with little riding on the game doesn't rate as much pain. */
  function rivalPain(ix, fan, R, g, pRwin) {
    const T = ix.teams.get(R);
    let pain = 0.5;
    const why = [];
    const race = T && ix.data.confOdds[T.conf];
    const sw = race && race.games[g.id] && race.games[g.id][R];
    let title = null;
    if (sw && sw[0] != null) {
      const [ifH, ifA] = sw;
      const [ifWin, ifLose] = g.home === R ? [ifH, ifA] : [ifA, ifH];
      const d = ifWin - ifLose;
      if (d > 0.005) {
        pain += Math.min(3, d * 12);
        title = { ifWin, ifLose, d, conf: race.name };
        if (d >= 0.05) why.push(d >= 0.25 ? `it would wreck their ${race.name} title hopes` : `it would hurt their ${race.name} title hopes`);
      }
    }
    if (T && T.rank) {
      pain += T.rank <= 12 ? 0.7 : 0.3;
      if (T.rank <= 12) why.push(`it would cost them their No. ${T.rank} spot`);
    }
    const left = ix.remaining.get(R) || 0;
    if (T && T.record[0] === 5) {
      pain += left <= 1 ? 1.5 : 0.7;
      why.push(left <= 1 ? "it would end their bowl hopes" : "they're stuck on 5 wins");
    }
    const opp = g.home === R ? g.away : g.home;
    const theirRivals = (fan.rivalsOf && fan.rivalsOf(R)) || [];
    if (theirRivals.includes(opp)) {
      pain += 1;
      why.push(`it'd come against their own rival, ${name(ix, opp)}`);
    }
    pain += 0.5 * pRwin; // losing as the favorite stings more
    return { pain, why, title };
  }

  function rivalsSignal(ix, fan, g, p) {
    let raw = 0;
    const notes = [], shorts = [], about = [];
    const inGame = fan.rivals.filter((R) => R !== fan.team && (g.home === R || g.away === R));
    if (inGame.length === 2) {
      return { raw: 0, short: `Both your rivals: one of them loses`, text: `${name(ix, g.away)} and ${name(ix, g.home)} are both on your rivals list`, both: true, rivals: inGame };
    }
    // "it would hurt their..." -> "A loss would hurt their..."
    const lossLine = (w) => !w ? "Your rival loses" : w.startsWith("it would ") ? "A loss " + w.slice(3) : w.startsWith("it'd ") ? "It'd " + w.slice(5) : w.charAt(0).toUpperCase() + w.slice(1);
    for (const R of fan.rivals) {
      if (R === fan.team) continue;
      if (g.home === R || g.away === R) {
        const pRwin = g.home === R ? p : 1 - p;
        const { pain, why } = rivalPain(ix, fan, R, g, pRwin);
        raw += g.home === R ? -pain : pain;
        about.push(R);
        shorts.push(lossLine(why[0]));
        const tt = rivalPain(ix, fan, R, g, pRwin).title;
        notes.push([`${name(ix, R)} loses ${pct(1 - pRwin)} of the time`, tt && `${tt.conf} title-game odds ${pct(tt.ifWin)} with a win, ${pct(tt.ifLose)} with a loss`, ...why.slice(1)].filter(Boolean).join(". "));
        continue;
      }
      // A game R isn't in can still dent R's title odds.
      const T = ix.teams.get(R);
      const race = T && ix.data.confOdds[T.conf];
      const sw = race && race.games[g.id] && race.games[g.id][R];
      const st = race && race.teams[R];
      if (sw && sw[0] != null && st && !st.clinched && !st.eliminated) {
        const d = sw[0] - sw[1];
        if (Math.abs(d) >= 0.01) {
          raw += -d * 10;
          about.push(R);
          const helps = name(ix, d > 0 ? g.away : g.home);
          shorts.push(`${helps} win dents ${poss(name(ix, R))} ${race.name} title hopes`);
          notes.push(`${poss(name(ix, R))} ${race.name} title-game odds: ${pct(sw[0])} if ${name(ix, g.home)} wins, ${pct(sw[1])} if ${name(ix, g.away)} wins`);
        }
      }
    }
    return shorts.length ? { raw, short: shorts.join(". "), text: notes.join(". "), rivals: about, playing: inGame[0] || null } : null;
  }

  function spectacle(ix, g, p) {
    const rk = [g.home, g.away].filter((t) => (ix.teams.get(t) || {}).rank).length;
    const close = 1 - Math.abs(2 * p - 1);
    const h = new Date(g.date).getUTCHours();
    const prime = g.timeValid !== false && (h >= 23 || h < 4) ? 0.5 : 0;
    return rk + 2 * close + prime;
  }

  // ---- per game and per week --------------------------------------------------------------

  /** Scores one game. Stakes (what each result does for the fan) come from the pre-game odds;
   * how much the game deserves attention also depends on how likely those stakes are to come
   * true, and for a game under way that uses the live odds. So a long-shot upset with real
   * stakes climbs the list as it starts to happen. */
  function scoreGame(ix, fan, g) {
    const p = pHome(ix, g);
    const pNow = liveP(ix, g);
    const mine = g.home === fan.team || g.away === fan.team;
    const raw = {
      conf: confSignal(ix, fan, g),
      rank: mine ? null : rankSignal(ix, fan, g, p),
      resume: mine ? null : resumeSignal(ix, fan, g),
      rep: mine ? null : repSignal(ix, fan, g),
      rivals: mine ? null : rivalsSignal(ix, fan, g, p),
    };
    const W = fan.weights || DEFAULT_WEIGHTS;
    const signals = [];
    let total = 0, spread = 0;
    for (const s of SIGNALS) {
      const r = raw[s.key];
      if (!r) continue;
      const stars = toStars(r.raw, STAR_STEPS[s.key]);
      const w = W[s.key] ?? 0;
      if (Math.abs(stars) < 0.25 && !r.both) continue; // too small to mention
      total += w * stars;
      spread += w * Math.abs(stars);
      signals.push({ key: s.key, label: s.label, group: s.group, kind: s.kind, soft: !!(s.soft || r.soft), stars, weighted: w * stars, short: r.short, text: r.text, link: r.link, both: !!r.both, rivals: r.rivals || null, playing: r.playing || null });
    }
    const pick = mine ? fan.team : total > 0.05 ? g.home : total < -0.05 ? g.away : null;
    const sign = pick === g.home ? 1 : pick === g.away ? -1 : 0;
    for (const s of signals) s.rel = sign ? s.stars * sign : Math.abs(s.stars); // toward the pick
    // Strongest reason first; it's the one the collapsed card shows.
    signals.sort((a, b) => Math.abs(b.weighted) - Math.abs(a.weighted));
    const strong = signals.filter((s) => Math.abs(s.weighted) >= 0.75);
    const conflict = !mine && strong.some((s) => s.stars > 0) && strong.some((s) => s.stars < 0);
    let split = null;
    if (conflict) {
      const forPick = strong.find((s) => s.rel > 0), against = strong.find((s) => s.rel < 0);
      if (forPick && against) {
        const other = pick === g.home ? g.away : g.home;
        const phrase = { conf: "your title race", rank: "your ranking", resume: "the teams you've played", rep: "league pride" };
        const say = (sg) => (sg.key === "rivals" && sg.rivals && sg.rivals.length ? `hurting ${name(ix, sg.rivals[0])}` : phrase[sg.key] || sg.label.toLowerCase());
        split = `Split: ${say(forPick)} says ${name(ix, pick)}; ${say(against)} says ${name(ix, other)}. Going with ${say(forPick)}.`;
      }
    }
    const u = (q) => 0.35 + 0.65 * Math.sqrt(4 * q * (1 - q));
    const spec = spectacle(ix, g, p);
    const stakes = Math.abs(total) + 0.5 * (spread - Math.abs(total));
    // Live: still in doubt, or already swung a long way from what was expected (an upset that's
    // actually happening is news even once it's nearly decided).
    const liveFactor = g.state === "in" ? Math.max(u(pNow), Math.min(1, 0.35 + 0.9 * Math.abs(pNow - p))) : u(p);
    const priority = mine ? 100 : stakes * liveFactor + 0.25 * spec;
    const prePriority = mine ? 100 : stakes * u(p) + 0.25 * spec;
    const result = g.done && !g.canceled && g.winner && pick ? (g.winner === pick ? "won" : "lost") : null;
    // The card's reason (and its radar group) is the strongest signal that agrees with the pick,
    // so the line under "Root for X" never argues against X; a disagreeing signal shows as Split.
    const lead = (pick && signals.find((s) => s.rel > 0)) || signals[0];
    const group = mine ? "mine" : lead ? lead.key : null;
    // Chalk folds away; a game that was chalk before kickoff but isn't now came out of the fold.
    const routine = group === "rank" ? routineLadder(ix, fan, g, p, pNow) : group === "resume" ? routineResume(ix, g, p, pNow, pick) : false;
    const before = { ...g, state: "pre", done: false, winner: null }; // the game as it stood at kickoff
    const routinePre = group === "rank" ? routineLadder(ix, fan, before, p, p) : group === "resume" ? routineResume(ix, before, p, p, pick) : false;
    return {
      game: g, p, pNow, pick, mine, total, priority,
      stars: mine ? null : Math.round(toStars(priority, OVERALL_STEPS) * 2) / 2,
      preStars: mine ? null : Math.round(toStars(prePriority, OVERALL_STEPS) * 2) / 2,
      signals, conflict, split, spectacle: spec,
      group,
      rival: rivalOf(signals, pick, mine),
      routine, routinePre,
      unfolded: routinePre && !routine,
      upset: bigUpset(g, p),
      reason: lead ? lead.short : null,
      heart: signals.some((s) => s.kind === "heart"),
      result,
    };
  }

  /** The rival a card is about: a rival who is playing and whom you're rooting against, whatever
   * reason leads; or, when the rival reason leads, the rival a result elsewhere would hurt. */
  function rivalOf(signals, pick, mine) {
    const s = signals.find((x) => x.key === "rivals" && x.rivals && x.rivals.length && !x.both);
    if (mine || !s) return null;
    if (s.playing && s.playing !== pick) return { id: s.playing, playing: true };
    if (!s.playing && signals[0] === s) return { id: s.rivals[0], playing: false };
    return null;
  }

  /** A finished game the winner was given under 25% to win before kickoff: {winner, pre}, else
   * null. Not every underdog win: a 40% team winning is a coin landing on its other side. */
  const BIG_UPSET = 0.25;
  function bigUpset(g, p) {
    if (!g.done || g.canceled || !g.winner) return null;
    const pre = g.winner === g.home ? p : 1 - p;
    return pre < BIG_UPSET ? { winner: g.winner, pre } : null;
  }

  /** A playoff-ladder game that's business as usual: a ranked team expected to beat an unranked
   * one. It only matters when two ranked teams near you meet (a win can lift one past you, a loss
   * drop one below you), or when an upset is under way (the pre-game underdog is at 40% or
   * better live) or has happened. Ranks within 6 spots count as near; an unranked fan sits at 26. */
  const LADDER_NEAR = 6;
  /** An upset under way (the pre-game underdog at 40% or better live) or finished (it won). */
  function upsetShowing(g, dog, pDogNow) {
    if (g.state === "in") return pDogNow >= 0.4;
    return !!(g.done && !g.canceled && g.winner === dog);
  }
  function routineLadder(ix, fan, g, p, pNow) {
    const X = ix.teams.get(fan.team);
    const rX = (X && X.rank) || 26;
    const rH = (ix.teams.get(g.home) || {}).rank, rA = (ix.teams.get(g.away) || {}).rank;
    const clash = rH && rA && [rH, rA].some((r) => Math.abs(r - rX) <= LADDER_NEAR);
    const dogHome = p < 0.5;
    return !clash && !upsetShowing(g, dogHome ? g.home : g.away, dogHome ? pNow : 1 - pNow);
  }

  /** A Teams-you've-played game that's chalk: the team you want to win is a heavy favorite (75%
   * or better) against an unranked opponent, so the expected result does little for your record.
   * Shown anyway when it faces a ranked team or an upset is under way or has happened. */
  const CHALK_FAVORITE = 0.75;
  function routineResume(ix, g, p, pNow, pick) {
    if (!pick) return false;
    const opp = pick === g.home ? g.away : g.home;
    if ((ix.teams.get(opp) || {}).rank) return false;
    const pPick = pick === g.home ? p : 1 - p;
    return pPick >= CHALK_FAVORITE && !upsetShowing(g, opp, pick === g.home ? 1 - pNow : pNow);
  }

  /** Every game of `week`, scored for `fan` = {team, rivals: [ids], weights?, rivalsOf?}. */
  function scoreWeek(ix, fan, week) {
    const games = ix.data.games.filter((g) => g.week === week && !g.canceled);
    const rows = games.map((g) => scoreGame(ix, fan, g));
    rows.sort((a, b) => b.priority - a.priority || a.game.date.localeCompare(b.game.date));
    // Five stars are kept for the few games that matter most.
    let fives = 0;
    for (const r of rows) {
      if (r.stars === 5 && ++fives > MAX_FIVES) r.stars = 4.5;
      if (r.preStars === 5 && r.stars < 5) r.preStars = Math.min(r.preStars, 4.5);
    }
    const decided = rows.filter((r) => r.result && !r.mine && r.stars >= 2);
    return {
      rows,
      tally: { won: decided.filter((r) => r.result === "won").length, lost: decided.filter((r) => r.result === "lost").length },
    };
  }

  /** The "this week" summary: where your team stands, plus the games to pull for. */
  function headline(ix, fan, week, rows) {
    const X = ix.teams.get(fan.team);
    const n = name(ix, fan.team);
    const race = X && ix.data.confOdds[X.conf];
    const st = race && race.teams[fan.team];
    const own = rows.find((r) => r.mine);
    let stake;
    if (st && st.clinched) stake = `${n} has clinched a spot in the ${race.name} title game.`;
    else if (st && st.eliminated) stake = `${n} is out of the ${race.name} title race${X.rank ? `, but at No. ${X.rank} there's still ranking to play for` : ""}.`;
    else if (st && st.p != null) {
      const p = st.p;
      const mood = p >= 0.7 ? "in control of" : p >= 0.3 ? "in the thick of" : p >= 0.05 ? "hanging on in" : "on the edge of";
      stake = `${n} is ${mood} the ${race.name} race: ${pct(p)} to reach the title game.`;
    } else if (X && X.rank) stake = `${n} is No. ${X.rank}, and this week is about the rankings.`;
    else stake = `${n} is playing for pride and a bowl this week.`;
    const played = (r) => r.game.done && !r.game.canceled && r.game.winner;
    const picks = rows.filter((r) => !r.mine && r.pick && r.stars >= 3 && !r.conflict && !played(r)).slice(0, 3);
    let pull = "";
    if (own && played(own)) {
      const g = own.game, opp = g.home === fan.team ? g.away : g.home;
      const [us, them] = g.home === fan.team ? [g.homeScore, g.awayScore] : [g.awayScore, g.homeScore];
      pull = `${g.winner === fan.team ? "Beat" : "Lost to"} ${name(ix, opp)}${us != null ? ` ${us}-${them}` : ""}`;
    } else if (own) {
      const opp = own.game.home === fan.team ? own.game.away : own.game.home;
      pull = `Beat ${name(ix, opp)}`;
    }
    if (picks.length) {
      const list = picks.map((r) => name(ix, r.pick));
      const joined = list.length > 1 ? list.slice(0, -1).join(", ") + " and " + list[list.length - 1] : list[0];
      pull = pull ? `${pull}, and pull for ${joined}.` : `Pull for ${joined}.`;
    } else if (pull) pull += ".";
    // The biggest game you're not in; when the next one is within half a star, both, since the
    // order between them is closer to a coin flip than a ranking.
    const others = rows.filter((r) => !r.mine && !(r.game.done && r.game.winner) && r.stars >= 3);
    const big = others.slice(0, others.length > 1 && others[1].stars >= others[0].stars - 0.5 ? 2 : 1);
    const matchup = (r) => `${name(ix, r.game.away)} ${r.game.neutral ? "vs" : "at"} ${name(ix, r.game.home)}`;
    let talk = null;
    if (big.length === 2) talk = `Two biggest games you're not in, about even: ${matchup(big[0])} and ${matchup(big[1])}.`;
    else if (big.length) talk = `Biggest game you're not in: ${matchup(big[0])}. ${big[0].reason}.`;
    return { stake, pull, picks, talk, biggest: big.map((r) => r.game.id) };
  }

  /** Live interest: how much a game in progress deserves attention right now. Rewards games
   * the fan already cares about, close late games, and underdogs leading. */
  function liveInterest(ix, r) {
    const g = r.game;
    if (g.state !== "in" || g.homeScore == null) return null;
    const margin = g.homeScore - g.awayScore;
    const period = g.period || 1;
    const late = Math.min(1, period / 4);
    const close = 1 - Math.min(1, Math.abs(margin) / 17);
    const leader = margin > 0 ? g.home : margin < 0 ? g.away : null;
    const pLeader = leader === g.home ? r.p : leader === g.away ? 1 - r.p : null;
    const upset = pLeader != null && pLeader < 0.35;
    const changes = g.leadChanges || 0;
    // r.stars already reflects the live odds; the rest rewards drama the odds don't capture.
    const score = (r.mine ? 10 : r.stars || 0) * (0.4 + 0.6 * close * late) + (upset ? 1.5 * late : 0) + Math.min(1, changes * 0.2);
    const climbed = !r.mine && r.stars != null && r.preStars != null ? r.stars - r.preStars : 0;
    let why = null;
    const q = period >= 5 ? "OT" : ["1st", "2nd", "3rd", "4th"][period - 1];
    if (upset && Math.abs(margin) > 0) why = `Upset watch: ${name(ix, leader)} leads in the ${q}`;
    else if (margin === 0 && period >= 3) why = `Tied in the ${q}`;
    else if (Math.abs(margin) <= 8 && period >= 4) why = `One-score game in the ${q}`;
    else if (changes >= 4) why = `${changes} lead changes`;
    const going = r.pick && leader ? (leader === r.pick ? "yes" : "no") : null;
    return { score, why, hot: !!why && (r.mine || (r.stars || 0) >= 2), going, upset, climbed };
  }

  // ---- around the country: every game, for no team in particular --------------------------
  // The fan's signals ask what a game does for one team; here the question is what it does to
  // the season. Stakes: how much the result moves the conference title races (exact, from Title
  // Paths) and how likely it is to carry a team across a playoff line (an estimate, from the
  // same movement model the rankings signal uses). Interest is the stakes times drama: how close
  // the game is before kickoff, how far the odds have swung once it's under way, and how
  // surprising the result was once it's final. So an underdog winning big ranks above a coin
  // flip landing, and a heavy favorite's routine win sinks however famous the teams are.
  const NAT_STEPS = {
    title: [0.03, 0.08, 0.16, 0.3, 0.6], // title-game odds that change hands (half the sum of every team's move)
    playoff: [0.1, 0.25, 0.45, 0.7, 1.1], // chance the result carries a team across a line, summed
  };
  const LINE_SD = 1.5; // how sharp a playoff line is, in ranking spots
  const NAT_FLOOR = 0.5; // stakes every FBS game has, so a big upset of nobody in particular still shows

  /** How the result moves the title races: { raw, moves: [{ team, race, ifH, ifA, d, done }] },
   * biggest move first, or null. raw is the title-game odds that change hands. */
  function titleImpact(ix, g) {
    const moves = [];
    for (const race of Object.values(ix.data.confOdds || {})) {
      const ids = new Set([...Object.keys((race.games || {})[g.id] || {}), ...Object.keys((race.moved || {})[g.id] || {})]);
      for (const tid of ids) {
        const s = raceSwing(ix, race, g, tid);
        if (!s || !ix.teams.has(tid)) continue;
        const [ifH, ifA] = s.swing, d = ifH - ifA;
        if (Math.abs(d) >= 0.005) moves.push({ team: tid, race, ifH, ifA, d, done: s.done });
      }
    }
    if (!moves.length) return null;
    moves.sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
    return { raw: moves.reduce((s, m) => s + Math.abs(m.d), 0) / 2, moves };
  }

  /** How likely the result is to carry a team across a playoff line (top 4 and 12 now): { raw,
   * lines: [{ team, line, rank, win, loss, cross, inside }] }, biggest first, or null. win and
   * loss are the team's estimated spot after each result; cross is how much more likely it is
   * to be inside the line after one result than the other. */
  function playoffImpact(ix, g, p) {
    const out = [];
    for (const [t, o, pw] of [[g.home, g.away, p], [g.away, g.home, 1 - p]]) {
      const T = ix.teams.get(t);
      if (!T || !T.rank || !isFBS(ix, t)) continue; // an unranked team's win lands it in the 20s at best
      const win = T.rank - movement(ix, t, o, true, pw), loss = T.rank - movement(ix, t, o, false, pw);
      for (const line of lines(ix.data.season)) {
        const inside = (spot) => normCdf((line + 0.5 - spot) / LINE_SD);
        const cross = Math.abs(inside(win) - inside(loss));
        if (cross >= 0.05) out.push({ team: t, line, rank: T.rank, win, loss, cross, inside: T.rank <= line });
      }
    }
    if (!out.length) return null;
    out.sort((a, b) => b.cross - a.cross);
    return { raw: out.reduce((s, x) => s + x.cross, 0), lines: out };
  }

  const LINE_NAMES = { 4: "a first-round bye", 8: "a first-round bye", 12: "the playoff field", 16: "a home playoff game", 24: "the playoff field" };

  /** One sentence on the title race, for someone who doesn't follow either team. */
  function titleReason(ix, g, t) {
    // A team in the game is easier to follow than a third party, so it leads when its move is
    // close to the biggest.
    const top = Math.abs(t.moves[0].d);
    const m = t.moves.find((x) => (x.team === g.home || x.team === g.away) && Math.abs(x.d) >= 0.7 * top) || t.moves[0];
    const T = name(ix, m.team), race = m.race.name;
    const playing = m.team === g.home || m.team === g.away;
    if (m.done) {
      const up = m.done.after > m.done.before;
      return playing ? `${poss(T)} ${race} title-game odds went ${pct(m.done.before)} → ${pct(m.done.after)}`
        : `${up ? "Lifted" : "Dented"} ${poss(T)} ${race} title-game odds: ${pct(m.done.before)} → ${pct(m.done.after)}`;
    }
    if (!playing) return `${poss(T)} ${race} title-game odds: ${pct(m.ifH)} if ${name(ix, g.home)} wins, ${pct(m.ifA)} if ${name(ix, g.away)} wins`;
    const [ifWin, ifLose] = m.team === g.home ? [m.ifH, m.ifA] : [m.ifA, m.ifH];
    if (ifWin >= 0.995 && ifLose < 0.995) return `Win and ${T} is in the ${race} title game`;
    if (ifLose <= 0.005 && ifWin > 0.005) return `Lose and ${T} is out of the ${race} title race`;
    return `${poss(T)} ${race} title-game odds: ${pct(ifWin)} with a win, ${pct(ifLose)} with a loss`;
  }

  /** One sentence on the playoff line. A finished game speaks to what the result did. */
  function playoffReason(ix, g, pl) {
    const done = g.done && !g.canceled && g.winner;
    // A finished game: the crossing that happened (an inside team lost, an outside team won).
    const x = done ? pl.lines.find((l) => (l.team === g.winner) !== l.inside) : pl.lines[0];
    if (!x) return null;
    const T = ranked(ix, x.team), what = `the top ${x.line}${LINE_NAMES[x.line] ? `, ${LINE_NAMES[x.line]}` : ""}`;
    const sure = x.cross >= 0.5 ? "likely" : "could";
    if (done) return x.inside ? `The loss ${sure === "likely" ? "likely drops" : "could drop"} ${T} out of ${what}` : `The win ${sure === "likely" ? "likely lifts" : "could lift"} ${T} into ${what}`;
    return x.inside ? `A loss ${sure === "likely" ? "likely drops" : "could drop"} ${T} out of ${what}` : `A win ${sure === "likely" ? "likely lifts" : "could lift"} ${T} into ${what}`;
  }

  /** Drama, about 0.2 to 1.2: closeness before kickoff; once under way, closeness now or how far
   * the odds have swung, whichever is more; once final, how surprising the result was. */
  const closeness = (q) => 4 * q * (1 - q);
  function drama(g, p, pNow) {
    if (g.done && !g.canceled && g.winner) return 0.2 + (g.winner === g.home ? 1 - p : p);
    if (g.state === "in") return Math.max(0.2 + 0.8 * closeness(pNow), Math.min(1.2, 0.2 + 1.4 * Math.abs(pNow - p)));
    return 0.2 + 0.8 * closeness(p);
  }

  /** One game, scored for the whole country. */
  function scoreNational(ix, g, model) {
    const p = pHome(ix, g), pNow = liveP(ix, g);
    // A title game's playoff stakes come from the field model (auto bids and all), not the line.
    const field = g.title ? bracketImpact(ix, g, model) : null;
    const title = titleImpact(ix, g), playoff = field ? null : playoffImpact(ix, g, p);
    const tS = title ? toStars(title.raw, NAT_STEPS.title) : 0;
    const pS = field ? toStars(field.raw, NAT_STEPS.playoff) : playoff ? toStars(playoff.raw, NAT_STEPS.playoff) : 0;
    const fbs = isFBS(ix, g.home) && isFBS(ix, g.away);
    const stakes = Math.max(tS, pS) + 0.5 * Math.min(tS, pS) + (fbs ? NAT_FLOOR : 0);
    const dr = drama(g, p, pNow);
    const h = new Date(g.date).getUTCHours();
    const spec = [g.home, g.away].filter((t) => (ix.teams.get(t) || {}).rank).length + (g.timeValid !== false && (h >= 23 || h < 4) ? 0.5 : 0);
    const priority = stakes * dr + 0.25 * spec;
    const pre = { ...g, state: "pre", done: false, winner: null };
    const prePriority = stakes * drama(pre, p, p) + 0.25 * spec;
    const tR = title && titleReason(ix, g, title), pR = field ? bracketReason(ix, g, field) : playoff && playoffReason(ix, g, playoff);
    // The bigger stake leads; a finished game whose playoff crossing didn't happen falls back.
    const lead = tS >= pS ? (tR ? "title" : pR ? "playoff" : null) : pR ? "playoff" : tR ? "title" : null;
    return {
      game: g, p, pNow, pick: null, mine: false, signals: [],
      title, playoff, field, stakes: { title: tS, playoff: pS }, drama: dr, priority, prePriority,
      stars: Math.round(toStars(priority, OVERALL_STEPS) * 2) / 2,
      preStars: Math.round(toStars(prePriority, OVERALL_STEPS) * 2) / 2,
      lead, reason: lead === "title" ? tR : lead === "playoff" ? pR : null,
      upset: bigUpset(g, p), fbs,
    };
  }

  // ---- title weekend: the playoff field ---------------------------------------------------
  // On title weekend the playoff line isn't just a ranking: the five highest-ranked conference
  // champions get in whatever their rank, so a Group of Five title game can decide a bid, and a
  // win in one league can push a bubble team in another out. The model plays every combination
  // of the title games (2^10 at most, each weighted by its odds), moves each title game's two
  // teams as the rankings model does for a win or a loss, adds noise for the committee's own
  // judgment, and builds the field each time: the five highest-ranked champions, then the
  // highest-ranked others to twelve, seeded straight by ranking, the top four with byes (the
  // 2025 format). An estimate, like every ranking effect here.
  const FIELD = { size: 12, champs: 5, byes: 4 };
  // Which semifinal bowl hosts each half of the bracket ("a": the 1, 8/9, 4 and 5/12 seeds; "b": 2,
  // 7/10, 3 and 6/11). The CFP sets it with the bracket each December and ESPN doesn't carry it, so
  // add each season by hand: 2026 from the CFP's bracket (Rose and Peach winners in the Orange Bowl).
  // The page's bracket and the calendar feeds both read it.
  const SEMI_BOWLS = { 2026: { a: "Orange Bowl", b: "Sugar Bowl" } };
  const FIELD_DRAWS = 48; // committee-noise draws per combination of results
  const FIELD_SD = 1.5; // the committee's own judgment, in ranking spots (as LINE_SD)

  /** `week`'s conference championships that are set (in the games list, flagged `title`). */
  const titleGames = (ix, week) => ix.data.games.filter((g) => g.title && g.week === week && !g.canceled && g.home && g.away);

  /** The home team's chance to win as the model plays it: the result once final, the live odds
   * under way, else the pre-game odds. */
  const fieldP = (ix, g) => (g.done && !g.canceled && g.winner ? (g.winner === g.home ? 1 : 0) : g.state === "in" ? liveP(ix, g) : pHome(ix, g));

  // A small seeded generator, so the same data always gives the same odds.
  function rng(seed) {
    let a = seed >>> 0;
    return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }

  /** The playoff field after `week`'s title games: null outside title weekend or under another
   * format. Otherwise {
   *   teams:  Map id -> { pIn, pBye }          each candidate's odds of a spot and of a bye
   *   games:  Map game id -> { p, ifHome, ifAway }   the same odds given each result, as Maps
   *   chalk:  [{ id, seed, champ }]             the field if every favorite wins, seeded
   *   out:    [ids]                             the first four left out of that field
   *   pending: number of title games not set yet (their champions aren't counted) }. */
  function bracket(ix, week) {
    if (ix.data.season >= 2027) return null; // a new format; not modeled yet
    const games = titleGames(ix, week);
    if (!games.length) return null;
    const key = week + ":" + games.map((g) => g.id + fieldP(ix, g).toFixed(4)).join(",");
    if (ix.bracketCache && ix.bracketCache.key === key) return ix.bracketCache.value;
    const inGame = new Set(games.flatMap((g) => [g.home, g.away]));
    const cand = [...new Set([...ix.data.teams.filter((t) => t.rank && isFBS(ix, t.id)).map((t) => t.id), ...inGame])].filter((t) => isFBS(ix, t));
    const at = new Map(cand.map((t, i) => [t, i]));
    // Where each team stands now: its rank, or past 25 in the order of its résumé.
    const base = cand.map((t) => { const T = ix.teams.get(t); return T.rank || UNRANKED + Math.min(resumeRank(ix, t) || 130, 130) / 130 * 4; });
    // Each game's two results: who wins, and how far each team moves.
    const res = games.map((g) => {
      const p = pHome(ix, g);
      const one = (w, l, pw) => ({ w, l, dw: movement(ix, w, l, true, pw), dl: movement(ix, l, w, false, 1 - pw) });
      return { g, p: fieldP(ix, g), pre: Math.min(0.99, Math.max(0.01, p)), home: one(g.home, g.away, p), away: one(g.away, g.home, 1 - p) };
    });
    const r = rng(ix.data.season * 7919 + week);
    const noise = Array.from({ length: FIELD_DRAWS }, () => cand.map(() => {
      const u = Math.max(r(), 1e-12), v = r();
      return FIELD_SD * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    }));
    const n = cand.length;
    const pIn = new Float64Array(n), pBye = new Float64Array(n);
    let wNow = 0;
    const cond = res.map(() => [{ w: 0, in: new Float64Array(n), bye: new Float64Array(n) }, { w: 0, in: new Float64Array(n), bye: new Float64Array(n) }]);
    const spot = new Float64Array(n), champ = new Uint8Array(n), order = cand.map((_, i) => i);
    // Plays one combination of results with one draw of noise: the field, and its byes.
    function field(sides, nz) {
      champ.fill(0);
      for (let i = 0; i < n; i++) spot[i] = base[i] + nz[i];
      res.forEach((x, k) => { const o = sides[k] ? x.away : x.home, w = at.get(o.w), l = at.get(o.l); spot[w] -= o.dw; spot[l] -= o.dl; champ[w] = 1; });
      order.sort((a, b) => spot[a] - spot[b]);
      const inField = new Uint8Array(n), bye = new Uint8Array(n);
      let champs = 0, size = 0, byes = 0;
      for (const i of order) if (champ[i] && champs < FIELD.champs) { inField[i] = 1; champs++; size++; }
      for (const i of order) { if (size >= FIELD.size) break; if (!inField[i]) { inField[i] = 1; size++; } }
      for (const i of order) if (inField[i] && byes < FIELD.byes) { bye[i] = 1; byes++; }
      return [inField, bye];
    }
    // Every combination, finished games included at their pre-game odds, so a finished game
    // still has an "if the other side had won" to compare with. A combination counts toward the
    // odds now only if it matches every result in; toward a game's "if" odds, if it matches every
    // result in but that game's.
    const actual = res.map((x) => (x.p >= 1 ? 0 : x.p <= 0 ? 1 : -1));
    const q = res.map((x, k) => (actual[k] >= 0 ? x.pre : x.p));
    const sides = res.map(() => 0);
    for (let m = 0; m < 1 << res.length; m++) {
      let w = 1, miss = 0, missAt = -1;
      for (let k = 0; k < res.length; k++) {
        sides[k] = (m >> k) & 1;
        w *= sides[k] ? 1 - q[k] : q[k];
        if (actual[k] >= 0 && sides[k] !== actual[k]) { miss++; missAt = k; }
      }
      if (w <= 0 || miss > 1) continue;
      const ks = miss ? [missAt] : res.map((_, k) => k);
      const wk = w / FIELD_DRAWS;
      for (const nz of noise) {
        const [inF, bye] = field(sides, nz);
        for (let i = 0; i < n; i++) {
          if (!inF[i]) continue;
          if (!miss) { pIn[i] += wk; if (bye[i]) pBye[i] += wk; }
          for (const k of ks) { const c = cond[k][sides[k]]; c.in[i] += wk; if (bye[i]) c.bye[i] += wk; }
        }
      }
      if (!miss) wNow += w;
      for (const k of ks) cond[k][sides[k]].w += w;
    }
    const asMap = (c) => new Map(cand.map((t, i) => [t, c.w > 0 ? { pIn: c.in[i] / c.w, pBye: c.bye[i] / c.w } : null]));
    const teams = new Map(cand.map((t, i) => [t, { pIn: pIn[i] / wNow, pBye: pBye[i] / wNow }]));
    const out = new Map(res.map((x, k) => [x.g.id, { p: x.p, ifHome: asMap(cond[k][0]), ifAway: asMap(cond[k][1]) }]));
    // The field if every favorite wins, without noise: who's seeded where, and who's left out.
    const [inF] = field(res.map((x) => (x.p >= 0.5 ? 0 : 1)), new Float64Array(n));
    const ids = order.map((i) => cand[i]);
    const chalk = ids.filter((t) => inF[at.get(t)]).map((t, s) => ({ id: t, seed: s + 1, champ: !!champ[at.get(t)] }));
    const value = { teams, games: out, list: games, chalk, out: ids.filter((t) => !inF[at.get(t)]).slice(0, 4), pending: (ix.data.titles || []).filter((t) => t.week === week && t.tbd).length };
    ix.bracketCache = { key, value };
    return value;
  }

  /** Who gets how far in a bracket, over every way its unplayed games can go: matchup key →
   * { in, win }, each team id → its chance of playing in that game and of winning it.
   * games: earlier rounds first, each { key, top: { id }, bot: { id }, feeds, game }; a side fed by
   * another game (feeds[i]) takes that game's possible winners, and a finished game its real one.
   * pTop(m, a, b) is a's chance against b in game m. With only (key → team id), just the outcomes
   * where those games go that way count, so the last game's chances add up to the odds that they all do. */
  function bracketReach(games, pTop, only = {}) {
    const out = new Map();
    for (const m of games) {
      const [A, B] = [m.top, m.bot].map((s, i) => { const f = (m.feeds || [])[i]; return f ? out.get(f.key).win : new Map(s.id ? [[s.id, 1]] : []); });
      const win = new Map(), add = (id, p) => { if (!only[m.key] || only[m.key] === id) win.set(id, (win.get(id) || 0) + p); };
      const g = m.game, done = g && g.done && (g.home.winner ? g.home.id : g.away.winner ? g.away.id : null);
      if (done) win.set(done, 1);
      else for (const [a, pa] of A) for (const [b, pb] of B) { const p = pTop(m, a, b); add(a, pa * pb * p); add(b, pa * pb * (1 - p)); }
      out.set(m.key, { in: new Map([...A, ...B]), win });
    }
    return out;
  }

  /** What one title game does to the field: { raw, swings: [{ team, ifH, ifA, byeH, byeA, d }] },
   * biggest first. raw is the playoff spots that change hands, plus half the byes. */
  function bracketImpact(ix, g, model) {
    const m = model && model.games.get(g.id);
    if (!m) return null;
    const swings = [];
    for (const [t, now] of model.teams) {
      const h = m.ifHome.get(t), a = m.ifAway.get(t);
      if (!h || !a) continue;
      const d = h.pIn - a.pIn, db = h.pBye - a.pBye;
      if (Math.abs(d) >= 0.01 || Math.abs(db) >= 0.02) swings.push({ team: t, ifH: h.pIn, ifA: a.pIn, byeH: h.pBye, byeA: a.pBye, d, db, now });
    }
    const size = (x) => Math.abs(x.d) + 0.5 * Math.abs(x.db);
    swings.sort((a, b) => size(b) - size(a));
    const raw = swings.reduce((s, x) => s + size(x), 0) / 2;
    return swings.length ? { raw, swings } : null;
  }

  /** One sentence on what a title game means for the field, for someone who follows neither
   * team. A finished game says what the result did, against the other result. */
  function bracketReason(ix, g, b) {
    const top = b.swings[0];
    if (!top) return null;
    const T = (t) => name(ix, t), playing = (t) => t === g.home || t === g.away;
    const fin = g.done && !g.canceled && g.winner;
    const lead = b.swings.find((x) => playing(x.team) && Math.abs(x.d) >= 0.7 * Math.abs(top.d)) || top;
    const winIn = (x) => (x.team === g.home ? x.ifH : x.ifA), loseIn = (x) => (x.team === g.home ? x.ifA : x.ifH);
    // Given the result in, and given the other one.
    const got = (h, a) => (g.winner === g.home ? [h, a] : [a, h]);
    if (Math.abs(lead.d) < 0.05) {
      // Only byes ride on it.
      const x = b.swings.slice().sort((p, q) => Math.abs(q.db) - Math.abs(p.db))[0];
      if (fin) { const [now, other] = got(x.byeH, x.byeA); return `${poss(T(x.team))} odds of a first-round bye: ${pct(now)} after the result, ${pct(other)} had it gone the other way`; }
      const [w, l] = x.team === g.home ? [x.byeH, x.byeA] : [x.byeA, x.byeH];
      return playing(x.team) ? `A first-round bye for ${T(x.team)}: ${pct(w)} with a win, ${pct(l)} with a loss`
        : `${poss(T(x.team))} odds of a first-round bye: ${pct(x.byeH)} if ${T(g.home)} wins, ${pct(x.byeA)} if ${T(g.away)} wins`;
    }
    if (fin) {
      const [now, other] = got(lead.ifH, lead.ifA);
      return playing(lead.team) ? `${poss(T(lead.team))} playoff odds: ${pct(now)} after the ${lead.team === g.winner ? "win" : "loss"}, ${pct(other)} had it gone the other way`
        : `Bubble: the result left ${T(lead.team)} ${pct(now)} to make the playoff (${pct(other)} the other way)`;
    }
    const both = [g.home, g.away].map((t) => b.swings.find((x) => x.team === t));
    if (both.every((x) => x && winIn(x) >= 0.9 && loseIn(x) <= 0.1)) return "Winner's in the playoff, loser's out";
    if (!playing(lead.team)) return `Bubble: ${T(lead.team)} is ${pct(lead.ifH)} to make the playoff if ${T(g.home)} wins, ${pct(lead.ifA)} if ${T(g.away)} wins`;
    const w = winIn(lead), l = loseIn(lead);
    if (w >= 0.97 && l < 0.9) return `Win and ${T(lead.team)} is in the playoff; a loss leaves it ${pct(l)}`;
    return `${poss(T(lead.team))} playoff odds: ${pct(w)} with a win, ${pct(l)} with a loss`;
  }

  /** Your team's weekend: its playoff odds now, and for each title game the side that helps it
   * (a spot, plus half a bye) and by how much. { pIn, pBye, best, worst, games: [{ g, pick, ifPick,
   * ifOther, byePick, byeOther, v, mine }] }, biggest first, or null when it isn't a candidate. */
  function fanBracket(ix, model, tid) {
    const now = model && model.teams.get(tid);
    if (!now) return null;
    const val = (x) => (x ? x.pIn + 0.5 * x.pBye : 0);
    const games = [];
    for (const g of model.list) {
      const m = model.games.get(g.id), h = m.ifHome.get(tid), a = m.ifAway.get(tid);
      const mine = g.home === tid || g.away === tid;
      if (!h || !a) continue;
      const pick = mine ? tid : val(h) >= val(a) ? g.home : g.away;
      const [P, O] = pick === g.home ? [h, a] : [a, h];
      games.push({ g, mine, pick, ifPick: P.pIn, ifOther: O.pIn, byePick: P.pBye, byeOther: O.pBye, v: val(P) - val(O) });
    }
    games.sort((x, y) => (y.mine - x.mine) || (y.v || 0) - (x.v || 0));
    return { pIn: now.pIn, pBye: now.pBye, games };
  }

  /** Every game of `week`, scored for the whole country, most interesting first. */
  function scoreNationalWeek(ix, week) {
    const model = bracket(ix, week);
    const rows = ix.data.games.filter((g) => g.week === week && !g.canceled && (isFBS(ix, g.home) || isFBS(ix, g.away))).map((g) => scoreNational(ix, g, model));
    rows.sort((a, b) => b.priority - a.priority || a.game.date.localeCompare(b.game.date));
    let fives = 0;
    for (const r of rows) if (r.stars === 5 && ++fives > MAX_FIVES) r.stars = 4.5;
    return rows;
  }

  /** Filters for the national page: "all", "top25" (either team ranked), or a conference id
   * (either team in it). */
  function inFilter(ix, g, f) {
    if (!f || f === "all") return true;
    const H = ix.teams.get(g.home) || {}, A = ix.teams.get(g.away) || {};
    if (f === "top25") return !!(H.rank || A.rank);
    return H.conf === f || A.conf === f;
  }

  /** Each conference's bowl record, the playoff's games included: { conf: { w, l, left } } from
   * postseason games in data.json's playoff shape ({ home: { id, winner }, away, done }). A game
   * between two teams of one league counts for neither; independents count as conference "18". */
  function bowlRecords(ix, games) {
    const out = {};
    for (const g of games || []) {
      const h = g && g.home && g.home.id, a = g && g.away && g.away.id;
      if (!h || !a) continue;
      const ch = (ix.teams.get(h) || {}).conf, ca = (ix.teams.get(a) || {}).conf;
      if (!ch || !ca || ch === ca) continue;
      for (const [c, side] of [[ch, g.home], [ca, g.away]]) {
        const r = out[c] || (out[c] = { w: 0, l: 0, left: 0 });
        if (!g.done) r.left++;
        else if (side.winner) r.w++;
        else if ((side === g.home ? g.away : g.home).winner) r.l++;
      }
    }
    return out;
  }
  /** A postseason game ({ home: { id }, away: { id } }) in a filter: inFilter for that shape. */
  const postInFilter = (ix, g, f) => inFilter(ix, { home: g.home.id, away: g.away.id }, f);

  /** Who a team is, for a reader who doesn't follow it: record, title-race standing, and its
   * last result before game g. [strings]. */
  function about(ix, tid, g) {
    const T = ix.teams.get(tid);
    if (!T || !isFBS(ix, tid)) return [];
    const out = [];
    const r = T.record, cn = (ix.data.confs[T.conf] || {}).name;
    if (r && r[0] + r[1]) out.push(`${r[0]}-${r[1]}${T.conf !== "18" && r[2] + r[3] ? ` (${r[2]}-${r[3]} ${cn})` : ""}`);
    const race = ix.data.confOdds[T.conf], st = race && race.teams[tid];
    if (st) out.push(st.clinched ? `in the ${race.name} title game` : st.eliminated ? `out of the ${race.name} race` : `${pct(st.p)} to reach the ${race.name} title game`);
    const last = (ix.played.get(tid) || []).filter((x) => x !== g && before(x, g)).pop();
    if (last) {
      const opp = last.home === tid ? last.away : last.home, won = last.winner === tid;
      const [us, them] = last.home === tid ? [last.homeScore, last.awayScore] : [last.awayScore, last.homeScore];
      out.push(`last ${won ? "beat" : "lost to"} ${ranked(ix, opp)}${us != null ? ` ${us}-${them}` : ""}`);
    }
    return out;
  }

  // ---- in hindsight: what a finished game turned out to mean ------------------------------
  // Before kickoff a card says what a game could do ("a loss could drop BYU out of the top 12").
  // Once it's over that reads oddly, more so weeks later: we know what it did. So a finished game
  // says that instead, from published numbers where there are any: the polls before and after
  // (data.json's history), the title-game odds Title Paths recorded at the final, the records
  // the teams carried, and, for an older game, what the teams have done since.

  /** A team's real poll move across game g: { kind, was, now } (null: unranked), from the last
   * release before it to the first after, when that span holds no other game of the team's; the
   * CFP's when it has both releases, else the AP's. null until the next poll is out. */
  function pollMove(ix, tid, g) {
    const h = ix.data.history;
    if (!h) return null;
    const games = ix.played.get(tid) || [];
    for (const kind of ["CFP", "AP"]) {
      const rel = h[kind] || [];
      const b = rel.filter((r) => r.date && r.date <= g.date).pop(), a = rel.find((r) => r.date && r.date > g.date);
      if (!b || !a) continue;
      if (games.some((x) => x !== g && x.date > b.date && x.date < a.date)) return null;
      return { kind, was: b.ranks[tid] || null, now: a.ranks[tid] || null };
    }
    return null;
  }

  /** Whether game g is seen after the fact: final, or from a week already past. Its teams then
   * show the rank they carried into it and the record it left them with, not today's. */
  const pastGame = (ix, g) => !!g && ((g.done && !g.canceled) || (g.week != null && g.week < ix.data.week));

  /** A team's poll rank going into game g (the last release before kickoff, the CFP's once it
   * has one, else the AP's), or null when unranked; today's rank for a game still to come, or
   * when the data has no poll history. */
  function rankAt(ix, tid, g) {
    const t = ix.teams.get(tid), h = ix.data.history;
    if (!pastGame(ix, g) || !h) return (t && t.rank) || null;
    for (const kind of ["CFP", "AP"]) {
      const b = (h[kind] || []).filter((r) => r.date && r.date <= g.date).pop();
      if (b) return (b.ranks && b.ranks[tid]) || null;
    }
    return (t && t.rank) || null;
  }

  /** A team's record [wins, losses] as game g left it (that game included once final); today's for
   * a game still to come. */
  function recordAt(ix, tid, g) {
    const t = ix.teams.get(tid);
    if (!pastGame(ix, g)) return t && t.record ? [t.record[0], t.record[1]] : null;
    const r = [0, 0];
    for (const x of ix.played.get(tid) || []) if (x === g || before(x, g)) r[x.winner === tid ? 0 : 1]++;
    return r;
  }

  /**
   * What finished game g meant, most telling first: [{ key, text, weight }] (empty before the
   * final). key: "title" (Title Paths' odds before and after), "poll" (the real move), "upset",
   * "record" (an unbeaten run kept or ended), "since" (an older game: what the loser has done
   * since, for the winner's résumé).
   */
  function hindsight(ix, g) {
    if (!g || !g.done || g.canceled || !g.winner) return [];
    const w = g.winner, l = w === g.home ? g.away : g.home, out = [];
    const N = (t) => name(ix, t), poll = (k) => (k === "CFP" ? "the CFP rankings" : "the AP poll");

    // The title races, as Title Paths recorded them at the final.
    const moves = [];
    for (const race of Object.values(ix.data.confOdds || {})) {
      for (const [tid, mv] of Object.entries((race.moved || {})[g.id] || {})) {
        if (mv && mv[0] != null && mv[1] != null && ix.teams.has(tid)) moves.push({ tid, race, was: mv[0], now: mv[1], d: mv[1] - mv[0] });
      }
    }
    moves.sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
    for (const m of moves.slice(0, 2)) {
      const race = m.race.name, T = N(m.tid), playing = m.tid === w || m.tid === l;
      let text, weight;
      if (m.now >= 0.995 && m.was < 0.995) { text = playing && m.tid === w ? `The win put ${T} in the ${race} title game` : `It clinched ${poss(T)} spot in the ${race} title game`; weight = 6; }
      else if (m.now <= 0.005 && m.was > 0.005) { text = playing && m.tid === l ? `The loss knocked ${T} out of the ${race} title race` : `It ended ${poss(T)} ${race} title hopes`; weight = 6; }
      else if (Math.abs(m.d) >= 0.02) { text = `${poss(T)} ${race} title-game odds went ${pct(m.was)} → ${pct(m.now)}`; weight = 1 + 20 * Math.abs(m.d); }
      else continue;
      out.push({ key: "title", text, weight });
    }

    // The polls: entering or leaving the Top 25, crossing a playoff line, or a big move.
    for (const [t, won] of [[w, true], [l, false]]) {
      const mv = pollMove(ix, t, g);
      if (!mv || mv.was === mv.now) continue;
      const T = N(t), P = poll(mv.kind);
      const crossed = lines(ix.data.season).find((ln) => (mv.was && mv.was <= ln) !== (mv.now && mv.now <= ln));
      let text;
      if (!mv.was) text = `The win put ${T} in ${P} at No. ${mv.now}`;
      else if (!mv.now) text = `The loss dropped ${T} out of ${P} (from No. ${mv.was})`;
      else text = `${T} ${mv.now < mv.was ? "rose" : "fell"} from No. ${mv.was} to No. ${mv.now} in ${P}`;
      const size = Math.abs((mv.now || 26) - (mv.was || 26));
      if (!crossed && size < 3 && mv.was && mv.now) continue;
      out.push({ key: "poll", text: text + (crossed && mv.was && mv.now ? `, ${mv.now < mv.was ? "inside" : "outside"} the top ${crossed}` : ""), weight: (crossed ? 4 : 1.5) + size / 10 + (won ? 0 : 0.1) });
    }

    // A surprise.
    const p = pHome(ix, g), pw = p == null ? null : w === g.home ? p : 1 - p;
    if (pw != null && pw < 0.4) out.push({ key: "upset", text: `${N(w)} won as a ${pct(pw)} underdog`, weight: pw < BIG_UPSET ? 4.5 : 2.5 });

    // An unbeaten run kept or ended (FBS teams, from their third game on).
    // Worth saying when the team was ranked going in (the poll before the game, else now) or the run was long.
    const rw = recordAt(ix, w, g), rl = recordAt(ix, l, g);
    const rankedThen = (t) => { const mv = pollMove(ix, t, g); return mv ? !!mv.was : !!(ix.teams.get(t) || {}).rank; };
    if (isFBS(ix, l) && rl[1] === 1 && (rl[0] >= 5 || (rl[0] >= 2 && rankedThen(l)))) out.push({ key: "record", text: `${poss(N(l))} first loss (${rl[0]}-${rl[1]})`, weight: 3 });
    else if (isFBS(ix, w) && rw[1] === 0 && rw[0] >= 4 && rankedThen(l)) out.push({ key: "record", text: `Kept ${N(w)} unbeaten (${rw[0]}-0)`, weight: 2 });

    // An older game, seen from now: the team beaten is ranked now (a win that has aged well), or
    // the team that won is a losing team now (a loss that has aged badly).
    if (g.week < ix.data.week) {
      const L = ix.teams.get(l) || {}, W = ix.teams.get(w) || {}, rec = (t) => (t.record ? `${t.record[0]}-${t.record[1]}` : "");
      if (L.rank && isFBS(ix, w)) out.push({ key: "since", text: `${N(l)} is No. ${L.rank} now (${rec(L)}), a win that has aged well for ${N(w)}`, weight: L.rank <= 12 ? 3 : 2 });
      else if (isFBS(ix, w) && isFBS(ix, l) && W.record && W.record[0] < W.record[1] && (L.rank || (ix.fpiRank.get(l) || 999) <= 40)) out.push({ key: "since", text: `${N(w)} is ${rec(W)} now, a loss that has aged badly for ${N(l)}`, weight: 2 });
    }
    return out.sort((a, b) => b.weight - a.weight);
  }

  // ---- after the final: records before and after a finished game -------------------------

  /** Games in the order they were played (kickoff, then id, so a tie still has an order). */
  const before = (a, b) => a.date < b.date || (a.date === b.date && String(a.id) < String(b.id));

  /** Which leagues a game is between, if it counts for league pride: two FBS teams from different
   * conferences, independents left out except Notre Dame (as repSignal counts them). */
  function crossLeague(ix, g) {
    const H = ix.teams.get(g.home), A = ix.teams.get(g.away);
    if (!H || !A || g.conf || !isFBS(ix, H.id) || !isFBS(ix, A.id) || H.conf === A.conf) return null;
    const ok = (t) => t.conf !== "18" || t.id === "87";
    return ok(H) && ok(A) ? [H.conf, A.conf] : null;
  }

  /** A conference's record against other leagues from the finished games played before g. */
  function leagueBefore(ix, conf, g) {
    const r = [0, 0];
    for (const x of ix.data.games) {
      if (!x.done || x.canceled || !x.winner || !before(x, g)) continue;
      const c = crossLeague(ix, x);
      if (!c || (c[0] !== conf && c[1] !== conf)) continue;
      r[ix.teams.get(x.winner).conf === conf ? 0 : 1]++;
    }
    return r;
  }

  // ---- estimated SOR and poll rank -----------------------------------------------------
  // Fitted to ESPN's weekly history for 2024 to 2026 (tools/backtest.py). ESPN's Strength of
  // Record is the chance an average Top 25 team would have your record or better against your
  // schedule, with each game's odds from FPI. With these settings the estimate lands within
  // about 0.7 places of ESPN's SOR rank across its Top 25, and its weekly move within about
  // 1.3 places, direction right nine times in ten.
  const SOR = { top25: 18, hfa: 3.5, sd: 15, fcs: -25 };
  // The poll a week on: last week's rank, plus 6 places a loss (10 to an unranked team), less one
  // a win over a ranked team, blended with the SOR estimate (the committee leans on résumé more
  // than AP voters do). Backtested within about 1.0 places of the CFP and 1.35 of the AP,
  // direction right about nine times in ten.
  const POLL = { loss: 6, badLoss: 4, bigWin: 1, sorAP: 0.05, sorCFP: 0.15, pool: 30 };

  /** Chance of at least k wins from games won with chances ps. */
  function atLeast(ps, k) {
    let dist = [1];
    for (const p of ps) {
      const nd = new Array(dist.length + 1).fill(0);
      dist.forEach((q, i) => { nd[i] += q * (1 - p); nd[i + 1] += q * p; });
      dist = nd;
    }
    return dist.slice(k).reduce((a, b) => a + b, 0);
  }

  /** Ranks from values, smallest first (ties by id, so the order is stable). */
  const ranksOf = (vals) => new Map([...vals].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1)).map(([t], i) => [t, i + 1]));

  /** Estimated SOR ranks of every FBS team from the finished games keep() lets in. */
  function sorRanks(ix, keep) {
    const rec = new Map();
    for (const t of ix.data.teams) if (isFBS(ix, t.id)) rec.set(t.id, { ps: [], w: 0 });
    for (const g of ix.data.games) {
      if (!g.done || g.canceled || !g.winner || !keep(g)) continue;
      const site = g.neutral ? 0 : 1;
      for (const [t, o, s] of [[g.home, g.away, site], [g.away, g.home, -site]]) {
        const r = rec.get(t);
        if (!r) continue;
        const fo = (ix.teams.get(o) || {}).fpi;
        r.ps.push(normCdf((SOR.top25 - (fo ?? SOR.fcs) + SOR.hfa * s) / SOR.sd));
        if (g.winner === t) r.w++;
      }
    }
    return ranksOf([...rec].map(([t, r]) => [t, atLeast(r.ps, r.w)]));
  }

  /** Estimated poll ranks after the finished games keep() lets in that came after the poll. */
  function pollRanks(ix, keep, sor) {
    const poll = ix.data.poll || {};
    if (!poll.date || !poll.poll) return null;
    const a = poll.poll === "CFP" ? POLL.sorCFP : POLL.sorAP;
    const rk = (t) => (ix.teams.get(t) || {}).rank || null;
    const key = new Map();
    for (const t of ix.data.teams) {
      const s = sor.get(t.id);
      if (!rk(t.id) && !(s <= POLL.pool)) continue;
      const prev = rk(t.id) || 26 + (s - 1) * 0.3;
      key.set(t.id, (1 - a) * prev + a * s);
    }
    for (const g of ix.data.games) {
      if (!g.done || g.canceled || !g.winner || g.date < poll.date || !keep(g)) continue;
      const l = g.winner === g.home ? g.away : g.home;
      if (key.has(l)) key.set(l, key.get(l) + POLL.loss + (rk(g.winner) ? 0 : POLL.badLoss));
      if (key.has(g.winner) && rk(l)) key.set(g.winner, key.get(g.winner) - POLL.bigWin);
    }
    return ranksOf([...key]);
  }

  /** The fan's estimated poll and SOR ranks just before a finished game and just after it. */
  function estimates(ix, fan, g) {
    const memo = (ix.estMemo ||= new Map());
    let m = memo.get(g.id);
    if (!m) {
      const pre = (x) => before(x, g), post = (x) => x === g || before(x, g);
      const s0 = sorRanks(ix, pre), s1 = sorRanks(ix, post);
      const counts = ix.data.poll && ix.data.poll.date && g.date >= ix.data.poll.date;
      m = { s0, s1, p0: counts ? pollRanks(ix, pre, s0) : null, p1: counts ? pollRanks(ix, post, s1) : null };
      memo.set(g.id, m);
    }
    const t = fan.team;
    return { poll: (ix.data.poll || {}).poll, sor: [m.s0.get(t), m.s1.get(t)], rank: m.p0 ? [m.p0.get(t) || null, m.p1.get(t) || null] : null };
  }

  /**
   * The real moves a finished game of the fan's own made, once ESPN has published them:
   * { poll: { kind, move: [was, now] }, sor: [was, now] }, each missing until it's out (or when it can't be told
   * apart from another game of theirs). The poll is the one the page shows, from the release just
   * before the game to the first one after, so it's the week's move; the fan's only game that
   * week is the game. SOR snapshots are matched by games played, since ESPN fills in the current
   * week's as games finish.
   */
  function actual(ix, fan, g) {
    const t = fan.team, h = ix.data.history;
    if (!h || (g.home !== t && g.away !== t)) return {};
    const mine = ix.played.get(t) || [];
    const out = {};
    // Games before the committee's first Top 25 show the AP poll's move instead.
    for (const kind of new Set([(ix.data.poll || {}).poll, "AP"])) {
      const rel = h[kind] || [];
      const b = rel.filter((r) => r.date && r.date <= g.date).pop();
      const a = rel.find((r) => r.date && r.date > g.date);
      if (!b || !a) continue;
      if (!mine.some((x) => x !== g && x.date > b.date && x.date < a.date)) out.poll = { kind, move: [b.ranks[t] || null, a.ranks[t] || null] };
      break;
    }
    const n = mine.filter((x) => before(x, g)).length;
    const at = (k) => (h.SOR || []).filter((r) => r.ranks[t] && r.ranks[t][1] === k);
    const s0 = at(n).pop(), s1 = at(n + 1)[0];
    if (s0 && s1) out.sor = [s0.ranks[t][0], s1.ranks[t][0]];
    return out;
  }

  /**
   * What a finished game did for the fan beyond the title race: [{ key, label, items: [{ tag,
   * was, now, good }] }], a record as [wins, losses] and a rank as a number (null: unranked).
   *   rep   the fan's league against other leagues, when the game was one of those
   *   rank  the fan's poll rank (games since the poll only) and SOR rank (once the fan
   *         has played three games), when either moved and is near enough to matter (poll Top
   *         25, SOR Top 40). Estimated (est: true) until ESPN publishes the real move (see
   *         actual); labeled "Est. rank" while every item is an estimate, else "Rank".
   */
  function aftermath(ix, fan, g) {
    const X = ix.teams.get(fan.team);
    if (!X || !g.done || g.canceled || !g.winner) return [];
    const out = [];
    const c = crossLeague(ix, g);
    if (c && X.conf !== "18" && (c[0] === X.conf || c[1] === X.conf)) {
      const was = leagueBefore(ix, X.conf, g), won = ix.teams.get(g.winner).conf === X.conf;
      const cn = (ix.data.confs[X.conf] || {}).name || "Your league";
      out.push({ key: "rep", label: "Vs other leagues", items: [{ tag: cn, was, now: won ? [was[0] + 1, was[1]] : [was[0], was[1] + 1], good: won }] });
    }
    if (isFBS(ix, fan.team)) {
      const e = estimates(ix, fan, g), real = actual(ix, fan, g), items = [];
      const top = (r) => (r && r <= 25 ? r : null);
      const rank = real.poll ? real.poll.move : e.rank;
      if (rank && top(rank[0]) !== top(rank[1])) {
        const [w, n] = rank.map(top);
        items.push({ tag: real.poll ? real.poll.kind : e.poll, was: w, now: n, good: (n || 26) < (w || 26), est: !real.poll });
      }
      const [s0, s1] = real.sor || e.sor;
      // Early on SOR is mostly noise (every 1-0 team ties), so it waits for three games played.
      const seen = (ix.played.get(fan.team) || []).filter((x) => before(x, g)).length;
      if (seen >= 3 && s0 && s1 && s0 !== s1 && Math.min(s0, s1) <= 40) items.push({ tag: "SOR", was: s0, now: s1, good: s1 < s0, est: !real.sor });
      if (items.length) out.push({ key: "rank", label: items.every((it) => it.est) ? "Est. rank" : "Rank", items });
    }
    return out;
  }

  /** Default rivals from rivals.json (by abbreviation), as team ids. */
  function defaultRivals(ix, rivalsJson, tid) {
    const t = ix.teams.get(tid);
    return ((t && rivalsJson[t.abbr]) || []).map((a) => ix.byAbbr.get(a)).filter(Boolean);
  }

  const api = { SEMI_BOWLS, SIGNALS, DEFAULT_WEIGHTS, STAR_STEPS, lines, toStars, index, pHome, estimate, liveP, name, scoreGame, scoreWeek, headline, liveInterest, defaultRivals, pct, aftermath, NAT_STEPS, scoreNational, scoreNationalWeek, inFilter, postInFilter, bowlRecords, about, hindsight, rankAt, recordAt, FIELD, bracket, bracketReach, bracketImpact, bracketReason, fanBracket, titleGames };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FanScore = api;
})(typeof self !== "undefined" ? self : this);
