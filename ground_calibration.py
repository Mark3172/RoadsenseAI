"""Automatic ground-plane distance calibration from the detected ego lane.

The original distance estimate divides a fixed real-world width by the box
width in pixels.  That works for a car seen squarely from behind, but it is
badly wrong for:

* vehicles in the next lane, whose box also includes the side of the car
  (wider box -> distance underestimated -> false CAUTION/WARNING);
* boxes cut off at the left/right image edge;
* label flicker (car 1.8 m vs truck 2.5 m changes the result by 40%);
* road damage, whose physical width varies a lot.

On a flat road, the image row where an object touches the ground fixes its
distance: Z = C / (y - y_horizon).  This module estimates both terms from data
already in the pipeline:

* y_horizon: the ego-lane width shrinks linearly towards the vanishing row, so
  a line fit of width against row, taken over many frames (median), gives the
  horizon without any manual setup;
* C (camera height x focal length): anchored to the width-based estimate of
  fully visible vehicles driving ahead in the ego lane, the one case where the
  width prior is reliable.  Until enough anchors are seen, a 1.3 m camera
  height is assumed.

Both are running medians, so a bump that pitches the camera for a frame does
not move the result.
"""
from __future__ import annotations

from collections import deque
from statistics import median

import numpy as np

DEFAULT_CAMERA_HEIGHT_M = 1.3
MIN_HORIZON_SAMPLES = 8
MIN_SCALE_SAMPLES = 6
# Ground estimate only for contact points at least this far (as a fraction of
# image height) below the horizon.
MIN_GROUND_DY = 0.05
# Classes whose box bottom is where they touch the road.
GROUND_CLASSES = {
    "person", "bicycle", "car", "motorcycle", "bus", "truck",
    "dog", "cat", "horse", "cow", "sheep",
}
# Road damage lies flat on the road, so its box bottom is on the ground too.
DAMAGE_CLASSES = {"longitudinal", "transverse", "alligator", "pothole"}
# Per-frame decay of the width->ground hand-over bias (about 4 s at 24 fps).
BIAS_DECAY = 0.985
VEHICLE_ANCHORS = {"car"}  # the most reliable width prior (about 1.8 m)


def fit_horizon(polygon: np.ndarray | None, width: int, height: int) -> float | None:
    """Vanishing row of an ego-lane polygon, or None when the lane is unusable.

    The polygon is the canonical ring [L0, R0..R(K-1), L(K-1)..L1] used by
    road_segmentation, or any polygon whose left/right edges can be sampled per
    row.  Lane width is fitted as a linear function of the row; its zero is the
    horizon.
    """
    if polygon is None or len(polygon) < 6:
        return None
    pts = np.asarray(polygon, dtype=np.float32).reshape(-1, 2)
    ys = np.unique(np.round(pts[:, 1]))
    rows, widths = [], []
    for y in ys:
        xs = pts[np.abs(pts[:, 1] - y) < 0.5, 0]
        if len(xs) >= 2:
            span = float(xs.max() - xs.min())
            if span > 4:
                rows.append(float(y))
                widths.append(span)
    if len(rows) < 4:
        return None
    rows_a, widths_a = np.array(rows), np.array(widths)
    if rows_a.max() - rows_a.min() < 0.12 * height:
        return None
    slope, intercept = np.polyfit(rows_a, widths_a, 1)
    if slope <= 0:
        return None  # lane must widen towards the camera
    resid = widths_a - (slope * rows_a + intercept)
    if float(np.sqrt(np.mean(resid ** 2))) > 0.08 * float(widths_a.mean()):
        return None  # not a straight-sided perspective trapezoid
    horizon = -intercept / slope
    if not (0.15 * height <= horizon <= 0.75 * height):
        return None
    if horizon >= rows_a.min():
        return None
    return float(horizon)


class GroundPlaneCalibrator:
    """Running horizon + scale estimate; see the module docstring."""

    def __init__(self, width: int, height: int, focal_px: float,
                 camera_height_m: float = DEFAULT_CAMERA_HEIGHT_M,
                 window: int = 120) -> None:
        self.width = int(width)
        self.height = int(height)
        self.focal_px = float(focal_px)
        self.default_scale = camera_height_m * self.focal_px
        self._horizons: deque[float] = deque(maxlen=window)
        self._scales: deque[float] = deque(maxlen=window * 2)
        self._road_tops: deque[float] = deque(maxlen=window)
        self._track_method: dict[str, str] = {}
        self._track_ratio: dict[str, float] = {}
        self._track_bias: dict[str, float] = {}
        self._track_cal: dict[str, tuple[float, float]] = {}
        self._cached_h: float | None = None
        self._cached_s: float | None = None

    # ---- calibration inputs -------------------------------------------------
    def observe_lane(self, polygon: np.ndarray | None) -> None:
        horizon = fit_horizon(polygon, self.width, self.height)
        if horizon is not None:
            self._horizons.append(horizon)
            self._cached_h = None

    def observe_road(self, drivable: np.ndarray | None) -> None:
        """Fallback horizon for roads without usable lane lines.

        On a straight, flat road the drivable surface ends at the horizon, so
        the top of the drivable area in the central band approximates it. A
        vehicle ahead hides the far road and pushes this row down, so a low
        percentile over many frames is used, and only while no lane-based
        horizon exists.
        """
        if drivable is None or drivable.size == 0:
            return
        h, w = drivable.shape[:2]
        band = drivable[:, int(0.4 * w):int(0.6 * w)].mean(axis=1)
        rows = np.flatnonzero(band > 0.3)
        if not len(rows):
            return
        top = float(rows.min()) * self.height / h
        if 0.05 * self.height <= top <= 0.75 * self.height:
            self._road_tops.append(top)
            self._cached_h = None

    def observe_anchor(self, name: str, box: tuple[int, int, int, int],
                       width_distance: float, in_lane: bool) -> None:
        """Record a vehicle whose width-based distance can be trusted."""
        if name not in VEHICLE_ANCHORS or not in_lane or not self.ready_horizon:
            return
        x1, y1, x2, y2 = box
        bw, bh = x2 - x1, y2 - y1
        if bw <= 0 or bh <= 0:
            return
        margin = 0.01 * self.width
        if x1 <= margin or x2 >= self.width - margin or y2 >= self.height - 2:
            return  # clipped by the frame
        if not (0.8 <= bw / bh <= 1.9):
            return  # not a rear view
        if not (4.0 <= width_distance <= 60.0):
            return
        dy = y2 - self.horizon
        if dy <= 0.03 * self.height:
            return
        self._scales.append(width_distance * dy)
        self._cached_s = None

    # ---- state --------------------------------------------------------------
    @property
    def ready_horizon(self) -> bool:
        return (len(self._horizons) >= MIN_HORIZON_SAMPLES
                or len(self._road_tops) >= MIN_HORIZON_SAMPLES)

    @property
    def horizon_source(self) -> str | None:
        if len(self._horizons) >= MIN_HORIZON_SAMPLES:
            return "lane"
        if len(self._road_tops) >= MIN_HORIZON_SAMPLES:
            return "road_edge"
        return None

    @property
    def horizon(self) -> float:
        if self._cached_h is None:
            if len(self._horizons) >= MIN_HORIZON_SAMPLES or not self._road_tops:
                self._cached_h = median(self._horizons) if self._horizons else 0.45 * self.height
            else:
                self._cached_h = float(np.percentile(list(self._road_tops), 20))
        return self._cached_h

    @property
    def scale(self) -> float:
        if len(self._scales) < MIN_SCALE_SAMPLES:
            return self.default_scale
        if self._cached_s is None:
            self._cached_s = median(self._scales)
        return self._cached_s

    @property
    def anchored(self) -> bool:
        return len(self._scales) >= MIN_SCALE_SAMPLES

    def summary(self) -> dict:
        return {
            "horizon_y": round(self.horizon, 1) if self.ready_horizon else None,
            "horizon_samples": len(self._horizons),
            "horizon_source": self.horizon_source,
            "scale_px_m": round(self.scale, 1),
            "scale_anchors": len(self._scales),
            "camera_height_m_est": round(self.scale / self.focal_px, 2),
        }

    # ---- estimation ---------------------------------------------------------
    def ground_distance(self, name: str, box: tuple[int, int, int, int],
                        track_key: str | None = None) -> float | None:
        if name not in GROUND_CLASSES and name not in DAMAGE_CLASSES:
            return None
        if not self.ready_horizon:
            return None
        y2 = box[3]
        if y2 >= self.height - 2:
            return None  # bottom cut off: contact point unknown
        horizon, scale = self.horizon, self.scale
        if track_key is not None:
            horizon, scale = self._track_calibration(track_key, horizon, scale)
        dy = y2 - horizon
        if dy <= MIN_GROUND_DY * self.height:
            # Near the horizon one pixel is several metres; the width prior is
            # steadier there, and the track hands over once it is closer.
            return None
        return float(scale / dy)

    def _track_calibration(self, track_key: str, horizon: float, scale: float) -> tuple[float, float]:
        """Per-track copy of the calibration that follows the global one slowly.

        The global medians still move while anchors accumulate; applying that
        change to a live track at once would look like the object moving.
        """
        state = self._track_cal.get(track_key)
        if state is None:
            state = (horizon, scale)
        else:
            k = 1.0 - BIAS_DECAY
            state = (state[0] + (horizon - state[0]) * k, state[1] + (scale - state[1]) * k)
        self._track_cal[track_key] = state
        return state

    def distance(self, track_key: str, name: str, box: tuple[int, int, int, int],
                 width_distance: float) -> tuple[float, str]:
        """Distance for one detection, without jumps when the method changes.

        A track seen before the calibration was ready starts on the width
        estimate. When the ground estimate becomes available the track moves
        to it through a bias that starts at width/ground and decays to 1 over
        a few seconds, so the change never looks like a closing speed to TTC.
        """
        ground = self.ground_distance(name, box, track_key)
        state = self._track_method.get(track_key)
        if state is None:
            state = "lane_ground" if ground is not None else "width_fallback"
            self._track_method[track_key] = state
            if ground is not None:
                self._track_bias[track_key] = 1.0
        if ground is None:
            if state == "width_fallback":
                return width_distance, "width_fallback"
            # Contact point not visible this frame (e.g. a close car whose
            # bottom is below the image): carry the track's ground/width ratio.
            ratio = self._track_ratio.get(track_key, 1.0)
            return width_distance * ratio, "lane_ground"
        if state == "width_fallback":
            self._track_method[track_key] = "lane_ground"
            self._track_bias[track_key] = width_distance / ground if ground > 0 else 1.0
        bias = self._track_bias.get(track_key, 1.0)
        value = ground * bias
        self._track_bias[track_key] = 1.0 + (bias - 1.0) * BIAS_DECAY
        if width_distance > 0:
            ratio = value / width_distance
            prev = self._track_ratio.get(track_key)
            self._track_ratio[track_key] = ratio if prev is None else 0.8 * prev + 0.2 * ratio
        return value, "lane_ground"
