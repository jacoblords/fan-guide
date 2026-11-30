"""fetch.py --logos-for: the site's logos written from cfb-kit's cfb_logos, data.json pointed at
them, and the deploy stopped when too many fail. Needs the cfb-kit submodule. No network."""
import json, os, sys, tempfile, unittest, urllib.error
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import fetch  # noqa: E402

PNG = lambda tag: b"\x89PNG\r\n\x1a\n" + tag.encode()


class Logos(unittest.TestCase):
    def build(self, get, teams=("1", "2"), confs=("4", "151")):
        self.tmp = tempfile.TemporaryDirectory()
        d = self.tmp.name
        data = {"teams": [{"id": t, "logo": f"https://a.espncdn.com/x/{t}.png", "logoDark": None} for t in teams],
                "confs": {c: {"name": c} for c in confs}, "games": []}
        os.makedirs(os.path.join(d, "site"))
        for p in ("data.json", "site/data.json"):
            with open(os.path.join(d, p), "w") as f:
                json.dump(data, f)
        args = mock.Mock(logos_for=os.path.join(d, "data.json"), published="https://site.example", out=os.path.join(d, "site"))
        with mock.patch.object(fetch, "get", get):
            fetch.write_logos(args)
        with open(os.path.join(d, "site", "data.json")) as f:
            return json.load(f), os.path.join(d, "site")

    def tearDown(self):
        self.tmp.cleanup()

    def test_every_logo_served_from_the_site_and_none_from_espn(self):
        def get(url, raw=False):
            if url.endswith("/logos/all.json"):
                raise urllib.error.HTTPError(url, 404, "nf", {}, None)  # first deploy
            if "500-dark/2.png" in url:
                raise urllib.error.HTTPError(url, 404, "nf", {}, None)  # ESPN has no dark logo for team 2
            return PNG(url)
        site, root = self.build(get)
        for t in site["teams"]:
            self.assertRegex(t["logo"], r"^logos/[0-9a-f]{16}\.png$")
            self.assertTrue(os.path.exists(os.path.join(root, t["logo"])))
        self.assertEqual(site["teams"][1]["logoDark"], site["teams"][1]["logo"], "no dark logo: the light one")
        self.assertEqual(set(site["confLogos"]), {"4", "151"})
        self.assertNotIn("espncdn", json.dumps(site))
        self.assertTrue(os.path.exists(os.path.join(root, "logos", "all.json")))

    def test_too_many_failures_stop_the_deploy(self):
        def get(url, raw=False):
            raise urllib.error.HTTPError(url, 503 if "teamlogos" in url else 404, "x", {}, None)
        with self.assertRaises(SystemExit):
            self.build(get)


if __name__ == "__main__":
    unittest.main()
