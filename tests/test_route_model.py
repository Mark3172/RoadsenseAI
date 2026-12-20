"""Model-versus-baseline evidence (M02-M07)."""
import csv
import os
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from routeplanner.model import benchmark as bm  # noqa: E402

try:
    import sklearn  # noqa: F401
    HAVE_SK = True
except ImportError:  # pragma: no cover
    HAVE_SK = False


class MetricTests(unittest.TestCase):
    def test_capture_undefined_when_no_crashes(self):
        c = bm.capture(np.zeros(5, dtype=int), np.array([1, 0, 0, 0, 0], dtype=bool))
        self.assertFalse(c["defined"])
        self.assertIsNone(c["share"])

    def test_capture_share(self):
        c = bm.capture(np.array([3, 1, 0, 0]), np.array([1, 0, 0, 0], dtype=bool))
        self.assertEqual((c["captured"], c["total"], c["share"]), (3, 4, 0.75))

    def test_top_tenth_per_band_ties_by_id(self):
        scores = np.ones(20)
        band = np.array([0] * 10 + [1] * 10)
        ids = np.array([f"S{i:02d}" for i in range(10)] * 2)
        f = bm.flag_top(scores, band, ids)
        self.assertEqual(f.sum(), 2)
        self.assertTrue(f[0] and f[10])

    def test_features_use_only_the_past(self):
        t = bm.simulate(seed=1, n_sections=30, n_quarters=8)
        X, y, _ = bm.features(t, 6)
        t.counts[:, 6:, :] = 999  # changing the target quarter or later must not change features
        X2, _, _ = bm.features(t, 6)
        np.testing.assert_array_equal(np.nan_to_num(X), np.nan_to_num(X2))


@unittest.skipUnless(HAVE_SK, "scikit-learn not installed")
class EvaluateTests(unittest.TestCase):
    def test_simulated_run(self):
        res = bm.evaluate(bm.simulate(seed=3, n_sections=120, n_quarters=10), n_tests=2)
        self.assertTrue(res["dataset"]["simulated"])
        self.assertEqual(len(res["rows"]), 2)
        self.assertTrue(res["rows"][-1]["final_holdout"])
        for r in res["rows"]:
            self.assertEqual(r["model"]["total"], r["baseline"]["total"])
            self.assertEqual(r["model"]["flagged_sections"], r["baseline"]["flagged_sections"])
        self.assertIn("use_model", res["decision"])
        self.assertIsNotNone(res["worked_example"])

    def test_stats19_loader(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "c.csv"
            rows = []
            for i in range(240):
                q = i % 8
                rows.append({
                    "accident_index": f"A{i}", "local_authority_ons_district": "E0001",
                    "location_easting_osgr": str(530000 + (i % 15) * 210), "location_northing_osgr": "180000",
                    "date": f"15/{(q % 4) * 3 + 1:02d}/{2019 + q // 4}", "time": f"{6 + i % 14:02d}:30",
                    "junction_detail": str(i % 4), "first_road_class": str(1 + i % 6),
                })
            rows.append(dict(rows[0]))  # duplicate
            rows.append({**rows[1], "accident_index": "OTHER", "local_authority_ons_district": "E0002"})
            with p.open("w", newline="") as fh:
                w = csv.DictWriter(fh, fieldnames=list(rows[0]))
                w.writeheader()
                w.writerows(rows)
            t = bm.load_stats19([p], "E0001")
            self.assertEqual(t.meta["duplicates_removed"], 1)
            self.assertEqual(int(t.counts.sum()), 240)
            self.assertEqual(len(t.quarters), 8)
            self.assertFalse(t.meta["simulated"])


if __name__ == "__main__":
    unittest.main()
