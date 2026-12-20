"""Each team's season leaders for its season page, from the scoreboard entry of its next game.
Run: python3 -m unittest discover -s test"""
import os, sys, unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import fetch  # noqa: E402


def lead(name, line, cat="passingLeader"):
    return {"name": cat, "leaders": [{"displayValue": line, "athlete": {"displayName": name, "position": {"abbreviation": "QB"}}}]}


def event(gid, date, state, *teams):
    return {"id": gid, "date": date, "competitions": [{
        "status": {"type": {"state": state}},
        "competitors": [{"team": {"id": tid}, "leaders": ls} for tid, ls in teams]}]}


class SeasonLeaders(unittest.TestCase):
    def test_takes_the_next_game_not_yet_started(self):
        evs = [
            event("1", "2026-11-01T17:00Z", "post", ("254", [lead("Game Only", "20/30, 250 YDS")])),
            event("3", "2026-11-15T17:00Z", "pre", ("254", [lead("Later", "x")])),
            event("2", "2026-11-08T17:00Z", "pre", ("254", [lead("Next", "180/270, 2100 YDS, 18 TD")]), ("bad", [lead("TBD", "y")])),
        ]
        got = fetch.season_leaders(evs)
        self.assertEqual(list(got), ["254"])
        self.assertEqual(got["254"][1], [{"cat": "Passing", "name": "Next", "pos": "QB", "line": "180/270, 2100 YDS, 18 TD"}])

    def test_skips_other_categories(self):
        evs = [event("1", "2026-11-08T17:00Z", "pre", ("254", [lead("Kicker", "9 FG", cat="kickingLeader")]))]
        self.assertEqual(fetch.season_leaders(evs), {})

    def test_pick_prefers_the_earliest_and_keeps_teams_done_playing(self):
        a = {"254": ("2026-12-20T17:00Z", [{"name": "Bowl week"}])}
        b = {"254": ("2026-11-29T17:00Z", [{"name": "Rivalry week"}])}
        prev = {"254": [{"name": "Old"}], "61": [{"name": "Season over"}]}
        self.assertEqual(fetch.pick_leaders([a, b], prev), {"254": [{"name": "Rivalry week"}], "61": [{"name": "Season over"}]})


if __name__ == "__main__":
    unittest.main()
