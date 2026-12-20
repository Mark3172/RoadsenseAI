"""Safer-route planner: page-1 acceptance trip and the E06 edge cases."""
import copy
import json
import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from routeplanner import core  # noqa: E402
from routeplanner.sites import ReviewStore, site_summary  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DATA = json.loads((ROOT / "routeplanner" / "data" / "fictional_campus.json").read_text(encoding="utf-8"))
AM = "2026-12-21T07:30:00+06:30"  # Monday 7:30 am, Yangon time


def compare(budget, depart=AM, scenario="standard", data=DATA, o="home", d="campus"):
    return core.compare_routes(data, o, d, depart, budget, scenario)


def by_id(res):
    return {r["id"]: r for r in res["routes"]}


class FictionalTripTests(unittest.TestCase):
    """R01: Home to Campus at 7:30 am."""

    def test_route_times_distances_and_arrivals(self):
        r = by_id(compare(5))
        self.assertEqual([r[k]["duration_s"] for k in "ABC"], [1200, 1320, 1440])
        self.assertEqual([r[k]["distance_m"] for k in "ABC"], [8000, 8600, 9100])
        self.assertEqual([r[k]["arrive"][11:16] for k in "ABC"], ["07:50", "07:52", "07:54"])
        self.assertEqual([r[k]["flags"] for k in "ABC"], [["X", "Y", "Z"], ["W", "Z"], ["Z"]])

    def test_fictional_label_present(self):
        res = compare(5)
        self.assertTrue(res["demo"])
        self.assertEqual(res["label"], "Fictional demo")


class DetourBudgetTests(unittest.TestCase):
    """R02: A wins at +0, B at +2, C at +4 and +5."""

    def test_winner_per_budget(self):
        for budget, winner in [(0, "A"), (1, "A"), (2, "B"), (3, "B"), (4, "C"), (5, "C")]:
            with self.subTest(budget=budget):
                self.assertEqual(compare(budget)["choice"]["route_id"], winner)

    def test_eligibility(self):
        r = by_id(compare(2))
        self.assertEqual([r[k]["eligible"] for k in "ABC"], [True, True, False])

    def test_ties_break_by_time_then_id(self):
        data = copy.deepcopy(DATA)
        # Give B and C the same flag count and travel time: B wins on route ID.
        data["routes"].append({"id": "D", "label": "Copy of C", "path": DATA["routes"][2]["path"]})
        res = compare(5, data=data)
        self.assertEqual(res["choice"]["route_id"], "C")  # C and D tie on flags and time; C < D
        rank = sorted([r for r in res["routes"] if r["eligible"]], key=core.rank_key)
        self.assertEqual([r["id"] for r in rank], ["C", "D", "B", "A"])


class ExplainTests(unittest.TestCase):
    """R03: at +5, C against A with the same departure."""

    def test_c_versus_a(self):
        cmp = compare(5)["choice"]["comparison"]
        self.assertEqual(cmp["vs"], "A")
        self.assertEqual(cmp["extra_s"], 240)
        self.assertEqual(cmp["extra_m"], 1100)
        self.assertEqual(cmp["avoided"], ["X", "Y"])
        self.assertEqual(cmp["still"], ["Z"])
        self.assertEqual(cmp["added"], [])

    def test_no_comparison_when_fastest_wins(self):
        self.assertIsNone(compare(0)["choice"]["comparison"])


class SharedJunctionTests(unittest.TestCase):
    """R04: Z is on 3 of 3 routes shown, including over-budget ones."""

    def test_z_shared_even_at_zero_budget(self):
        res = compare(0)
        top = res["shared_sites"][0]
        self.assertEqual(top["id"], "Z")
        self.assertEqual(top["label"], "3 of 3 routes shown")
        self.assertEqual(top["flagged_on"], ["A", "B", "C"])

    def test_x_y_w_not_shared(self):
        ids = {s["id"] for s in compare(5)["shared_sites"]}
        self.assertFalse({"X", "Y", "W"} & ids)


class LimitedOptionsTests(unittest.TestCase):
    """R05: missing coverage, one route, zero routes."""

    def test_missing_coverage_withholds_ranking(self):
        res = compare(5, scenario="missing_coverage")
        self.assertEqual(res["status"], "withheld")
        self.assertIsNone(res["choice"]["route_id"])
        self.assertEqual(by_id(res)["C"]["unknown_m"], 950)
        self.assertIn("0.9 km", res["choice"]["reason"])

    def test_missing_coverage_on_ineligible_route_does_not_block(self):
        res = compare(2, scenario="missing_coverage")
        self.assertEqual(res["status"], "ok")
        self.assertEqual(res["choice"]["route_id"], "B")

    def test_single_route_omits_comparisons(self):
        res = compare(5, scenario="single_route")
        self.assertEqual(res["status"], "single")
        self.assertEqual(res["shared_sites"], [])
        self.assertIsNone(res["choice"]["comparison"])

    def test_unsupported_trip_returns_no_routes(self):
        res = compare(5, d="market")
        self.assertEqual(res["status"], "none")
        self.assertEqual(res["routes"], [])
        self.assertIn("outside the offline demo", res["message"])

    def test_same_origin_and_destination(self):
        self.assertEqual(compare(5, d="home")["status"], "none")

    def test_reverse_trip_works(self):
        res = compare(5, o="campus", d="home")
        self.assertEqual(res["status"], "ok")
        self.assertEqual(by_id(res)["A"]["distance_m"], 8000)


class TimeBandTests(unittest.TestCase):
    def test_band_changes_mid_trip(self):
        # Leave at 8:50: X is reached before 9 am, Y and Z after; Y is not a top-tenth site at midday.
        res = compare(2, depart="2026-12-21T08:50:00+06:30")
        r = by_id(res)
        bands = {s["id"]: s["time_band"] for s in r["A"]["sites"] if s["kind"] == "junction"}
        self.assertEqual(bands["X"], "am_peak")
        self.assertEqual(bands["Y"], "midday")
        self.assertEqual(r["A"]["flags"], ["X", "Z"])
        self.assertEqual(r["B"]["flags"], ["Z"])
        self.assertEqual(res["choice"]["route_id"], "B")

    def test_band_boundaries(self):
        bands = DATA["time_bands"]
        from datetime import datetime
        self.assertEqual(core.time_band(bands, datetime(2026, 1, 1, 8, 59, 59)), "am_peak")
        self.assertEqual(core.time_band(bands, datetime(2026, 1, 1, 9, 0)), "midday")
        self.assertEqual(core.time_band(bands, datetime(2026, 1, 1, 23, 30)), "night")
        self.assertEqual(core.time_band(bands, datetime(2026, 1, 1, 5, 59)), "night")

    def test_offset_required(self):
        with self.assertRaises(ValueError):
            compare(5, depart="2026-12-21T07:30:00")

    def test_weekend_marked(self):
        self.assertTrue(compare(5, depart="2026-12-26T07:30:00+06:30")["weekend"])


class DuplicateSiteTests(unittest.TestCase):
    def test_repeated_site_counted_once(self):
        data = copy.deepcopy(DATA)
        # A route that loops back through X: H J1 X B1 X Y Z CAMP
        data["routes"].append({"id": "E", "label": "Loop", "path": ["H", "J1", "X", "B1", "X", "Y", "Z", "CAMP"]})
        r = by_id(compare(60, data=data))["E"]
        self.assertEqual(r["flags"].count("X"), 1)
        self.assertEqual(r["flag_count"], 3)
        self.assertEqual(sum(1 for s in r["sites"] if s["id"] == "X"), 2)
        self.assertTrue(any(s["repeat"] for s in r["sites"] if s["id"] == "X"))


class HotspotBandTests(unittest.TestCase):
    def test_fixed_band_shares(self):
        layer = core.hotspot_layer(DATA, "am_peak")["sites"]
        counts = {}
        for v in layer.values():
            counts[v["band"]] = counts.get(v["band"], 0) + 1
        self.assertEqual(counts, {"red": 4, "orange": 6, "yellow": 11, "green": 22, "unknown": 1})
        self.assertEqual({k for k, v in layer.items() if v["band"] == "red"}, {"W", "X", "Y", "Z"})

    def test_ties_broken_by_site_id(self):
        sites = [{"id": i, "forecast": {"b": 1.0}} for i in "DCBAEFGHIJ"]
        t = core.band_table(sites, "b")
        self.assertTrue(t["A"]["flagged"])
        self.assertEqual(sum(v["flagged"] for v in t.values()), 1)

    def test_unknown_band_lookup_fails(self):
        with self.assertRaises(core.LookupError_):
            core.hotspot_layer(DATA, "lunch")


class SiteEvidenceTests(unittest.TestCase):
    def test_junction_z_card(self):
        s = site_summary(DATA, "Z", {"time_band": "am_peak", "day_type": "weekday"})
        self.assertEqual(s["history"]["total"], 6)
        self.assertEqual(s["history"]["by_severity"], {"slight": 4, "serious": 2, "fatal": 0})
        self.assertIsNone(s["site"]["traffic_volume"])
        self.assertIn("Unknown", s["site"]["traffic_volume_note"])
        am = next(b for b in s["forecast"]["bands"] if b["time_band"] == "am_peak")
        self.assertEqual(am["band"], "red")

    def test_unavailable_filter_disabled(self):
        s = site_summary(DATA, "W", {"weather": "rain"})
        self.assertIn("weather", s["history"]["filters_disabled"])
        self.assertEqual(s["history"]["filters_ignored"], ["weather"])
        self.assertEqual(s["history"]["total"], 4)

    def test_no_individual_records_leave(self):
        text = json.dumps(site_summary(DATA, "Z"))
        for row in DATA["history"]:
            self.assertNotIn(row["id"], text)
            self.assertNotIn(row["date"], text)

    def test_small_groups_suppressed(self):
        data = copy.deepcopy(DATA)
        data["dataset"]["min_group_size"] = 3
        s = site_summary(data, "Z", {"time_band": "am_peak", "day_type": "weekday"})
        self.assertEqual(s["history"]["by_severity"]["serious"], None)
        self.assertEqual(s["history"]["by_severity"]["slight"], 4)

    def test_unknown_site(self):
        with self.assertRaises(core.LookupError_):
            site_summary(DATA, "NOPE")


class ReviewStoreTests(unittest.TestCase):
    def setUp(self):
        import tempfile
        self.tmp = tempfile.TemporaryDirectory()
        self.store = ReviewStore(Path(self.tmp.name) / "r.jsonl")

    def tearDown(self):
        self.tmp.cleanup()

    def test_save_and_list(self):
        row = self.store.add(DATA, "Z", "request_data", "Need traffic counts")
        self.assertEqual(self.store.list("Z")[0]["id"], row["id"])

    def test_rejects_unknown_action_site_and_empty_reason(self):
        with self.assertRaises(ValueError):
            self.store.add(DATA, "Z", "close_road", "x")
        with self.assertRaises(core.LookupError_):
            self.store.add(DATA, "Q", "defer", "x")
        with self.assertRaises(ValueError):
            self.store.add(DATA, "Z", "defer", "   ")


if __name__ == "__main__":
    unittest.main()
