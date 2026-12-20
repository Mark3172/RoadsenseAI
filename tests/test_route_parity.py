"""The dashboard's offline JS rules must agree with the Python rules."""
import json
import os
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from routeplanner.core import compare_routes, hotspot_layer  # noqa: E402
from routeplanner.sites import site_summary  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
PY_DATA = ROOT / "routeplanner" / "data" / "fictional_campus.json"
JS_DATA = ROOT / "frontend" / "src" / "routeplanner" / "fictional_campus.json"
CLI = ROOT / "frontend" / "src" / "routeplanner" / "cli.mjs"


class ParityTests(unittest.TestCase):
    def test_frontend_copy_matches(self):
        self.assertEqual(json.loads(PY_DATA.read_text(encoding="utf-8")),
                         json.loads(JS_DATA.read_text(encoding="utf-8")),
                         "Run: python -m routeplanner.build_fictional")

    def test_other_offline_copies_match(self):
        for name in ("datasets.json", "model_comparison.json", "model_comparison_leeds.json", "leeds_campus.json"):
            with self.subTest(name=name):
                a = json.loads((ROOT / "routeplanner" / "data" / name).read_text(encoding="utf-8"))
                b = json.loads((ROOT / "frontend" / "src" / "routeplanner" / name).read_text(encoding="utf-8"))
                self.assertEqual(a, b)

    @unittest.skipIf(shutil.which("node") is None, "node not installed")
    def test_same_answers(self):
        data = json.loads(PY_DATA.read_text(encoding="utf-8"))
        calls = []
        for dep in ["07:30", "08:50", "05:58", "18:55"]:
            for day in ["21", "26"]:
                for budget in [0, 2, 4, 5]:
                    for sc in ["standard", "missing_coverage", "single_route"]:
                        calls.append({"fn": "compare", "args": ["home", "campus", f"2026-12-{day}T{dep}:00+06:30", budget, sc]})
        calls += [
            {"fn": "compare", "args": ["campus", "home", "2026-12-21T07:30:00+06:30", 5, "standard"]},
            {"fn": "compare", "args": ["home", "market", "2026-12-21T07:30:00+06:30", 5, "standard"]},
            {"fn": "layer", "args": ["midday", "missing_coverage"]},
        ]
        for site in ["Z", "W", "X", "S-C1-C2-2"]:
            calls.append({"fn": "site", "args": [site, {"time_band": "am_peak", "day_type": "weekday"}, "standard"]})
            calls.append({"fn": "site", "args": [site, {"weather": "rain", "severity": "slight"}, "missing_coverage"]})
        leeds = json.loads((ROOT / "routeplanner" / "data" / "leeds_campus.json").read_text(encoding="utf-8"))
        for r in {(r["origin"], r["destination"]) for r in leeds["routes"]}:
            for t in ["08:15", "12:00", "17:30", "23:10"]:
                for budget in [0, 1, 2, 5]:
                    calls.append({"fn": "compare", "data": "leeds", "args": [*r, f"2025-03-03T{t}:00+00:00", budget, "standard"]})
        calls.append({"fn": "compare", "data": "leeds", "args": ["lgi", "burley", "2025-03-03T08:15:00+00:00", 2, "standard"]})
        calls.append({"fn": "compare", "data": "leeds", "args": ["hyde-park", "yangon", "2025-03-03T08:15:00+00:00", 2, "standard"]})
        busiest = max({h["site_id"] for h in leeds["history"]}, key=lambda s: sum(h["site_id"] == s for h in leeds["history"]))
        calls.append({"fn": "site", "data": "leeds", "args": [busiest, {"time_band": "pm_peak"}, "standard"]})
        calls.append({"fn": "layer", "data": "leeds", "args": ["am_peak", "standard"]})
        out = json.loads(subprocess.check_output(["node", str(CLI), json.dumps(calls)], cwd=ROOT))
        sets = {"fictional": data, "leeds": leeds}
        fns = {"compare": compare_routes, "layer": hotspot_layer, "site": site_summary}
        for call, js in zip(calls, out):
            with self.subTest(call=call):
                self.assertEqual(fns[call["fn"]](sets[call.get("data", "fictional")], *call["args"]), js.get("ok"))


if __name__ == "__main__":
    unittest.main()
