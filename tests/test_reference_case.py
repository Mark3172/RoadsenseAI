"""Phase 1 checks from the RoadSense checklist (RS01-01 to RS01-07).

The reference case is road_video_1.mp4, frame 159 (5.302 s): the tracked car
road_video_1.mp4:yolo26s:t12 enters the ego lane (overlap 0.4% -> 18.7%) with a
time to collision of 1.401 s, and the recorded decision is CRITICAL,
brake_now_object_too_close, priority 90. Frame 165 (5.502 s, 200 ms later) is
hindsight: overlap 8.2%, SAFE.
"""

from __future__ import annotations

import csv
import threading
import unittest
from pathlib import Path

from backend import prolog_engine
from backend.data import OUTPUT, clip_id
from backend.prolog_engine import ENGINE, ENGINE_FALLBACK, ENGINE_PROLOG, RULES, mirror_resolve

ROOT = Path(__file__).resolve().parent.parent
REF_CSV = OUTPUT / "road_video_1.mp4_detections.csv"
REF = {
    "clip_stem": "road_video_1.mp4",
    "frame": 159,
    "video_time_s": 5.302,
    "track_key": "road_video_1.mp4:yolo26s:t12",
    "risk": "CRITICAL",
    "rule_id": "brake_now_object_too_close",
    "rule_priority": 90,
    "ttc_s": 1.401,
    "lane_overlap": 0.187,
    "previous_overlap": 0.004,   # frame 158
    "hindsight_frame": 165,
    "hindsight_overlap": 0.082,
}


def _rows(frame: int) -> list[dict]:
    with REF_CSV.open(newline="", encoding="utf-8") as f:
        return [r for r in csv.DictReader(f)
                if int(r["frame"]) == frame and r["track_key"] == REF["track_key"]]


@unittest.skipUnless(REF_CSV.exists(), "reference clip output not present")
class ReferenceCaseTests(unittest.TestCase):
    def test_recorded_reference_alert_is_frozen(self):  # RS01-01
        (row,) = _rows(REF["frame"])
        self.assertAlmostEqual(float(row["video_time_s"]), REF["video_time_s"], places=3)
        self.assertEqual(row["risk"], REF["risk"])
        self.assertEqual(row["rule_id"], REF["rule_id"])
        self.assertEqual(int(row["rule_priority"]), REF["rule_priority"])
        self.assertAlmostEqual(float(row["ttc_s"]), REF["ttc_s"], places=3)
        self.assertAlmostEqual(float(row["lane_overlap"]), REF["lane_overlap"], places=3)
        (prev,) = _rows(REF["frame"] - 1)
        self.assertAlmostEqual(float(prev["lane_overlap"]), REF["previous_overlap"], places=3)
        (later,) = _rows(REF["hindsight_frame"])
        self.assertAlmostEqual(float(later["lane_overlap"]), REF["hindsight_overlap"], places=3)
        self.assertEqual(later["risk"], "SAFE")

    def test_engine_reproduces_recorded_decision(self):  # RS01-02
        (row,) = _rows(REF["frame"])
        obs = {"object": row["object"], "distance_m": float(row["distance_m"]),
               "ttc_s": float(row["ttc_s"]), "in_lane": row["in_lane"] == "True",
               "conf": float(row["confidence"]), "ratio": 0.0}
        t = ENGINE.trace(obs)
        self.assertEqual((t["level"], t["rule"], t["priority"]),
                         (REF["risk"], REF["rule_id"], REF["rule_priority"]))

    def test_stable_clip_id_does_not_depend_on_sort_order(self):  # RS01-06
        ref = clip_id(REF["clip_stem"])
        self.assertEqual(ref, clip_id("road_video_1.mp4"))
        self.assertNotEqual(ref, clip_id("aaa_imported_first.mp4"))
        self.assertFalse(ref.startswith("video_"))


OBS = {
    "car": {"object": "car", "distance_m": 8.0, "ttc_s": 1.4, "in_lane": True, "conf": 0.8, "ratio": 0.2},
    "pedestrian": {"object": "person", "distance_m": 2.5, "ttc_s": None, "in_lane": True, "conf": 0.7, "ratio": 0.3},
    "obstacle": {"object": "debris", "distance_m": 6.0, "ttc_s": 2.5, "in_lane": True, "conf": 0.6, "ratio": 0.1},
    "out_of_lane": {"object": "car", "distance_m": 4.0, "ttc_s": 1.0, "in_lane": False, "conf": 0.9, "ratio": 0.4},
    "traffic_light": {"object": "traffic light", "distance_m": 20.0, "ttc_s": None, "in_lane": True, "conf": 0.6, "ratio": 0.05},
}


class EngineReportingTests(unittest.TestCase):
    def test_forced_failure_names_python_fallback(self):  # RS01-03
        t = ENGINE.trace(OBS["car"], force_fallback_reason="simulated query failure")
        self.assertEqual(t["engine"], ENGINE_FALLBACK)
        self.assertIn("simulated query failure", t["fallback_reason"])
        self.assertEqual((t["level"], t["rule"], t["priority"]), ("CRITICAL", "brake_now_object_too_close", 90))

    def test_real_prolog_result_is_reported_as_prolog(self):  # RS01-03
        if not ENGINE.available:
            self.skipTest("SWI-Prolog not installed")
        t = ENGINE.trace(OBS["car"])
        self.assertEqual(t["engine"], ENGINE_PROLOG)
        self.assertIsNone(t["fallback_reason"])

    def test_prolog_and_fallback_agree(self):  # RS01-04
        if not ENGINE.available:
            self.skipTest("SWI-Prolog not installed")
        for name, obs in OBS.items():
            with self.subTest(case=name):
                p = ENGINE.trace(obs)
                f = ENGINE.trace(obs, force_fallback_reason="compare")
                self.assertEqual((p["level"], p["action"], p["rule"], p["priority"]),
                                 (f["level"], f["action"], f["rule"], f["priority"]))
                self.assertEqual([r["rule_id"] for r in p["triggered"]],
                                 [r["rule_id"] for r in f["triggered"]])

    def test_mirror_priorities_match_prolog_file(self):  # RS01-04
        text = (ROOT / "expert_system.pl").read_text(encoding="utf-8")
        for rule in RULES:
            with self.subTest(rule=rule["rule_id"]):
                self.assertRegex(text, rf"rule_priority\({rule['rule_id']},\s+{rule['priority']}\)\.")

    def test_simultaneous_requests_are_isolated(self):  # RS01-05
        expected = {k: ENGINE.trace(v)["rule"] for k, v in OBS.items()}
        errors: list[str] = []

        def worker(name: str) -> None:
            for _ in range(25):
                t = ENGINE.trace(OBS[name])
                if t["rule"] != expected[name] or t["object"] != OBS[name]["object"]:
                    errors.append(f"{name}: {t['rule']}")

        threads = [threading.Thread(target=worker, args=(n,)) for n in OBS for _ in range(2)]
        for th in threads:
            th.start()
        for th in threads:
            th.join()
        self.assertEqual(errors, [])

    def test_trace_records_rule_version(self):
        t = ENGINE.trace(OBS["obstacle"])
        self.assertEqual(t["rule_version"], prolog_engine.rule_version())
        self.assertEqual(len(t["rule_version"]), 10)
        self.assertEqual(mirror_resolve(OBS["obstacle"])[0]["rule_id"], "obstacle_warning")


class NoSimulatedNumbersTests(unittest.TestCase):  # RS01-07
    def test_feed_and_analytics_use_no_random_values(self):
        for rel in ("backend/feed.py", "backend/server.py", "frontend/src/useLive.js"):
            with self.subTest(file=rel):
                text = (ROOT / rel).read_text(encoding="utf-8")
                self.assertNotIn("random.uniform", text)
                self.assertNotIn("Math.random", text)
                self.assertNotIn("before_after", text)


if __name__ == "__main__":
    unittest.main()


@unittest.skipUnless(REF_CSV.exists(), "reference clip output not present")
class InvestigationTests(unittest.TestCase):  # RS03-01, RS03-04, RS03-05
    @classmethod
    def setUpClass(cls):
        from backend.data import STORE
        cls.vid = clip_id(REF["clip_stem"])
        cls.rows = STORE.frames[cls.vid]
        cls.fps = 29.987608

    def _enc(self, rows):
        from backend import investigation
        return investigation.encounter(rows, REF["frame"], REF["track_key"], self.fps, None)

    def test_original_alert_is_returned_verbatim(self):
        rec = self._enc(self.rows)
        o = rec["original"]
        self.assertEqual((o["risk"], o["rule_id"], o["rule_priority"], o["engine"]),
                         ("CRITICAL", REF["rule_id"], 90, "prolog"))
        self.assertAlmostEqual(o["ttc_s"], REF["ttc_s"], places=3)
        self.assertAlmostEqual(rec["previous"]["lane_overlap"], REF["previous_overlap"], places=3)

    def test_removing_future_frames_leaves_assessment_identical(self):
        full = self._enc(self.rows)
        past_only = self._enc([r for r in self.rows if r["frame"] <= REF["frame"]])
        self.assertEqual(full, past_only)

    def test_assessment_flags_the_reference_jump_without_changing_the_alert(self):
        rec = self._enc(self.rows)
        codes = {r["code"] for r in rec["assessment"]["reasons"]}
        self.assertEqual(rec["assessment"]["status"], "review")
        self.assertIn("overlap_jump", codes)
        self.assertEqual(rec["original"]["risk"], "CRITICAL")

    def test_hindsight_is_separate_and_labelled(self):
        from backend import investigation
        h = investigation.hindsight(self.rows, REF["frame"], REF["track_key"], self.fps, 200)
        self.assertEqual(h["label"], "Hindsight")
        self.assertTrue(all(f["frame"] > REF["frame"] for f in h["frames"]))
        last = h["frames"][-1]
        self.assertEqual(last["frame"], REF["hindsight_frame"])
        self.assertAlmostEqual(last["lane_overlap"], REF["hindsight_overlap"], places=3)
