#!/usr/bin/env python3
"""Builds data.json for the fan guide: every FBS game this season, ESPN's win odds for this
week's and next week's games, the latest rankings and FPI, and Title Paths' conference-race
odds (how each remaining conference game moves every team's title-game odds).

Visitors never call ESPN; this runs on a schedule and the page reads the file it writes.
Usage: python3 fetch.py [--out data.json] [--season 2026] [--now 2026-11-18T12:00Z]
"""
import argparse
import bisect
import datetime as dt
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

SITE = "https://site.api.espn.com/apis/site/v2/sports/football/college-football"
CORE = "https://sports.core.api.espn.com/v2/sports/football/leagues/college-football"
TITLE_PATHS = "https://titlepaths.com/"
UA = "fan-guide (github actions; hourly-ish)"

# ESPN conference ids, with whether each is Power 4 (it weighs how much a league's results
# against other leagues reflect on yours).
CONFS = {
    "1": ("ACC", True), "4": ("Big 12", True), "5": ("Big Ten", True), "8": ("SEC", True),
    "9": ("Pac-12", False), "151": ("American", False), "12": ("Conference USA", False),
    "15": ("MAC", False), "17": ("Mountain West", False), "37": ("Sun Belt", False),
    "18": ("FBS Independents", False),
}
NOTRE_DAME = "87"
# The leagues whose fans can pick their team: the Power 4, plus the Pac-12, which Title Paths
# covers too. And Notre Dame.
PICKABLE = {"1", "4", "5", "8", "9"}


def pickable(t):
    return (t.get("conf") or "") in PICKABLE or t["id"] == NOTRE_DAME
# Title Paths' leagues: page-data path and the ESPN conference id it covers.
TP_LEAGUES = {"big12": ("", "4"), "sec": ("sec/", "8"), "acc": ("acc/", "1"),
              "big10": ("big10/", "5"), "pac12": ("pac12/", "9")}

calls = 0


def get(url, raw=False):
    """Polite GET: identifies itself, retries 429/5xx with backoff. JSON, or raw bytes."""
    global calls
    for attempt in range(4):
        calls += 1
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                body = r.read()
                return body if raw else json.loads(body)
        except urllib.error.HTTPError as e:
            if e.code not in (429, 500, 502, 503, 504) or attempt == 3:
                raise
            wait = int(e.headers.get("Retry-After") or 0) or 2 ** attempt * 5
        except urllib.error.URLError:
            if attempt == 3:
                raise
            wait = 2 ** attempt * 5
        time.sleep(wait)


def pmap(fn, items, workers=4):
    with ThreadPoolExecutor(workers) as ex:
        return list(ex.map(fn, items))


def iso(t):
    return t.strftime("%Y-%m-%dT%H:%MZ")


def parse(s):
    s = s.replace("Z", "+00:00")
    if len(s) == 22:  # 2026-11-14T17:00+00:00
        s = s[:16] + ":00" + s[16:]
    return dt.datetime.fromisoformat(s)


def hexcolor(v, default):
    v = (v or "").strip().lstrip("#")
    ok = 3 <= len(v) <= 8 and all(c in "0123456789abcdefABCDEF" for c in v)
    return "#" + (v if ok else default)


def fetch_calendar(season):
    d = get(f"{SITE}/scoreboard?groups=80&seasontype=2&week=1&dates={season}&limit=1")
    reg = [c for c in d["leagues"][0]["calendar"] if str(c.get("value")) == "2"][0]
    return [{"week": int(e["value"]), "start": e["startDate"], "end": e["endDate"]} for e in reg["entries"]]


def current_week(calendar, now):
    for c in calendar:
        if parse(c["start"]) <= now <= parse(c["end"]):
            return c["week"]
    future = [c["week"] for c in calendar if parse(c["start"]) > now]
    return future[0] if future else calendar[-1]["week"]


def fetch_week(season, week, teams):
    """Every game with an FBS team that week. Fills `teams` with what the scoreboard says about
    each team (name, colors, logo, conference, poll rank)."""
    d = get(f"{SITE}/scoreboard?groups=80&seasontype=2&week={week}&dates={season}&limit=300")
    out, titles = [], []
    leaders = season_leaders(d.get("events", []))
    for e in d.get("events", []):
        c = e["competitions"][0]
        notes = " ".join(n.get("headline", "") for n in c.get("notes") or [])
        comp = {x["homeAway"]: x for x in c["competitors"]}
        h, a = comp.get("home"), comp.get("away")
        if not h or not a:
            continue
        title = title_conf(c, notes, h, a)
        if title:
            titles.append(read_title(e, c, week, title, notes, h, a))
            if titles[-1]["tbd"]:
                continue  # its teams aren't known yet: on the title weekend page only
        if not h["team"].get("conferenceId") and not a["team"].get("conferenceId"):
            continue  # TBD placeholders (e.g. Pac-12 flex games not yet paired)
        if h["team"].get("abbreviation") == "TBD" or a["team"].get("abbreviation") == "TBD":
            continue
        for x in (h, a):
            t = x["team"]
            teams.setdefault(t["id"], {
                "id": t["id"], "abbr": t.get("abbreviation"), "name": t.get("displayName"),
                "short": t.get("shortDisplayName") or t.get("location"), "school": t.get("location"),
                "color": hexcolor(t.get("color"), "666666"), "alt": hexcolor(t.get("alternateColor"), "999999"),
                "logo": t.get("logo"), "logoDark": t.get("logoDark") or t.get("logo"),
                "conf": t.get("conferenceId"),
            })
        stype = c["status"]["type"]
        done = bool(stype.get("completed"))
        canceled = stype.get("name") in ("STATUS_CANCELED", "STATUS_FORFEIT") and not done
        winner = None
        if done:
            winner = h["team"]["id"] if h.get("winner") else a["team"]["id"] if a.get("winner") else None
        state = stype.get("state")  # "pre", "in" or "post"
        sc = lambda x: int(float(x["score"])) if (done or state == "in") and x.get("score") not in (None, "") else None
        odds = (c.get("odds") or [{}])[0] or {}
        tv = c.get("broadcast") or ", ".join(dict.fromkeys(
            n for b in c.get("broadcasts") or [] for n in b.get("names") or []))
        out.append({
            "id": e["id"], "week": week, "date": e["date"],
            "home": h["team"]["id"], "away": a["team"]["id"],
            "neutral": bool(c.get("neutralSite")), "conf": bool(c.get("conferenceCompetition")),
            "done": done or canceled, "canceled": canceled, "winner": winner,
            "homeScore": sc(h), "awayScore": sc(a),
            "timeValid": c.get("timeValid", True) is not False,
            "tv": tv or None, "spread": odds.get("details") or None,
            "status": stype.get("shortDetail") if state == "in" else None,
            "state": state, "period": c["status"].get("period") if state == "in" else None,
            "clock": c["status"].get("displayClock") if state == "in" else None,
            # the team with the ball while it's on (ESPN names none between a score and the kickoff)
            "possession": possession(c) if state == "in" else None,
            "note": notes or None,
            **({"city": site_city(c)} if c.get("neutralSite") else {}),
            **({"title": title} if title else {}),
        })
    return out, titles, leaders


def add_places(teams, games):
    """Each team's home (`loc`) and each neutral-site game's (`city` as ESPN writes it), as
    [lat, lon] from places.json, for the travel in the page's odds estimate."""
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "places.json")) as f:
        places = json.load(f)
    for tid, t in teams.items():
        if places["teams"].get(tid):
            t["loc"] = places["teams"][tid]
    for g in games:
        if g.get("city") in places["cities"]:
            g["loc"] = places["cities"][g["city"]]


def possession(c):
    """The id of the team with the ball in a game under way, from the scoreboard's situation."""
    v = str((c.get("situation") or {}).get("possession") or "")
    return v if re.fullmatch(r"\d{1,12}", v) else None


def title_conf(c, notes, h, a):
    """The ESPN conference id of the league whose championship this is, or None. ESPN doesn't
    type these games, so it's the league name in the note ("Edward Jones Big 12 Championship"),
    longest names first, else the two teams' shared conference."""
    if (c.get("type") or {}).get("type") != "conference-championship" and "Championship" not in notes:
        return None
    for cid, (nm, _) in sorted(CONFS.items(), key=lambda kv: -len(kv[1][0])):
        if cid != "18" and re.search(rf"(^|\W){re.escape(nm)}(\W|$)", notes):
            return cid
    confs = {x["team"].get("conferenceId") for x in (h, a)} - {None}
    return confs.pop() if len(confs) == 1 and confs <= set(CONFS) - {"18"} else None


# ESPN's season leaders on a title game's scoreboard entry, per team: shown as players to watch.
LEADERS = {"passingLeader": "Passing", "rushingLeader": "Rushing", "receivingLeader": "Receiving"}


def read_leaders(x):
    """One competitor's leaders on a scoreboard entry: [{cat, name, pos, line}] for passing,
    rushing and receiving. Before kickoff they are the season's leaders; after it, the game's."""
    rows = []
    for cat in x.get("leaders") or []:
        if cat.get("name") not in LEADERS or not cat.get("leaders"):
            continue
        top = cat["leaders"][0]
        ath = top.get("athlete") or {}
        rows.append({"cat": LEADERS[cat["name"]], "name": ath.get("displayName") or ath.get("fullName"),
                     "pos": (ath.get("position") or {}).get("abbreviation"), "line": top.get("displayValue")})
    return rows


def season_leaders(events):
    """Each team's season leaders, from the scoreboard entry of its next game not yet started (the
    only entries that carry season numbers rather than one game's): {team id: (date, rows)}."""
    out = {}
    for e in events:
        c = (e.get("competitions") or [{}])[0]
        if ((c.get("status") or {}).get("type") or {}).get("state") != "pre":
            continue
        for x in c.get("competitors") or []:
            tid = str((x.get("team") or {}).get("id") or "")
            rows = read_leaders(x)
            if re.fullmatch(r"\d{1,12}", tid) and rows and (tid not in out or e["date"] < out[tid][0]):
                out[tid] = (e["date"], rows)
    return out


def pick_leaders(found, prev):
    """The page's `leaders`: each team's from its next game (found: [season_leaders(...)]), else the
    last ones published (a team whose season is over keeps its final numbers)."""
    best = {}
    for part in found:
        for tid, (date, rows) in part.items():
            if tid not in best or date < best[tid][0]:
                best[tid] = (date, rows)
    return {**{k: v for k, v in (prev or {}).items() if isinstance(v, list)}, **{k: v[1] for k, v in best.items()}}


def site_city(c):
    """Where a game is played: "Glendale, AZ", or just the city abroad."""
    addr = (c.get("venue") or {}).get("address") or {}
    return ", ".join(x for x in (addr.get("city"), addr.get("state")) if x) or None


def read_title(e, c, week, conf, notes, h, a):
    """A conference championship game as the title weekend page shows it, set or not. ESPN's
    placeholder for a team not yet known has a negative id ("TBD", or the slot's description)."""
    known = lambda x: bool(re.fullmatch(r"\d{1,12}", str(x["team"].get("id") or "")))
    venue = c.get("venue") or {}
    addr = venue.get("address") or {}
    leaders = {}
    for x in (h, a):
        rows = read_leaders(x) if known(x) else []
        if rows:
            leaders[x["team"]["id"]] = rows
    tv = c.get("broadcast") or ", ".join(dict.fromkeys(n for b in c.get("broadcasts") or [] for n in b.get("names") or []))
    return {
        "id": e["id"], "week": week, "date": e["date"], "conf": conf,
        "name": next((n["headline"] for n in c.get("notes") or [] if n.get("headline")), None) or notes or None,
        "home": h["team"]["id"] if known(h) else None, "away": a["team"]["id"] if known(a) else None,
        "tbd": not (known(h) and known(a)),
        "timeValid": c.get("timeValid", True) is not False, "tv": tv or None,
        "venue": venue.get("fullName"), "city": ", ".join(x for x in (addr.get("city"), addr.get("state")) if x) or None,
        "leaders": leaders,
    }


def fetch_prediction(gid):
    try:
        p = get(f"{CORE}/events/{gid}/competitions/{gid}/predictor")
        stats = {s["name"]: s.get("value") for s in p["homeTeam"]["statistics"]}
        v = stats.get("gameProjection")
        return gid, (round(v / 100.0, 4) if v is not None else None)
    except Exception as e:  # noqa: BLE001 - one missing prediction shouldn't stop the run
        print(f"  prediction {gid} unavailable: {e}", file=sys.stderr)
        return gid, None


WP_POINTS = 120  # win-probability points kept per game: plenty for a 300px chart


OT_SECONDS = 120  # the chart's width for one overtime period, which has no clock in college


def play_seconds(play):
    """Game time at a play, in seconds from kickoff: 15-minute quarters, then OT_SECONDS for each
    overtime period. With no clock to go by, an overtime play is put at its period's start;
    play_times spreads a period's plays across it."""
    period = ((play.get("period") or {}).get("number")) or 1
    if period > 4:
        return 3600 + (period - 5) * OT_SECONDS
    m, _, sec = ((play.get("clock") or {}).get("displayValue") or "15:00").partition(":")
    try:
        left = int(m) * 60 + int(sec or 0)
    except ValueError:
        left = 900
    return (period - 1) * 900 + max(0, 900 - left)


def play_times(plays):
    """Game time by play id for plays in game order: play_seconds, except that each overtime
    period's plays are spaced evenly across its OT_SECONDS in the order they came, rather than all
    landing on one instant (which drew each overtime as a vertical line)."""
    by_ot = {}
    for pl in plays:
        period = ((pl.get("period") or {}).get("number")) or 1
        if period > 4:
            by_ot.setdefault(period, []).append(pl)
    out = {pl.get("id"): play_seconds(pl) for pl in plays}
    for period, pls in by_ot.items():
        start = 3600 + (period - 5) * OT_SECONDS
        for k, pl in enumerate(pls):
            out[pl.get("id")] = start + round((k + 1) * OT_SECONDS / (len(pls) + 1))
    return out


def in_order(pts):
    """The points on the longest run of plays whose game time never goes back: ESPN files a play
    out of place now and then, and its odds belong to some other moment. Same as Title Paths'."""
    tails, ends, prev = [], [], []
    for i, (t, _) in enumerate(pts):
        k = bisect.bisect_right(tails, t)
        prev.append(ends[k - 1] if k else -1)
        if k == len(tails):
            tails.append(t); ends.append(i)
        else:
            tails[k], ends[k] = t, i
    keep, i = [], ends[-1] if ends else -1
    while i >= 0:
        keep.append(i); i = prev[i]
    return [pts[i] for i in reversed(keep)]


def score_track(scoring_plays, times=None):
    """The score after each scoring play: [seconds from kickoff, away, home], starting at 0-0, one
    entry per change, in game order (a play ESPN files out of place keeps the time before it).
    `times` is play_times' map, for the same game time as the chart's points."""
    times = times or {}
    sc = [[0, 0, 0]]
    for pl in scoring_plays or []:
        try:
            a, h = int(pl["awayScore"]), int(pl["homeScore"])
        except (KeyError, TypeError, ValueError):
            continue
        if [a, h] != sc[-1][1:]:
            sc.append([max(times.get(pl.get("id"), play_seconds(pl)), sc[-1][0]), a, h])
    return sc


def fetch_winprob(gid):
    """ESPN's in-game win probability for one game: up to WP_POINTS [seconds from kickoff, home
    win odds in thousandths] points, the score as it changed (`sc`, see score_track), and whether
    ESPN calls the game over."""
    try:
        d = get(f"{SITE}/summary?event={gid}")
    except Exception as e:  # noqa: BLE001 - one game's chart shouldn't stop the run
        print(f"  win probability {gid} unavailable: {e}", file=sys.stderr)
        return gid, None
    drives = d.get("drives") or {}
    plays = {}
    for dr in (drives.get("previous") or []) + ([drives["current"]] if drives.get("current") else []):
        for pl in dr.get("plays") or []:
            plays[pl.get("id")] = pl
    times = play_times(list(plays.values()))
    pts = []
    for w in d.get("winprobability") or []:
        pl = plays.get(w.get("playId"))
        if pl is None or w.get("homeWinPercentage") is None:
            continue
        pts.append([times[pl.get("id")], round(w["homeWinPercentage"] * 1000)])
    pts = in_order(pts)
    if len(pts) > WP_POINTS:
        keep = sorted({round(k * (len(pts) - 1) / (WP_POINTS - 1)) for k in range(WP_POINTS)})
        pts = [pts[k] for k in keep]
    comp = ((d.get("header") or {}).get("competitions") or [{}])[0]
    stype = (comp.get("status") or {}).get("type") or {}
    return gid, {"pts": pts, "sc": score_track(d.get("scoringPlays"), times), "final": bool(stype.get("completed"))}


def fetch_fpi(season):
    """ESPN's power index: FPI, and the rank of its résumé measure ("accomplishment", which
    ESPN publishes as Strength of Record), by team id."""
    pi = get(f"{CORE}/seasons/{season}/powerindex?limit=300")
    fpi, sor = {}, {}
    for it in pi["items"]:
        tid = it["team"]["$ref"].split("/teams/")[1].split("?")[0]
        p = {x["name"]: x.get("value") for x in it["predictives"]}
        if p.get("fpi") is not None:
            fpi[tid] = round(p["fpi"], 2)
        if p.get("accomplishmentrank") is not None:
            sor[tid] = int(p["accomplishmentrank"])
    return fpi, sor


def fetch_rankings(season):
    """The CFP committee's latest Top 25 if it has started, else the AP poll; and the playoff's
    seeds once the committee has announced them (ESPN's "tournament" ranking), as
    [{"seed", "id"}]."""
    d = get(f"{SITE}/rankings?season={season}")
    by = {r.get("type"): r for r in d.get("rankings") or []}
    seeds = playoff_seeds(by.get("tournament"), season)
    for kind, label in (("cfp", "CFP"), ("ap", "AP")):
        r = by.get(kind)
        if r and r.get("ranks"):
            return {"poll": label, "date": r.get("date"), "seeds": seeds,
                    "ranks": {x["team"]["id"]: int(x["current"]) for x in r["ranks"]
                              if str(x.get("current", "")).isdigit()}}
    return {"poll": None, "date": None, "ranks": {}, "seeds": seeds}


def playoff_seeds(r, season):
    """The committee's seeds from ESPN's "College Football Playoff Seedings" ranking: [{seed, id}],
    seed order, one per seed; [] before they're announced (or for another season's)."""
    if not r or ((r.get("season") or {}).get("year") not in (None, season)):
        return []
    out = {}
    for x in r.get("ranks") or []:
        tid, seed = str((x.get("team") or {}).get("id") or ""), x.get("current")
        if isinstance(seed, int) and 1 <= seed <= 12 and re.fullmatch(r"\d{1,12}", tid) and seed not in out:
            out[seed] = tid
    return [{"seed": k, "id": v} for k, v in sorted(out.items())]


CFP_ROUNDS = ((r"national championship", 4), (r"semifinal", 3), (r"quarterfinal", 2), (r"first round", 1))
CFP_BOWL = re.compile(r"(Rose|Sugar|Orange|Cotton|Peach|Fiesta) Bowl", re.I)


def fetch_playoff(season):
    """The College Football Playoff's games: see fetch_postseason."""
    return fetch_postseason(season)["games"]


def fetch_postseason(season):
    """The postseason scoreboard: {"games": the College Football Playoff's games, each with its
    round (1 first round to 4 the final), bowl and site, a side ESPN hasn't placed yet {"id":
    None}; "bowls": the other bowl games with both teams placed, so a team out of the playoff
    can see its own}. The page's shapes: see parsePlayoffGames and parseBowl in index.html."""
    d = get(f"{SITE}/scoreboard?groups=80&seasontype=3&dates={season}&limit=300")
    out, bowls = [], []
    leaders = season_leaders(d.get("events") or [])
    for e in d.get("events") or []:
        c = (e.get("competitions") or [{}])[0]
        note = " ".join(n.get("headline", "") for n in c.get("notes") or [])
        if not re.fullmatch(r"\d{1,12}", str(e.get("id"))):
            continue
        if not re.search(r"college football playoff", note, re.I):
            b = read_bowl(e, c, note)
            if b:
                bowls.append(b)
            continue
        rnd = next((n for pat, n in CFP_ROUNDS if re.search(pat, note, re.I)), None)
        if not rnd:
            continue
        stype = (c.get("status") or {}).get("type") or {}
        state, done = stype.get("state"), bool(stype.get("completed"))

        def side(ha):
            x = next((k for k in c.get("competitors") or [] if k.get("homeAway") == ha), {})
            t = x.get("team") or {}
            tid = str(t.get("id") or "")
            real = bool(re.fullmatch(r"\d{1,12}", tid)) and t.get("abbreviation") != "TBD" and not str(t.get("displayName", "")).startswith("TBD")
            score = x.get("score")
            return {"id": tid if real else None,
                    "score": int(float(score)) if real and (done or state == "in") and score not in (None, "") else None,
                    "winner": bool(real and done and x.get("winner"))}

        venue = c.get("venue") or {}
        addr = venue.get("address") or {}
        tv = ", ".join(dict.fromkeys(n for b in c.get("broadcasts") or [] for n in b.get("names") or []))
        bowl = CFP_BOWL.search(note)
        out.append({
            "id": str(e["id"]), "round": rnd, "note": note,
            "bowl": "National Championship" if rnd == 4 else (bowl.group(0) if bowl else ""),
            "date": e["date"], "timeValid": c.get("timeValid", True) is not False,
            "home": side("home"), "away": side("away"),
            "state": state if state in ("pre", "in", "post") else "pre", "done": done,
            "detail": stype.get("shortDetail") or "",
            "tv": tv, "venue": venue.get("fullName") or "",
            "city": ", ".join(v for v in (addr.get("city"), addr.get("state")) if v),
            "spread": ((c.get("odds") or [{}])[0] or {}).get("details") or "",
            "possession": possession(c) if state == "in" else None,
        })
    by_date = lambda g: (g["date"], g["id"])
    return {"games": sorted(out, key=by_date), "bowls": sorted(bowls, key=by_date), "leaders": leaders}


def read_bowl(e, c, note):
    """A bowl game outside the playoff, once both its teams are placed; else None."""
    stype = (c.get("status") or {}).get("type") or {}
    state, done = stype.get("state"), bool(stype.get("completed"))
    sides = {}
    for x in c.get("competitors") or []:
        t = x.get("team") or {}
        tid = str(t.get("id") or "")
        if not re.fullmatch(r"\d{1,12}", tid) or t.get("abbreviation") == "TBD":
            return None
        score = x.get("score")
        sides[x.get("homeAway")] = {"id": tid, "winner": bool(done and x.get("winner")),
                                    "score": int(float(score)) if (done or state == "in") and score not in (None, "") else None}
    if set(sides) != {"home", "away"} or not note:
        return None
    tv = ", ".join(dict.fromkeys(n for b in c.get("broadcasts") or [] for n in b.get("names") or []))
    venue = c.get("venue") or {}
    addr = venue.get("address") or {}
    return {"id": str(e["id"]), "name": note, "date": e["date"], "timeValid": c.get("timeValid", True) is not False,
            "home": sides["home"], "away": sides["away"], "state": state if state in ("pre", "in", "post") else "pre",
            "done": done, "detail": stype.get("shortDetail") or "", "tv": tv,
            "venue": venue.get("fullName") or "", "city": ", ".join(v for v in (addr.get("city"), addr.get("state")) if v),
            "spread": ((c.get("odds") or [{}])[0] or {}).get("details") or "",
            "possession": possession(c) if state == "in" else None}


def get_or_none(url):
    """get(), but None for a release ESPN hasn't published (404)."""
    try:
        return get(url)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


def tid_of(ref):
    return ref.split("/teams/")[1].split("?")[0]


POLLS = {"AP": 1, "CFP": 21}


def fetch_history(season, week, last, prev):
    """Every weekly release so far, so a finished game can show the real move it made:
      AP, CFP  [{week, date, ranks: {id: rank}}]: the Top 25 released before that week's games
      SOR      [{week, ranks: {id: [rank, games played]}}]: ESPN's snapshot after that week's
               games (it fills in as they're played; the page matches it by games played)
    Releases older than last week are taken from the previous run's data when it has them."""
    out = {}
    for kind, num in POLLS.items():
        keep = {r["week"]: r for r in prev.get(kind, []) if r["week"] < week - 1}
        def one(w):
            # Week 1's poll is the preseason one, which ESPN files under the preseason.
            d = get_or_none(f"{CORE}/seasons/{season}/types/{1 if w == 1 else 2}/weeks/{w}/rankings/{num}")
            if not d or not d.get("ranks"):
                return None
            return {"week": w, "date": d.get("date"),
                    "ranks": {tid_of(x["team"]["$ref"]): int(x["current"]) for x in d["ranks"]}}
        need = [w for w in range(1, min(week + 1, last + 1) + 1) if w not in keep]
        got = [r for r in pmap(one, need) if r]
        out[kind] = sorted([*keep.values(), *got], key=lambda r: r["week"])
    keep = {r["week"]: r for r in prev.get("SOR", []) if r["week"] < week - 1}
    def snap(w):
        d = get_or_none(f"{CORE}/seasons/{season}/types/2/weeks/{w}/powerindex?limit=300")
        ranks = {}
        for it in (d or {}).get("items") or []:
            p = {x["name"]: x.get("value") for x in it["predictives"]}
            if p.get("accomplishmentrank") is not None and p.get("numwins") is not None:
                ranks[tid_of(it["team"]["$ref"])] = [int(p["accomplishmentrank"]), int(p["numwins"] + (p.get("numlosses") or 0))]
        return {"week": w, "ranks": ranks} if ranks else None
    got = [r for r in pmap(snap, [w for w in range(1, week + 1) if w not in keep]) if r]
    out["SOR"] = sorted([*keep.values(), *got], key=lambda r: r["week"])
    return out


def fetch_title_paths():
    """Title Paths' conference odds, by ESPN conference id:
    {"teams": {id: {"p": title-game odds, "first": odds of finishing first, "clinched", "eliminated"}},
     "games": {game id: {team id: [odds if home wins, odds if away wins]}},
     "moved": {game id: {team id: [odds before, odds after]}} for finished games}
    A league with no odds published (its season is over) still carries its finished games' moves."""
    out = {}
    for league, (path, conf) in TP_LEAGUES.items():
        try:
            d = get(f"{TITLE_PATHS}{path}page-data.json")
        except Exception as e:  # noqa: BLE001 - one league down shouldn't stop the run
            print(f"  title paths {league} unavailable: {e}", file=sys.stderr)
            continue
        ex = d.get("exact") or {}
        r4 = lambda v: round(v, 4) if isinstance(v, (int, float)) else None
        teams, games = {}, {}
        for t in ex.get("teams") or []:
            teams[t["id"]] = {"p": r4(t.get("p")), "first": r4(t.get("first")),
                              "clinched": bool(t.get("clinched")), "eliminated": bool(t.get("eliminated"))}
            for gid, g in zip(ex.get("gameIds") or [], t.get("games") or []):
                games.setdefault(gid, {})[t["id"]] = [r4(g.get("pH")), r4(g.get("pA"))]
        # What each finished game did to every team's title-game odds, as Title Paths recorded
        # it when the game went final: {game id: {team id: [before, after]}}.
        moved = {}
        for g in d.get("games") or []:
            m = g.get("moved")
            if isinstance(m, dict):
                ok = {tid: [r4(v[0]), r4(v[1])] for tid, v in m.items()
                      if isinstance(v, list) and len(v) == 2 and all(isinstance(x, (int, float)) for x in v)}
                if ok:
                    moved[g["id"]] = ok
        if not teams and not moved:
            continue
        out[conf] = {"league": league, "name": CONFS[conf][0], "url": f"{TITLE_PATHS}{path}",
                     "computedAt": ex.get("computedAt"), "teams": teams, "games": games, "moved": moved}
    return out


def live_url():
    """The live-scores worker the page polls during games (Title Paths' Cloudflare worker),
    from the LIVE_URL repository variable. Unset or malformed: none, and the page doesn't poll."""
    url = (os.environ.get("LIVE_URL") or "").strip().rstrip("/")
    return url if re.fullmatch(r"https://[a-z0-9][a-z0-9.-]*[a-z0-9](:\d+)?", url) else None


def live_ids(data):
    """live-ids.json for Title Paths' live-scores worker, which asks ESPN only about games some
    site lists: every FBS game this week and next that isn't over, and every placed playoff and
    bowl game that isn't over."""
    week = data["week"]
    post = (data.get("playoff") or {})
    po = [g["id"] for g in (post.get("games") or []) + (post.get("bowls") or [])
          if not g.get("done") and (g.get("home") or {}).get("id") and (g.get("away") or {}).get("id")]
    return {"fbs": sorted({g["id"] for g in data["games"]
                           if week <= g["week"] <= week + 1 and not g["done"] and not g.get("canceled")
                           and re.fullmatch(r"\d{1,12}", str(g["id"]))}
                          | {i for i in po if re.fullmatch(r"\d{1,12}", str(i))})}


def records(games):
    rec = {}
    for g in games:
        if not g["done"] or g["canceled"] or not g["winner"]:
            continue
        for tid in (g["home"], g["away"]):
            r = rec.setdefault(tid, [0, 0, 0, 0])  # wins, losses, conf wins, conf losses
            won = g["winner"] == tid
            r[0 if won else 1] += 1
            if g["conf"]:
                r[2 if won else 3] += 1
    return rec


def past_charts(data, prev, published):
    """Every finished game's win-probability chart from before this week, by week: what the site
    already publishes in charts/<week>.json (published: {week: {game id: chart}}), plus the
    previous data.json's (prev), whose week may have just ended. data.json only carries this
    week's, since the page re-reads it every minute; past weeks' load when a reader opens one."""
    week = data["week"]
    out = {w: dict(c) for w, c in published.items() if w < week}
    for g in (prev or {}).get("games") or []:
        wp = g.get("wp")
        if g.get("week", week) < week and isinstance(wp, dict) and wp.get("final") and len(wp.get("pts") or []) >= 2:
            out.setdefault(g["week"], {})[g["id"]] = wp
    return out


def fetch_published_charts(base, weeks):
    """The site's published charts/<week>.json for each week: a week with none is a 404. Any
    other failure raises, so a deploy never goes out with a week's charts missing."""
    out = {}
    for w in weeks:
        try:
            out[w] = get(f"{base.rstrip('/')}/charts/{w}.json")
        except urllib.error.HTTPError as e:
            if e.code != 404:
                raise
    return out


def write_charts(args):
    with open(args.charts_from) as f:
        data = json.load(f)
    prev = None
    if args.prev and os.path.exists(args.prev) and os.path.getsize(args.prev):
        with open(args.prev) as f:
            prev = json.load(f)
    past = range(1, data["week"])
    published = fetch_published_charts(args.published, past) if args.published else {}
    # A past week the site has no file for yet (the first run after past weeks were kept, or a
    # week whose file went missing) is filled in from ESPN once; its file, even an empty one,
    # then carries over, so ESPN isn't asked again.
    missing = [w for w in past if w not in published] if args.published else []
    if missing:
        gids = [g["id"] for g in data["games"] if g["week"] in missing and g["done"] and not g["canceled"]]
        got = dict(pmap(fetch_winprob, gids))
        by_week = {g["id"]: g["week"] for g in data["games"]}
        for w in missing:
            published[w] = {}
        for gid, wp in got.items():
            if wp and wp.get("final") and len(wp["pts"]) >= 2:
                published[by_week[gid]][gid] = wp
        # a week with finished games and no chart back at all is ESPN failing, not a week without
        # charts: leave it unwritten, so the next run asks again
        played = {w for w in missing if any(by_week[gid] == w for gid in gids)}
        for w in played:
            if not published[w]:
                del published[w]
        print(f"filled in {sum(1 for w in got.values() if w)} charts from ESPN for weeks {missing}")
    charts = past_charts(data, prev, published)
    os.makedirs(args.out, exist_ok=True)
    for w, c in sorted(charts.items()):
        with open(os.path.join(args.out, f"{w}.json"), "w") as f:
            json.dump(c, f, separators=(",", ":"))
    print(f"charts for {sum(len(c) for c in charts.values())} games in weeks {sorted(charts)} -> {args.out}")


# Logos are served from the site, not loaded from ESPN by visitors' browsers: cfb-kit's
# py/cfb_logos.py fetches each once at build time and carries them between deploys.
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "vendor", "cfb-kit", "py"))
LOGO_PX = 120  # the largest shown is the title weekend posters' 80px disk; 120 covers sharp screens
LOGO_FAIL_MAX = 0.05  # more logos than this failing to load stops the deploy


def write_logos(args):
    """The site's logos: every team's and conference's, light and dark, written to the site's
    logos/ by cfb_logos (asked of ESPN once each, then carried over in the published bundle),
    and the site's data.json pointed at them. Too many failures stop the deploy instead."""
    import cfb_logos as L
    with open(args.logos_for) as f:
        data = json.load(f)
    want = {}
    for t in data["teams"]:
        for dark in (False, True):
            want[L.team_key(t["id"], dark)] = L.espn_url(t["id"], dark=dark, size=LOGO_PX)
    confs = [c for c in data.get("confs") or {} if re.fullmatch(r"\d{1,4}", c)]
    for c in confs:
        for dark in (False, True):
            want[L.conf_key(c, dark)] = L.espn_url(c, dark=dark, kind="ncaa_conf", size=LOGO_PX)
    getb = lambda url: get(url, raw=True)
    bundle = L.load_bundle(f"{args.published.rstrip('/')}/{L.BUNDLE}", getb) if args.published else {}
    bundle, report = L.ensure(bundle, want, getb)
    print(f"logos: {len(report['fetched'])} fetched, {len(report['none'])} none on ESPN, {len(report['failed'])} failed, {len(want)} wanted")
    if len(report["failed"]) > LOGO_FAIL_MAX * len(want):
        sys.exit(f"{len(report['failed'])} of {len(want)} logos failed to load: not deploying without them")
    paths = L.write(bundle, args.out)
    site_data = os.path.join(args.out, "data.json")
    with open(site_data) as f:
        site = json.load(f)
    for t in site["teams"]:
        light, dark = paths.get(L.team_key(t["id"])), paths.get(L.team_key(t["id"], True))
        t["logo"], t["logoDark"] = light, dark or light
    site["confLogos"] = {c: {"logo": paths.get(L.conf_key(c)), "logoDark": paths.get(L.conf_key(c, True)) or paths.get(L.conf_key(c))} for c in confs}
    with open(site_data, "w") as f:
        json.dump(site, f, separators=(",", ":"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="data.json")
    ap.add_argument("--season", type=int)
    ap.add_argument("--now", help="pretend it is this UTC time (testing)")
    ap.add_argument("--prev", help="the previously published data.json, to reuse finished games' charts")
    ap.add_argument("--live-ids-from", metavar="DATA", help="only write live-ids.json (to --out) from this data.json")
    ap.add_argument("--charts-from", metavar="DATA", help="only write past weeks' charts/<week>.json (to the --out folder) for this data.json")
    ap.add_argument("--published", metavar="URL", help="with --charts-from or --logos-for: the site, whose published charts/ or logos carry over")
    ap.add_argument("--logos-for", metavar="DATA", help="only write the site's logos/ (to the --out folder) for this data.json, and point --out/data.json at them")
    args = ap.parse_args()
    if args.charts_from:
        return write_charts(args)
    if args.logos_for:
        return write_logos(args)
    if args.live_ids_from:
        with open(args.live_ids_from) as f:
            ids = live_ids(json.load(f))
        with open(args.out, "w") as f:
            json.dump(ids, f, separators=(",", ":"))
        print(f"{len(ids['fbs'])} live ids -> {args.out}")
        return
    now = parse(args.now) if args.now else dt.datetime.now(dt.timezone.utc)
    season = args.season or (now.year if now.month >= 3 else now.year - 1)

    calendar = fetch_calendar(season)
    week = current_week(calendar, now)
    last = max(c["week"] for c in calendar)
    teams = {}
    weeks = list(range(1, last + 1))  # the whole regular season, so the page can look ahead
    read = pmap(lambda w: fetch_week(season, w, teams), weeks)
    games = [g for gs, _, _ in read for g in gs]
    # Conference championships, set or not, for the title weekend page; a set one is in `games`
    # too (flagged "title"), so it counts in records and shows on every page that week.
    titles = sorted((t for _, ts, _ in read for t in ts), key=lambda t: (t["date"], t["id"]))
    found_leaders = [ls for _, _, ls in read]

    prev_games, prev_hist, prev_po, prev_bowls, prev_leaders = {}, {}, {}, {}, {}
    if args.prev:
        try:
            with open(args.prev) as f:
                prev = json.load(f)
            prev_games = {g["id"]: g for g in prev.get("games", [])}
            prev_hist = prev.get("history") or {}
            prev_leaders = prev.get("leaders") or {}
            prev_po = {g["id"]: g for g in (prev.get("playoff") or {}).get("games") or []}
            prev_bowls = {g["id"]: g for g in (prev.get("playoff") or {}).get("bowls") or []}
        except (OSError, ValueError) as e:
            print(f"  previous data unreadable: {e}", file=sys.stderr)

    # ESPN's matchup predictor for this week and next, before kickoff; later weeks use the
    # page's own estimate. Once a game starts, the pre-game odds and line it had are kept from the previous run,
    # so the page rates (and places) the game the same during and after it as before it.
    upcoming = [g for g in games if week <= g["week"] <= week + 1 and not g["done"] and g["state"] != "in"]
    preds = dict(pmap(fetch_prediction, [g["id"] for g in upcoming]))
    for g in games:
        prev = prev_games.get(g["id"]) or {}
        g["pHome"] = preds.get(g["id"]) if g["id"] in preds else prev.get("pHome")
        if not g.get("spread") and prev.get("spread"):
            g["spread"] = prev["spread"]  # ESPN drops the line at kickoff

    # Win-probability charts for this week's games under way or over. A finished game's chart is
    # taken from the previous run when it has one (with its score track), so each is fetched once
    # after the final.
    prev_wp = {gid: g["wp"] for gid, g in prev_games.items() if (g.get("wp") or {}).get("final") and "sc" in g["wp"]}
    started = [g for g in games if g["week"] == week and (g["state"] == "in" or g["done"]) and not g["canceled"]]
    need = [g["id"] for g in started if g["id"] not in prev_wp]
    wps = dict(pmap(fetch_winprob, need))
    for g in started:
        wp = prev_wp.get(g["id"]) or wps.get(g["id"])
        if wp and len(wp["pts"]) >= 2:
            g["wp"] = wp

    # The playoff and the other bowls, once the regular season's over: their games, ESPN's pre-game
    # odds for those with both teams placed (kept from the last run once they kick off, like the
    # line), and the win-probability charts of those under way or over (a finished one's fetched once).
    playoff, bowls = [], []
    if titles and week >= max(t["week"] for t in titles):  # from title weekend on
        try:
            post = fetch_postseason(season)
            playoff, bowls = post["games"], post["bowls"]
            found_leaders.append(post.get("leaders") or {})
        except Exception as e:  # noqa: BLE001 - the page reads ESPN itself too
            print(f"  playoff games unavailable: {e}", file=sys.stderr)
            playoff, bowls = list(prev_po.values()), list(prev_bowls.values())
    prev_post = {**prev_bowls, **prev_po}
    set_ = [g for g in playoff + bowls if g["home"]["id"] and g["away"]["id"]]
    po_preds = dict(pmap(fetch_prediction, [g["id"] for g in set_ if not g["done"] and g["state"] != "in"]))
    po_wp = {gid: g["wp"] for gid, g in prev_post.items() if (g.get("wp") or {}).get("final") and "sc" in g["wp"]}
    po_started = [g for g in set_ if g["state"] == "in" or g["done"]]
    po_wps = dict(pmap(fetch_winprob, [g["id"] for g in po_started if g["id"] not in po_wp]))
    for g in playoff + bowls:
        old = prev_post.get(g["id"]) or {}
        g["pHome"] = po_preds.get(g["id"]) if g["id"] in po_preds else old.get("pHome")
        if not g.get("spread") and old.get("spread"):
            g["spread"] = old["spread"]
        wp = po_wp.get(g["id"]) or po_wps.get(g["id"])
        if wp and len(wp["pts"]) >= 2:
            g["wp"] = wp

    fpi, sor = fetch_fpi(season)
    rankings = fetch_rankings(season)
    conf_odds = fetch_title_paths()
    try:
        history = fetch_history(season, week, last, prev_hist)
    except Exception as e:  # the real moves are extra; the page falls back to its estimates
        print(f"  ranking history failed, keeping the last: {e}", file=sys.stderr)
        history = prev_hist

    rec = records(games)
    for tid, t in teams.items():
        t["record"] = rec.get(tid, [0, 0, 0, 0])
        t["fpi"] = fpi.get(tid)
        t["sor"] = sor.get(tid)
        t["rank"] = rankings["ranks"].get(tid)
        t["pickable"] = pickable(t)
    add_places(teams, games + playoff + bowls)

    data = {
        "schema": 1, "season": season, "week": week, "weeks": weeks, "lastWeek": last,
        "fetchedAt": iso(now), "espnCalls": calls,
        "calendar": calendar,
        "confs": {k: {"name": v[0], "p4": v[1]} for k, v in CONFS.items()},
        "poll": {k: v for k, v in rankings.items() if k not in ("ranks", "seeds")},
        "playoff": {"seeds": rankings.get("seeds") or [], "games": playoff, "bowls": bowls},
        "teams": sorted(teams.values(), key=lambda t: t["name"] or ""),
        "games": sorted(games, key=lambda g: (g["date"], g["id"])),
        "confOdds": conf_odds,
        "titles": titles,
        "history": history,
        # ESPN's season leaders per team (passing, rushing, receiving), for its season page
        "leaders": pick_leaders(found_leaders, prev_leaders),
        "liveUrl": live_url(),
    }
    with open(args.out, "w") as f:
        json.dump(data, f, separators=(",", ":"))
    print(f"week {week}: {len(games)} games, {len(teams)} teams, {len(conf_odds)} conference races, "
          f"{calls} calls -> {args.out}")


if __name__ == "__main__":
    main()
