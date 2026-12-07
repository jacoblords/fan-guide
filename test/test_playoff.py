"""The playoff in data.json: the committee's seeds, its games from the postseason scoreboard, and
their ids for the live worker. Run: python3 -m unittest discover -s test"""
import os, sys, unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import fetch  # noqa: E402


def comp(tid, ha, score=None, winner=False, abbr="X"):
    return {"homeAway": ha, "score": score, "winner": winner,
            "team": {"id": tid, "abbreviation": abbr, "displayName": "TBD" if abbr == "TBD" else "Team " + tid}}


def event(gid, note, home, away, state="pre", completed=False):
    return {"id": gid, "date": "2026-12-19T17:00Z", "competitions": [{
        "notes": [{"headline": note}], "competitors": [home, away],
        "status": {"type": {"state": state, "completed": completed, "shortDetail": "Final" if completed else ""}},
        "venue": {"fullName": "Stadium", "address": {"city": "Provo", "state": "UT"}},
        "broadcasts": [{"names": ["ESPN"]}]}]}


class Seeds(unittest.TestCase):
    def test_reads_the_tournament_ranking(self):
        r = {"season": {"year": 2026}, "ranks": [{"current": 2, "team": {"id": "254"}}, {"current": 1, "team": {"id": "61"}},
                                                  {"current": 13, "team": {"id": "9"}}, {"current": 3, "team": {"id": "bad"}}]}
        self.assertEqual(fetch.playoff_seeds(r, 2026), [{"seed": 1, "id": "61"}, {"seed": 2, "id": "254"}])

    def test_none_before_the_announcement_or_from_another_season(self):
        self.assertEqual(fetch.playoff_seeds(None, 2026), [])
        self.assertEqual(fetch.playoff_seeds({"season": {"year": 2025}, "ranks": [{"current": 1, "team": {"id": "61"}}]}, 2026), [])


class Games(unittest.TestCase):
    def test_only_playoff_games_with_round_bowl_and_unplaced_sides(self):
        sb = {"events": [
            event("1", "College Football Playoff First Round Game", comp("-1", "home", abbr="TBD"), comp("-2", "away", abbr="TBD")),
            event("2", "College Football Playoff Quarterfinal at the Vrbo Fiesta Bowl", comp("61", "home", "24", True), comp("84", "away", "17"), "post", True),
            event("3", "Frisco Football Classic", comp("5", "home"), comp("6", "away")),
            event("4", "College Football Playoff National Championship Presented by AT&T", comp("-1", "home", abbr="TBD"), comp("-2", "away", abbr="TBD")),
        ]}
        with mock.patch.object(fetch, "get", return_value=sb):
            out = {g["id"]: g for g in fetch.fetch_playoff(2026)}
        self.assertEqual(set(out), {"1", "2", "4"}, "bowls outside the playoff are left out")
        self.assertEqual((out["1"]["round"], out["1"]["home"]["id"], out["1"]["bowl"]), (1, None, ""))
        qf = out["2"]
        self.assertEqual((qf["round"], qf["bowl"], qf["done"], qf["home"], qf["away"]["score"]),
                         (2, "Fiesta Bowl", True, {"id": "61", "score": 24, "winner": True}, 17))
        self.assertEqual((qf["venue"], qf["city"], qf["tv"]), ("Stadium", "Provo, UT", "ESPN"))
        self.assertEqual((out["4"]["round"], out["4"]["bowl"]), (4, "National Championship"))

    def test_bowls_with_both_teams_placed(self):
        sb = {"events": [
            event("5", "Bad Boy Mowers Pinstripe Bowl", comp("127", "home"), comp("103", "away")),
            event("6", "Myrtle Beach Bowl", comp("-1", "home", abbr="TBD"), comp("9", "away")),
            event("7", "College Football Playoff First Round Game", comp("-1", "home", abbr="TBD"), comp("-2", "away", abbr="TBD")),
        ]}
        with mock.patch.object(fetch, "get", return_value=sb):
            post = fetch.fetch_postseason(2026)
        self.assertEqual([b["id"] for b in post["bowls"]], ["5"], "a bowl waits until both teams are placed")
        self.assertEqual((post["bowls"][0]["name"], post["bowls"][0]["home"]["id"]), ("Bad Boy Mowers Pinstripe Bowl", "127"))
        self.assertEqual([g["id"] for g in post["games"]], ["7"])
        b = post["bowls"][0]
        self.assertEqual((b["venue"], b["city"], b["tv"], b["possession"]), ("Stadium", "Provo, UT", "ESPN", None),
                         "a bowl carries its site, like a playoff game")


class LiveIds(unittest.TestCase):
    def test_placed_playoff_games_not_over_go_to_the_worker(self):
        data = {"week": 15, "games": [], "playoff": {"games": [
            {"id": "11", "done": False, "home": {"id": "61"}, "away": {"id": "84"}},
            {"id": "12", "done": False, "home": {"id": None}, "away": {"id": None}},
            {"id": "13", "done": True, "home": {"id": "1"}, "away": {"id": "2"}}]}}
        self.assertEqual(fetch.live_ids(data), {"fbs": ["11"]})

    def test_placed_bowls_not_over_go_to_the_worker_too(self):
        data = {"week": 15, "games": [], "playoff": {"games": [], "bowls": [
            {"id": "21", "done": False, "home": {"id": "127"}, "away": {"id": "103"}},
            {"id": "22", "done": True, "home": {"id": "5"}, "away": {"id": "6"}}]}}
        self.assertEqual(fetch.live_ids(data), {"fbs": ["21"]})

    def test_data_without_a_playoff_still_works(self):
        self.assertEqual(fetch.live_ids({"week": 3, "games": []}), {"fbs": []})


if __name__ == "__main__":
    unittest.main()
