"""Pixel road / lane segmentation: geometry helpers, ego-lane fitting and the
optional YOLOPv2 model.

The geometry tests use synthetic masks so they run without onnxruntime or the
model file; the model test is skipped when either is missing.
"""

import importlib.util
import os
import sys
import unittest

import numpy as np

ROOT = os.path.join(os.path.dirname(__file__), "..")
sys.path.insert(0, ROOT)
import road_segmentation as rs  # noqa: E402

spec = importlib.util.spec_from_file_location("main", os.path.join(ROOT, "main.py"))
assert spec is not None
main = importlib.util.module_from_spec(spec)
sys.modules["main"] = main
spec.loader.exec_module(main)  # type: ignore


def synthetic_masks(w=1280, h=720, centre_shift=0, hood_rows=0, stop_line=False):
    """Straight two-lane road with markings converging at the horizon."""
    drivable = np.zeros((h, w), np.uint8)
    lanes = np.zeros((h, w), np.uint8)
    vx, vy = w // 2 + centre_shift, int(h * 0.45)
    bottom = h - 1 - hood_rows
    for y in range(vy, bottom + 1):
        t = (y - vy) / max(1, bottom - vy)
        road_l = int(vx - t * w * 0.55)
        road_r = int(vx + t * w * 0.55)
        drivable[y, max(0, road_l):min(w, road_r)] = 1
        for edge in (vx - t * w * 0.30, vx + t * w * 0.30):
            x = int(edge)
            lanes[y, max(0, x - 3):min(w, x + 4)] = 1
    if stop_line:
        lanes[int(h * 0.62):int(h * 0.62) + 6, :] = 1
    return drivable, lanes


class LaneRingTests(unittest.TestCase):
    def test_four_point_corridor_is_a_two_row_ring(self):
        poly = main.default_lane_polygon(1280, 720)
        left, right = rs.lane_sides(poly)
        self.assertEqual(left.tolist(), [poly[0].tolist(), poly[3].tolist()])
        self.assertEqual(right.tolist(), [poly[1].tolist(), poly[2].tolist()])
        np.testing.assert_array_equal(rs.lane_from_sides(left, right), poly)

    def test_resample_keeps_endpoints(self):
        poly = main.default_lane_polygon(1280, 720)
        res = rs.resample_lane_polygon(poly, 12)
        self.assertEqual(len(res), 24)
        left, right = rs.lane_sides(res)
        self.assertEqual(left[0].tolist(), poly[0].tolist())
        self.assertEqual(left[-1].tolist(), poly[3].tolist())
        self.assertEqual(right[-1].tolist(), poly[2].tolist())

    def test_tracker_accepts_mixed_vertex_counts(self):
        tracker = main.LaneTracker(1280, 720)
        seg_poly = rs.resample_lane_polygon(main.default_lane_polygon(1280, 720), 12)
        tracker.update(seg_poly, True, 1)
        out, _, _ = tracker.update(main.default_lane_polygon(1280, 720), True, 2)
        self.assertEqual(len(out), 24)


class EgoLaneTests(unittest.TestCase):
    def test_fits_centred_lane(self):
        drivable, lanes = synthetic_masks()
        poly, ok, info = rs.fit_ego_lane(drivable, lanes)
        self.assertTrue(ok, info)
        offset, width = rs.lane_offset(poly, 1280)
        self.assertLess(abs(offset), 0.1)
        self.assertGreater(width, 1280 * 0.4)

    def test_offset_sign_follows_camera_position(self):
        # Road shifted right in the image = camera sits left in its lane.
        drivable, lanes = synthetic_masks(centre_shift=120)
        poly, ok, _ = rs.fit_ego_lane(drivable, lanes)
        self.assertTrue(ok)
        offset, _ = rs.lane_offset(poly, 1280)
        self.assertLess(offset, -0.2)

    def test_hood_rows_are_skipped(self):
        drivable, lanes = synthetic_masks(hood_rows=110)
        poly, ok, _ = rs.fit_ego_lane(drivable, lanes)
        self.assertTrue(ok)
        self.assertLessEqual(int(poly[:, 1].max()), 720 - 110)

    def test_stop_line_does_not_bend_the_lane(self):
        drivable, lanes = synthetic_masks(stop_line=True)
        poly, ok, _ = rs.fit_ego_lane(drivable, lanes)
        self.assertTrue(ok)
        left, right = rs.lane_sides(poly)
        widths = right[:, 0] - left[:, 0]
        # Perspective: width grows monotonically towards the car.
        self.assertTrue(np.all(np.diff(widths) >= -2), widths)

    def test_no_road_returns_none(self):
        empty = np.zeros((720, 1280), np.uint8)
        poly, ok, info = rs.fit_ego_lane(empty, empty)
        self.assertIsNone(poly)
        self.assertFalse(ok)


class ExportTests(unittest.TestCase):
    def test_contours_and_lines_are_normalised(self):
        drivable, lanes = synthetic_masks()
        road = rs.mask_to_norm_contours(drivable)
        lines = rs.lane_line_polylines(lanes)
        self.assertTrue(road and lines)
        for poly in road + lines:
            for x, y in poly:
                self.assertTrue(0.0 <= x <= 1.0 and 0.0 <= y <= 1.0)

    def test_draw_segmentation_runs(self):
        drivable, lanes = synthetic_masks(w=640, h=360)
        poly, ok, _ = rs.fit_ego_lane(drivable, lanes)
        seg = rs.SegmentationResult(drivable=drivable, lane_lines=lanes, ego_polygon=poly, ego_ok=ok)
        frame = np.zeros((720, 1280, 3), np.uint8)  # masks are rescaled to the frame
        scaled = (poly.astype(np.float32) * 2).astype(np.int32)
        rs.draw_segmentation(frame, seg, scaled, True, 1.0)
        rs.draw_lane_hud(frame, seg, 1.0)
        self.assertGreater(int(frame.sum()), 0)


@unittest.skipUnless(rs.find_segmentation_model() is not None, "segmentation model not present")
class ModelTests(unittest.TestCase):
    def test_model_runs_on_a_frame(self):
        try:
            seg = rs.RoadSegmenter(rs.find_segmentation_model())
        except Exception as exc:  # onnxruntime missing
            self.skipTest(f"runtime unavailable: {exc!r}")
        frame = np.full((720, 1280, 3), 90, np.uint8)
        out = seg.segment(frame)
        self.assertEqual(out.drivable.shape, (720, 1280))
        self.assertEqual(out.lane_lines.shape, (720, 1280))


if __name__ == "__main__":
    unittest.main()
