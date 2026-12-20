"""ByteTrack identity assignment and automatic ground-plane calibration."""
import unittest

import numpy as np

import ground_calibration as gc
import object_tracking as ot


class ObjectTrackerTests(unittest.TestCase):
    def test_moving_car_keeps_one_id_across_grid_cells(self):
        tracker = ot.ObjectTracker(high_thresh=0.5, frame_rate=30)
        ids = set()
        for i in range(20):
            x = 100 + i * 15  # crosses many 40 px grid cells
            out = tracker.assign([(x, 300, x + 120, 380)], [0.8], ["car"])
            ids.update(t.track_id for t in out)
        self.assertEqual(len(ids), 1)

    def test_low_confidence_frames_extend_but_never_start_tracks(self):
        tracker = ot.ObjectTracker(high_thresh=0.5, frame_rate=30)
        # A weak box alone never becomes a track.
        for _ in range(5):
            self.assertEqual(tracker.assign([(10, 10, 60, 60)], [0.2], ["car"]), [])
        # A confident track survives a dip below the threshold.
        for _ in range(3):
            out = tracker.assign([(300, 300, 400, 380)], [0.8], ["car"])
        tid = out[0].track_id
        dip = tracker.assign([(302, 301, 402, 381)], [0.25], ["car"])
        self.assertEqual([t.track_id for t in dip], [tid])

    def test_class_vote_stops_label_flicker(self):
        tracker = ot.ObjectTracker(high_thresh=0.5, frame_rate=30)
        for _ in range(6):
            tracker.assign([(300, 300, 400, 380)], [0.9], ["car"])
        out = tracker.assign([(300, 300, 400, 380)], [0.55], ["truck"])
        self.assertEqual(out[0].name, "car")


def lane_polygon(width, height, horizon, rows=8):
    """Straight lane whose width shrinks linearly to zero at `horizon`."""
    ys = np.linspace(height - 1, horizon + 0.25 * (height - horizon), rows)
    half = 0.4 * width * (ys - horizon) / (height - 1 - horizon)
    left = np.stack([width / 2 - half, ys], axis=1)
    right = np.stack([width / 2 + half, ys], axis=1)
    return np.round(np.concatenate([left[:1], right, left[:0:-1]])).astype(np.int32)


class GroundCalibrationTests(unittest.TestCase):
    W, H = 1280, 720

    def test_horizon_recovered_from_lane(self):
        horizon = gc.fit_horizon(lane_polygon(self.W, self.H, 360), self.W, self.H)
        self.assertIsNotNone(horizon)
        self.assertAlmostEqual(horizon, 360, delta=6)

    def test_rejects_non_perspective_shapes(self):
        rect = np.array([[400, 719], [880, 719], [880, 400], [400, 400]], dtype=np.int32)
        self.assertIsNone(gc.fit_horizon(rect, self.W, self.H))

    def test_ground_distance_ignores_box_width(self):
        cal = gc.GroundPlaneCalibrator(self.W, self.H, focal_px=700)
        for _ in range(gc.MIN_HORIZON_SAMPLES):
            cal.observe_lane(lane_polygon(self.W, self.H, 360))
        rear = cal.ground_distance("car", (600, 400, 680, 470))
        side = cal.ground_distance("car", (560, 400, 760, 470))  # wide side view
        self.assertIsNotNone(rear)
        self.assertAlmostEqual(rear, side, places=6)
        self.assertIsNone(cal.ground_distance("traffic light", (600, 100, 620, 160)))

    def test_method_handover_is_gradual(self):
        cal = gc.GroundPlaneCalibrator(self.W, self.H, focal_px=700)
        first, method = cal.distance("t1", "car", (600, 400, 680, 470), 20.0)
        self.assertEqual((first, method), (20.0, "width_fallback"))
        for _ in range(gc.MIN_HORIZON_SAMPLES):
            cal.observe_lane(lane_polygon(self.W, self.H, 360))
        values = [cal.distance("t1", "car", (600, 400, 680, 470), 20.0)[0] for _ in range(60)]
        self.assertAlmostEqual(values[0], 20.0, delta=0.01)  # no jump at the switch
        steps = np.abs(np.diff(values))
        self.assertLess(float(steps.max()), 0.4)


    def test_road_edge_horizon_for_unmarked_roads(self):
        cal = gc.GroundPlaneCalibrator(self.W, self.H, focal_px=700)
        road = np.zeros((self.H, self.W), np.uint8)
        road[100:, 200:1100] = 1  # drivable surface ends at row 100
        for _ in range(gc.MIN_HORIZON_SAMPLES):
            cal.observe_road(road)
        self.assertTrue(cal.ready_horizon)
        self.assertEqual(cal.horizon_source, "road_edge")
        self.assertAlmostEqual(cal.horizon, 100, delta=1)
        self.assertIsNotNone(cal.ground_distance("pothole", (500, 380, 640, 420)))


class RoadContactTests(unittest.TestCase):
    def test_damage_on_drivable_surface_counts_as_in_path(self):
        import main
        road = np.zeros((720, 1280), np.uint8)
        road[300:, 100:1000] = 1
        self.assertTrue(main.road_contact(road, (200, 400, 400, 460)))
        self.assertFalse(main.road_contact(road, (1050, 400, 1250, 460)))


if __name__ == "__main__":
    unittest.main()
