// This site's games in cfb-ui's game model (vendor/cfb-kit/ui/cfb-ui.js draws the cards and
// charts; see vendor/cfb-kit/ui/README.md). A classic script in the page (window.FanCards), and
// require()-able in the tests.
(function (root) {
  "use strict";
  const S = typeof module === "object" && module.exports ? require("./score.js") : root.FanScore;

  // A team's record as game g left it (today's for a game still to come), only for FBS teams that
  // have played.
  function record(ix, id, g) {
    const t = ix.teams.get(id), r = S.recordAt(ix, id, g);
    return r && t && t.conf && ix.data.confs[t.conf] && r[0] + r[1] > 0 ? `${r[0]}-${r[1]}` : undefined;
  }

  /**
   * One game for cfb-ui.
   *   ix     FanScore.index(data)
   *   g      a game from data.json
   *   opts.p     pregame odds of the home team winning (default: FanScore.pHome)
   *   opts.pick  the team this fan should pull for, tagged "pick" (or "you", with opts.mine)
   *   opts.links team names link to their pages: a team a fan can pick to its week (#UTAH), any
   *              other to its season (#BOIS/season)
   */
  function gameOf(ix, g, opts) {
    const o = opts || {};
    const p = o.p != null ? o.p : S.pHome(ix, g);
    const side = (key) => {
      const id = g[key], t = ix.teams.get(id) || { id };
      const score = key === "home" ? g.homeScore : g.awayScore;
      return {
        id, abbr: t.abbr || S.name(ix, id), name: S.name(ix, id), short: t.short,
        // A finished or past game shows the rank the team carried into it, not today's.
        rank: S.rankAt(ix, id, g) || undefined, record: record(ix, id, g),
        logo: t.logo, logoDark: t.logoDark, color: t.color, alt: t.alt,
        score: score == null ? undefined : score,
        winOdds: p == null ? undefined : key === "home" ? p : 1 - p,
        ball: g.state === "in" && !g.done && !!g.possession && g.possession === id,
        href: o.links && t.abbr ? "#" + encodeURIComponent(t.abbr) + (t.pickable ? "" : "/season") : undefined,
        badge: o.pick === id ? (o.mine ? "you" : "pick") : undefined,
      };
    };
    return {
      id: String(g.id), date: g.date, timeValid: g.timeValid !== false,
      state: g.done || g.canceled ? "post" : g.state === "in" ? "in" : "pre",
      canceled: !!g.canceled, status: g.status || undefined, tv: g.tv || undefined, line: g.spread || undefined,
      neutral: !!g.neutral,
      winner: g.done && !g.canceled && g.winner ? (g.winner === g.home ? "home" : "away") : null,
      away: side("away"), home: side("home"),
      wp: g.wp || undefined,
    };
  }

  const api = { gameOf };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FanCards = api;
})(typeof self !== "undefined" ? self : this);
