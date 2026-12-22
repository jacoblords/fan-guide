#!/usr/bin/env python3
"""Refits the odds estimate (ODDS in score.js) to ESPN's own predictions for a season.

ESPN's matchup predictor gives each game's projected margin with both teams' FPI that day, so what
it adds for the site, rest and travel can be read off by least squares. About 950 ESPN calls.
Usage: python3 tools/fit_espn.py [data.json]   (a data.json from a current fetch.py run)
"""
import datetime as dt
import json
import math
import os
import sys
from statistics import NormalDist, median

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from fetch import CORE, get, pmap  # noqa: E402

CAPS = range(12, 23)


def kmiles(a, b):
    r = math.pi / 180
    s = lambda x: math.sin(x * r / 2) ** 2
    return 7.9176 * math.asin(math.sqrt(s(b[0] - a[0]) + math.cos(a[0] * r) * math.cos(b[0] * r) * s(b[1] - a[1])))


def ols(X, y):
    n = len(X[0])
    A = [[sum(r[i] * r[j] for r in X) for j in range(n)] + [sum(r[i] * v for r, v in zip(X, y))] for i in range(n)]
    for i in range(n):
        p = max(range(i, n), key=lambda q: abs(A[q][i]))
        A[i], A[p] = A[p], A[i]
        for q in range(n):
            if q != i:
                k = A[q][i] / A[i][i]
                A[q] = [u - k * w for u, w in zip(A[q], A[i])]
    return [A[i][n] / A[i][i] for i in range(n)]


def fit(X, y):
    """Least squares, then again without the few games it misses badly (a wrong venue, say)."""
    b = ols(X, y)
    err = lambda r, v: abs(v - sum(c * x for c, x in zip(b, r)))
    keep = [(r, v) for r, v in zip(X, y) if err(r, v) < 0.4]
    b = ols([r for r, _ in keep], [v for _, v in keep])
    e = [err(r, v) for r, v in zip(X, y)]
    return b, e


def prediction(g):
    try:
        p = get(f"{CORE}/events/{g['id']}/competitions/{g['id']}/predictor")
        h, a = ({s["name"]: s.get("value") for s in p[k]["statistics"]} for k in ("homeTeam", "awayTeam"))
        return {**g, "p": h["gameProjection"] / 100, "margin": h["teamPredPtDiff"], "hfa": h["teamPctHfa"],
                "gap": a["oppSeasonStrengthRating"] - h["oppSeasonStrengthRating"]}
    except Exception:  # noqa: BLE001 - no prediction for this one
        return None


def main():
    with open(sys.argv[1] if len(sys.argv) > 1 else "data.json") as f:
        d = json.load(f)
    loc = {t["id"]: t.get("loc") for t in d["teams"] if t.get("conf") in d["confs"]}
    games = [{**g, "post": False} for g in d["games"] if not g["canceled"]]
    games += [{**g, "home": g["home"]["id"], "away": g["away"]["id"], "post": True, "neutral": g.get("round") != 1}
              for g in d["playoff"]["games"] + d["playoff"]["bowls"] if g["home"]["id"] and g["away"]["id"]]
    last, rows = {}, []
    for g in sorted(games, key=lambda g: g["date"]):
        t = dt.datetime.fromisoformat(g["date"].replace("Z", "+00:00"))
        g["rest"] = [(t - last[k]).total_seconds() / 86400 if k in last else None for k in (g["home"], g["away"])]
        last[g["home"]] = last[g["away"]] = t
        site = g.get("loc") if g["neutral"] else loc.get(g["home"])
        if site and loc.get(g["home"]) and loc.get(g["away"]) and None not in g["rest"]:
            g["miles"] = kmiles(loc[g["away"]], site) - kmiles(loc[g["home"]], site)
            rows.append(g)
    rows = [g for g in pmap(prediction, rows) if g]
    if not rows:
        sys.exit("no games to fit: is this a current data.json, with loc on its teams?")
    for post in (False, True):
        q = [g for g in rows if g["post"] == post]
        if len(q) < 20:
            continue
        best = None
        for cap in CAPS:
            X = [[g["gap"], g["hfa"], min(g["rest"][0], cap) - min(g["rest"][1], cap), g["miles"]] for g in q]
            b, e = fit(X, [g["margin"] for g in q])
            score = sum(min(x, 1) ** 2 for x in e)
            if best is None or score < best[0]:
                best = (score, cap, b, e)
        _, cap, b, e = best
        print(f"{'postseason' if post else 'regular season'}: {len(q)} games, typical miss {median(e):.3f} points")
        print("  gap %.3f  home %.2f  rest %.4f  miles %.3f" % tuple(b), f" restCap {cap}")
    N = NormalDist()
    z = [(g["margin"] ** 2, g["margin"] / N.inv_cdf(g["p"])) for g in rows if 0.02 < g["p"] < 0.98 and abs(g["margin"]) > 2]
    sd, grow = ols([[1, m] for m, _ in z], [s for _, s in z])
    print(f"margin to odds: sd {sd:.2f}  sdGrow {grow:.4f}")


if __name__ == "__main__":
    main()
