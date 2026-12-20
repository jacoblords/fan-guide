"""Past weeks' charts (fetch.py --charts-from): carried over from the site, the week that just
ended added from the previous data.json, filled in from ESPN once, and never published with a
week missing. Run: python3 -m unittest discover -s test"""
import json, os, sys, tempfile, unittest, urllib.error
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import fetch  # noqa: E402

WP = lambda n, final=True: {"pts": [[0, 500], [n, 900]], "sc": [[0, 0, 0]], "final": final}


def game(gid, week, done=True, wp=None, canceled=False):
    g = {"id": gid, "week": week, "done": done, "canceled": canceled}
    if wp:
        g["wp"] = wp
    return g


class PastCharts(unittest.TestCase):
    def test_carries_published_and_adds_the_week_that_just_ended(self):
        data = {"week": 14, "games": [game("a", 12), game("b", 13), game("c", 14, done=False)]}
        prev = {"week": 13, "games": [game("b", 13, wp=WP(3600)), game("x", 13, wp=WP(900, final=False))]}
        out = fetch.past_charts(data, prev, {12: {"a": WP(3600)}})
        self.assertEqual(set(out), {12, 13})
        self.assertEqual(set(out[13]), {"b"}, "only finished games' charts")
        self.assertIn("a", out[12])

    def test_this_weeks_games_stay_in_data_json(self):
        data = {"week": 13, "games": []}
        prev = {"week": 13, "games": [game("b", 13, wp=WP(3600))]}
        self.assertEqual(fetch.past_charts(data, prev, {}), {})


class WriteCharts(unittest.TestCase):
    def run_it(self, data, prev, get, winprob=lambda gid: (gid, None)):
        with tempfile.TemporaryDirectory() as d:
            paths = {k: os.path.join(d, k + ".json") for k in ("data", "prev")}
            json.dump(data, open(paths["data"], "w"))
            json.dump(prev, open(paths["prev"], "w"))
            args = mock.Mock(charts_from=paths["data"], prev=paths["prev"], published="https://site.example", out=os.path.join(d, "charts"))
            with mock.patch.object(fetch, "get", get), mock.patch.object(fetch, "fetch_winprob", winprob):
                fetch.write_charts(args)
            return {int(f[:-5]): json.load(open(os.path.join(args.out, f))) for f in os.listdir(args.out)}

    def test_missing_weeks_filled_from_espn_once_then_carried(self):
        data = {"week": 3, "games": [game("a", 1), game("b", 2), game("z", 2, canceled=True)]}
        asked = []

        def get(url):
            if url.endswith("/1.json"):
                raise urllib.error.HTTPError(url, 404, "nf", {}, None)
            return {"b": WP(3600)}

        def winprob(gid):
            asked.append(gid)
            return gid, WP(3700)
        files = self.run_it(data, {}, get, winprob)
        self.assertEqual(asked, ["a"], "only the week with no file, only finished games")
        self.assertEqual(set(files), {1, 2})
        self.assertIn("b", files[2])

    def test_a_week_espn_gave_nothing_for_is_asked_again_next_run(self):
        data = {"week": 3, "games": [game("a", 1), game("b", 2)]}

        def get(url):
            raise urllib.error.HTTPError(url, 404, "nf", {}, None)
        files = self.run_it(data, {}, get, lambda gid: (gid, WP(3600) if gid == "b" else None))
        self.assertEqual(set(files), {2}, "week 1 got nothing back: no file, so it's retried")

    def test_any_other_failure_stops_the_deploy(self):
        def get(url):
            raise urllib.error.HTTPError(url, 503, "down", {}, None)
        with self.assertRaises(urllib.error.HTTPError):
            self.run_it({"week": 3, "games": []}, {}, get)


def play(pid, period, clock="0:00"):
    return {"id": pid, "period": {"number": period}, "clock": {"displayValue": clock}}


class OvertimeTiming(unittest.TestCase):
    """College overtime has no clock: each period's plays are spaced across its two minutes in
    order, not stacked on one instant (which drew a 2OT game's chart as vertical lines)."""

    def test_each_ot_period_spreads_its_plays_in_order(self):
        plays = [play("q4", 4, "0:30"), *(play(f"a{k}", 5) for k in range(3)), *(play(f"b{k}", 6) for k in range(3))]
        t = fetch.play_times(plays)
        self.assertEqual(t["q4"], 3570)
        self.assertEqual([t[f"a{k}"] for k in range(3)], [3630, 3660, 3690])
        self.assertEqual([t[f"b{k}"] for k in range(3)], [3750, 3780, 3810])

    def test_scoring_plays_use_the_same_times(self):
        t = {"a1": 3660, "b2": 3810}
        sc = fetch.score_track([{"id": "a1", "period": {"number": 5}, "awayScore": 7, "homeScore": 0},
                                {"id": "b2", "period": {"number": 6}, "awayScore": 7, "homeScore": 8}], t)
        self.assertEqual(sc, [[0, 0, 0], [3660, 7, 0], [3810, 7, 8]])


if __name__ == "__main__":
    unittest.main()
