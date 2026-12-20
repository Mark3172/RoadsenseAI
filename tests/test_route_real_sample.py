"""Real public sample: University of Leeds area (STATS19 + OpenStreetMap)."""
import json
import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from routeplanner import core, datasets  # noqa: E402
from routeplanner.sites import site_summary  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DATA = json.loads((ROOT / "routeplanner" / "data" / "leeds_campus.json").read_text(encoding="utf-8"))


class RealSampleTests(unittest.TestCase):
    def test_provenance_and_counts(self):
        ds = DATA["dataset"]
        self.assertEqual(ds["kind"], "public_sample")
        self.assertIn("Open Government Licence", ds["licence"])
        self.assertIn("OpenStreetMap", ds["licence"])
        self.assertEqual(ds["crashes_matched"] + ds["crashes_unmatched"], ds["crashes_in_area"])
        self.assertEqual(ds["crashes_in_window"], len(DATA["history"]))
        lo, hi = ds["history_period"]["start"], ds["history_period"]["end"]
        self.assertTrue(all(lo <= h["date"] <= hi for h in DATA["history"]))

    def test_every_listed_trip_has_alternatives(self):
        trips = {(r["origin"], r["destination"]) for r in DATA["routes"]}
        self.assertGreaterEqual(len(trips), 3)
        for o, d in trips:
            res = core.compare_routes(DATA, o, d, "2025-03-03T17:30:00+00:00", 5)
            with self.subTest(trip=(o, d)):
                self.assertIn(res["status"], ("ok", "withheld"))
                self.assertGreaterEqual(len(res["routes"]), 2)

    def test_routes_respect_one_way_streets(self):
        edges = {e["id"]: e for e in DATA["edges"]}
        by_pair = {}
        for e in DATA["edges"]:
            by_pair.setdefault((e["from"], e["to"]), []).append(e)
            if not e["oneway"]:
                by_pair.setdefault((e["to"], e["from"]), []).append(e)
        for r in DATA["routes"]:
            for a, b in zip(r["path"], r["path"][1:]):
                with self.subTest(route=r["id"], step=(a, b)):
                    self.assertIn((a, b), by_pair, "route uses a road in a direction it is closed to")
        self.assertTrue(edges)

    def test_no_crash_no_flag(self):
        for band in ("am_peak", "midday", "pm_peak", "night"):
            layer = core.band_table(DATA["sites"], band)
            for s in DATA["sites"]:
                if s["forecast"][band] == 0:
                    self.assertNotEqual(layer[s["id"]]["band"], "red")
                    self.assertNotEqual(layer[s["id"]]["band"], "orange")

    def test_unlisted_pair_and_unsupported_place(self):
        res = core.compare_routes(DATA, "lgi", "burley", "2025-03-03T08:15:00+00:00", 2)
        self.assertEqual(res["status"], "none")
        self.assertIn("listed trips", res["message"])
        res = core.compare_routes(DATA, "hyde-park", "yangon", "2025-03-03T08:15:00+00:00", 2)
        self.assertIn("no data", res["message"])

    def test_site_summary_has_no_records(self):
        busiest = max({h["site_id"] for h in DATA["history"]}, key=lambda s: sum(h["site_id"] == s for h in DATA["history"]))
        s = site_summary(DATA, busiest)
        self.assertGreater(s["history"]["total"], 0)
        self.assertIn("vehicle", s["history"]["filters_disabled"])  # vehicle type is not in the collision file
        text = json.dumps(s)
        self.assertFalse(any(h["id"] in text for h in DATA["history"]))

    def test_registry_loads_it(self):
        self.assertEqual(datasets.network("leeds-campus-real")["dataset"]["id"], "leeds-campus-real")
        self.assertIsNotNone(datasets.model_comparison("leeds"))
        self.assertFalse(datasets.model_comparison("leeds")["dataset"]["simulated"])


if __name__ == "__main__":
    unittest.main()
