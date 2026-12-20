"""Pixel-level road understanding: drivable area + lane-line segmentation.

Uses YOLOPv2 (CAIC-AD/YOLOPv2, trained on BDD100K), exported to ONNX with only
its two segmentation heads (the detection head is dropped because the YOLO26
object model is far stronger on objects). Every pixel of the frame is labelled
as drivable road and/or lane marking, which gives:

* a drivable-area mask (where the car can physically go),
* a lane-line mask (painted markings),
* an ego-lane polygon fitted to the nearest lane lines on either side of the
  camera, following curves instead of the straight Canny/Hough corridor,
* lateral offset inside the lane, for a lane-departure indicator.

Runtime is onnxruntime (CPU, CUDA, DirectML on Windows or CoreML on macOS,
whichever is installed). A TorchScript ``yolopv2.pt`` is also accepted when
the installed torch still provides ``torch.jit.load``.

If no segmentation model is available the pipeline keeps using the classic
Hough lane finder, so nothing here is required to run main.py.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent
DEFAULT_SEG_MODEL_CANDIDATES = (
    ROOT / "models" / "yolopv2_seg_fp16.onnx",
    ROOT / "models" / "yolopv2_seg.onnx",
    ROOT / "models" / "yolopv2.pt",
)

# YOLOPv2 network input (W, H). 640x384 keeps 16:9 dashcam frames nearly
# unpadded and is what the authors use for inference.
SEG_INPUT_W = 640
SEG_INPUT_H = 384
LANE_LINE_THRESHOLD = 0.5

# Ego-lane fitting.
EGO_LANE_ROWS = 12            # vertices per side of the ego-lane polygon
EGO_MIN_POINTS_PER_SIDE = 6   # lane-line rows needed to trust a side
EGO_MIN_WIDTH_RATIO = 0.18    # lane width at the bottom row, fraction of frame width
EGO_MAX_WIDTH_RATIO = 1.30
LANE_DEPARTURE_RATIO = 0.70   # |offset| beyond this fraction of half-lane -> departing


@dataclass
class SegmentationResult:
    drivable: np.ndarray            # uint8 HxW, 1 = drivable road
    lane_lines: np.ndarray          # uint8 HxW, 1 = lane marking
    ego_polygon: np.ndarray | None  # int32 (2K, 2) canonical lane ring, or None
    ego_ok: bool = False
    lane_offset: float = 0.0        # -1 = on left boundary, +1 = on right boundary
    lane_width_px: float = 0.0
    departure: str = ""            # "", "LEFT" or "RIGHT"
    drivable_ratio: float = 0.0
    curves: list = field(default_factory=list)   # list[LaneCurve]
    meta: dict[str, Any] = field(default_factory=dict)


# ---------------------------------------------------------------------------
# Canonical lane ring helpers
# ---------------------------------------------------------------------------
# A lane polygon with K vertices per side is stored as
#   [L0, R0, R1, ..., R(K-1), L(K-1), ..., L1]
# where L/R are the left/right boundaries ordered top -> bottom. For K = 2 this
# is exactly the legacy 4-point [left-top, right-top, right-bottom, left-bottom]
# corridor used across main.py, so both forms share one code path.

def lane_sides(polygon: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    poly = np.asarray(polygon)
    k = len(poly) // 2
    right = poly[1:k + 1]
    left = np.concatenate([poly[:1], poly[k + 1:][::-1]], axis=0)
    return left, right


def lane_from_sides(left: np.ndarray, right: np.ndarray) -> np.ndarray:
    left = np.asarray(left)
    right = np.asarray(right)
    return np.concatenate([left[:1], right, left[1:][::-1]], axis=0).astype(np.int32)


def _resample_side(side: np.ndarray, k: int) -> np.ndarray:
    side = np.asarray(side, dtype=np.float32)
    if len(side) == k:
        return side
    t_old = np.linspace(0.0, 1.0, len(side))
    t_new = np.linspace(0.0, 1.0, k)
    xs = np.interp(t_new, t_old, side[:, 0])
    ys = np.interp(t_new, t_old, side[:, 1])
    return np.stack([xs, ys], axis=1)


def resample_lane_polygon(polygon: np.ndarray, k: int) -> np.ndarray:
    """Resample a canonical lane ring to K vertices per side."""
    poly = np.asarray(polygon)
    if len(poly) == 2 * k:
        return poly.astype(np.int32)
    left, right = lane_sides(poly)
    return np.rint(lane_from_sides(_resample_side(left, k), _resample_side(right, k))).astype(np.int32)


# ---------------------------------------------------------------------------
# Model wrapper
# ---------------------------------------------------------------------------

def find_segmentation_model(explicit: str | Path | None = None) -> Path | None:
    if explicit:
        p = Path(explicit)
        if not p.is_absolute():
            p = ROOT / p
        return p if p.exists() else None
    for candidate in DEFAULT_SEG_MODEL_CANDIDATES:
        if candidate.exists():
            return candidate
    return None


class RoadSegmenter:
    """Runs YOLOPv2 segmentation and turns its masks into lane geometry."""

    def __init__(self, model_path: str | Path, device: str | None = None) -> None:
        self.model_path = Path(model_path)
        self.backend = ""
        self._session: Any = None
        self._torch_model: Any = None
        self._device = device or "cpu"
        if self.model_path.suffix.lower() == ".onnx":
            self._init_onnx()
        else:
            self._init_torchscript()

    # -- loading -----------------------------------------------------------
    def _init_onnx(self) -> None:
        import onnxruntime as ort  # imported lazily: optional dependency

        available = ort.get_available_providers()
        preferred = []
        if self._device.startswith("cuda") and "CUDAExecutionProvider" in available:
            preferred.append("CUDAExecutionProvider")
        for p in ("DmlExecutionProvider", "CoreMLExecutionProvider"):
            if p in available and not self._device.startswith("cpu"):
                preferred.append(p)
        preferred.append("CPUExecutionProvider")
        opts = ort.SessionOptions()
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        self._session = ort.InferenceSession(str(self.model_path), sess_options=opts, providers=preferred)
        self._input_name = self._session.get_inputs()[0].name
        outputs = [o.name for o in self._session.get_outputs()]
        # Exported model names them; fall back to the last two outputs.
        if "drivable" in outputs and "lane_lines" in outputs:
            self._out_names = ["drivable", "lane_lines"]
        else:
            self._out_names = outputs[-2:]
        self.backend = f"onnxruntime:{self._session.get_providers()[0]}"

    def _init_torchscript(self) -> None:
        import torch

        if not hasattr(torch.jit, "load"):
            raise RuntimeError(
                "This torch build has no torch.jit.load; use models/yolopv2_seg_fp16.onnx instead")
        dev = "cuda" if self._device.startswith("cuda") and torch.cuda.is_available() else "cpu"
        self._torch = torch
        self._torch_dev = dev
        self._torch_model = torch.jit.load(str(self.model_path), map_location=dev).float().eval()
        self.backend = f"torchscript:{dev}"

    # -- inference ---------------------------------------------------------
    @staticmethod
    def _letterbox(frame: np.ndarray) -> tuple[np.ndarray, float, int, int, int, int]:
        h, w = frame.shape[:2]
        r = min(SEG_INPUT_W / w, SEG_INPUT_H / h)
        nw, nh = int(round(w * r)), int(round(h * r))
        resized = cv2.resize(frame, (nw, nh), interpolation=cv2.INTER_LINEAR)
        pad_x = (SEG_INPUT_W - nw) // 2
        pad_y = (SEG_INPUT_H - nh) // 2
        canvas = np.full((SEG_INPUT_H, SEG_INPUT_W, 3), 114, dtype=np.uint8)
        canvas[pad_y:pad_y + nh, pad_x:pad_x + nw] = resized
        return canvas, r, pad_x, pad_y, nw, nh

    def _raw_masks(self, frame: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        canvas, _, px, py, nw, nh = self._letterbox(frame)
        x = canvas[:, :, ::-1].transpose(2, 0, 1)[None].astype(np.float32) / 255.0
        x = np.ascontiguousarray(x)
        if self._session is not None:
            da, ll = self._session.run(self._out_names, {self._input_name: x})
        else:
            torch = self._torch
            with torch.no_grad():
                _, da_t, ll_t = self._torch_model(torch.from_numpy(x).to(self._torch_dev))
            da, ll = da_t.float().cpu().numpy(), ll_t.float().cpu().numpy()
        drivable = (da[0, 1] > da[0, 0]).astype(np.uint8)
        lanes = (ll[0, 0] > LANE_LINE_THRESHOLD).astype(np.uint8)
        drivable = drivable[py:py + nh, px:px + nw]
        lanes = lanes[py:py + nh, px:px + nw]
        h, w = frame.shape[:2]
        drivable = cv2.resize(drivable, (w, h), interpolation=cv2.INTER_NEAREST)
        lanes = cv2.resize(lanes, (w, h), interpolation=cv2.INTER_NEAREST)
        return drivable, lanes

    def segment(self, frame: np.ndarray) -> SegmentationResult:
        drivable, lanes = self._raw_masks(frame)
        # Remove speckle; keep thin lane strokes intact.
        drivable = cv2.morphologyEx(drivable, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
        # Road cannot continue below the bonnet: clear stray "drivable" pixels
        # under the lowest road row in front of the camera.
        span = _drivable_span(drivable, drivable.shape[1] // 2)
        if span is not None and span[1] < drivable.shape[0] - 1:
            drivable[span[1] + 2:, :] = 0
        result = SegmentationResult(drivable=drivable, lane_lines=lanes, ego_polygon=None,
                                    drivable_ratio=float(drivable.mean()))
        poly, ok, info = fit_ego_lane(drivable, lanes)
        result.ego_polygon = poly
        result.ego_ok = ok
        result.meta.update(info)
        result.curves = extract_lane_curves(lanes, poly)
        result.curves += extract_road_edges(drivable, result.curves)
        if poly is not None:
            offset, width = lane_offset(poly, frame.shape[1])
            result.lane_offset = offset
            result.lane_width_px = width
            if ok and abs(offset) > LANE_DEPARTURE_RATIO:
                result.departure = "RIGHT" if offset > 0 else "LEFT"
        return result


# ---------------------------------------------------------------------------
# Geometry from masks
# ---------------------------------------------------------------------------

def _drivable_span(drivable: np.ndarray, centre_x: int) -> tuple[int, int] | None:
    """(top, bottom) rows of the road in front of the camera.

    Looks at a band covering the central 40 % of the frame. The bottom is the
    lowest row with road there, which skips a visible bonnet/hood; walking up,
    gaps of up to a sixth of the frame are bridged so a lead vehicle sitting
    in the lane does not cut the road short.
    """
    h, w = drivable.shape
    half = int(w * 0.2)
    band = drivable[:, max(0, centre_x - half):min(w, centre_x + half)].mean(axis=1) > 0.10
    rows = np.flatnonzero(band)
    if rows.size == 0:
        return None
    bottom = int(rows.max())
    gap_limit = max(2, h // 6)
    top = bottom
    for y in range(bottom, -1, -1):
        if band[y]:
            top = y
        elif top - y > gap_limit:
            break
    return top, bottom


def fit_ego_lane(drivable: np.ndarray, lanes: np.ndarray,
                 k: int = EGO_LANE_ROWS) -> tuple[np.ndarray | None, bool, dict]:
    """Fit the camera's own lane from lane-line and drivable masks.

    Walking up from the bottom row, take the nearest lane-marking pixel on
    each side of a running lane centre; fit x = a*y^2 + b*y + c per side (a
    quadratic follows gentle curves). A side with too few marking pixels is
    replaced by the drivable-area edge. Returns (polygon, confident, info).
    """
    h, w = lanes.shape
    centre = w // 2
    span = _drivable_span(drivable, centre)
    if span is None:
        return None, False, {"reason": "no_road"}
    y_top, y_bottom = span
    # Lane markings beside a close lead vehicle reach further up than the
    # visible tarmac, so let them extend the fitted span.
    central = lanes[:y_bottom + 1, int(w * 0.15):int(w * 0.85)]
    marked = np.flatnonzero(central.sum(axis=1) > 0)
    if marked.size:
        y_top = min(y_top, int(marked.min()))
    y_top = max(int(h * 0.40), y_top)
    if y_bottom - y_top < h * 0.12:
        return None, False, {"reason": "no_road"}

    rows = np.linspace(y_bottom, y_top, 48).astype(int)
    left_pts: list[tuple[int, int]] = []
    right_pts: list[tuple[int, int]] = []
    edge_left: list[tuple[int, int]] = []
    edge_right: list[tuple[int, int]] = []
    c = float(centre)
    for y in rows:
        row = lanes[y]
        ci = int(c)
        # A marking under the running centre is a stop line or crossing, not
        # a lane boundary: skip the row rather than snap a side onto it.
        if row[max(0, ci - 3):ci + 4].any():
            continue
        xs = np.flatnonzero(row)
        lx = xs[xs < c]
        rx = xs[xs > c]
        # Use the inner edge of the nearest stroke on each side.
        if lx.size:
            left_pts.append((int(lx.max()), int(y)))
        if rx.size:
            right_pts.append((int(rx.min()), int(y)))
        if lx.size and rx.size:
            c = 0.7 * c + 0.3 * (lx.max() + rx.min()) / 2.0
        d = np.flatnonzero(drivable[y])
        if d.size:
            edge_left.append((int(d.min()), int(y)))
            edge_right.append((int(d.max()), int(y)))

    def fit(points: list[tuple[int, int]], allow_curve: bool = True) -> np.ndarray | None:
        if len(points) < EGO_MIN_POINTS_PER_SIDE:
            return None
        ys = np.array([p[1] for p in points], dtype=np.float32)
        xs = np.array([p[0] for p in points], dtype=np.float32)
        span = float(ys.max() - ys.min())
        deg = 2 if allow_curve and span > h * 0.2 and len(points) >= 10 else 1
        try:
            coeffs = np.polyfit(ys, xs, deg)
            resid = np.abs(np.polyval(coeffs, ys) - xs)
            keep = resid < max(6.0, np.percentile(resid, 80) * 1.5)
            if keep.sum() >= EGO_MIN_POINTS_PER_SIDE and keep.sum() < len(points):
                ys, xs = ys[keep], xs[keep]
                coeffs = np.polyfit(ys, xs, deg)
        except Exception:
            return None
        if deg == 2:
            # Bound the bend: the quadratic term may move the line by at most
            # 15 % of the frame width across the fitted span, otherwise a
            # crossing or stop line has bent it into nonsense.
            mid = (ys.max() + ys.min()) / 2.0
            bend = abs(coeffs[0]) * ((ys.max() - mid) ** 2)
            if bend > 0.15 * w:
                coeffs = np.polyfit(ys, xs, 1)
        return coeffs

    def shape_ok(lxs: np.ndarray, rxs: np.ndarray) -> bool:
        widths = rxs - lxs
        if widths[-1] <= 0:
            return False
        # Perspective: the lane must not get noticeably wider towards the top.
        return bool(np.all(np.diff(widths) >= -0.04 * w))

    lf = fit(left_pts)
    rf = fit(right_pts)
    sources = {"left": "lane_line" if lf is not None else "road_edge",
               "right": "lane_line" if rf is not None else "road_edge"}
    if lf is None:
        lf = fit(edge_left)
    if rf is None:
        rf = fit(edge_right)
    if lf is None or rf is None:
        return None, False, {"reason": "no_boundaries", **sources}

    # Do not extrapolate a boundary above where its evidence ends: a
    # quadratic swings wildly outside its data.
    used_l = left_pts if sources["left"] == "lane_line" else edge_left
    used_r = right_pts if sources["right"] == "lane_line" else edge_right
    evidence_top = max(min(p[1] for p in used_l), min(p[1] for p in used_r))
    y_top = max(y_top, int(evidence_top))
    if y_bottom - y_top < h * 0.08:
        return None, False, {"reason": "short_evidence", **sources}
    ys = np.linspace(y_top, y_bottom, k)
    lxs = np.polyval(lf, ys)
    rxs = np.polyval(rf, ys)
    if not shape_ok(lxs, rxs):
        # Retry with straight boundaries before giving up.
        pts_l = left_pts if sources["left"] == "lane_line" else edge_left
        pts_r = right_pts if sources["right"] == "lane_line" else edge_right
        lf2, rf2 = fit(pts_l, False), fit(pts_r, False)
        if lf2 is None or rf2 is None:
            return None, False, {"reason": "bad_shape", **sources}
        lf, rf = lf2, rf2
        lxs = np.polyval(lf, ys)
        rxs = np.polyval(rf, ys)
    if np.any(rxs - lxs <= 2):
        # Boundaries cross before the top: trim the rows where they do.
        valid = rxs - lxs > max(4.0, w * 0.02)
        if valid.sum() < 3:
            return None, False, {"reason": "crossed", **sources}
        ys = np.linspace(ys[valid].min(), y_bottom, k)
        lxs = np.polyval(lf, ys)
        rxs = np.polyval(rf, ys)
    if not shape_ok(lxs, rxs):
        return None, False, {"reason": "bad_shape", **sources}
    bottom_width = float(rxs[-1] - lxs[-1])
    if not (w * EGO_MIN_WIDTH_RATIO <= bottom_width <= w * EGO_MAX_WIDTH_RATIO):
        return None, False, {"reason": "implausible_width", **sources}

    lxs = np.clip(lxs, -w, 2 * w)
    rxs = np.clip(rxs, -w, 2 * w)
    left = np.stack([lxs, ys], axis=1)
    right = np.stack([rxs, ys], axis=1)
    polygon = np.rint(lane_from_sides(left, right)).astype(np.int32)
    confident = sources["left"] == "lane_line" or sources["right"] == "lane_line"
    return polygon, confident, sources


def lane_offset(polygon: np.ndarray, frame_w: int) -> tuple[float, float]:
    """Camera position across the lane at the bottom row.

    0 = centred, -1 = on the left boundary, +1 = on the right boundary.
    """
    left, right = lane_sides(polygon)
    lx, rx = float(left[-1][0]), float(right[-1][0])
    width = max(1.0, rx - lx)
    centre = (lx + rx) / 2.0
    return float(np.clip((frame_w / 2.0 - centre) / (width / 2.0), -3.0, 3.0)), width


# ---------------------------------------------------------------------------
# Individual lane-line curves (driver-assist style)
# ---------------------------------------------------------------------------

@dataclass
class LaneCurve:
    points: np.ndarray   # float32 (N, 2), ordered top -> bottom
    role: str = "other"  # "ego_left", "ego_right" or "other"
    dashed: bool = False


def extract_lane_curves(lanes: np.ndarray, ego_polygon: np.ndarray | None = None,
                        max_curves: int = 6) -> list[LaneCurve]:
    """Trace every painted lane line as one smooth curve.

    Scans rows from the bottom up, takes the centre of each marking segment,
    and links segments into chains by position (predicting from the chain's
    slope). Gaps between dashes are bridged, so a dashed line becomes one
    continuous curve. Each chain is fitted with x = f(y) and resampled. Wide,
    flat segments (stop lines, crossings) are ignored. The two curves nearest
    the ego-lane boundaries are tagged ego_left / ego_right.
    """
    h, w = lanes.shape[:2]
    y_lo = int(h * 0.38)
    step = max(2, h // 120)
    gap_rows = max(6, int(h * 0.16 / step))
    max_seg = max(8, int(w * 0.07))
    chains: list[dict] = []

    for y in range(h - 1, y_lo, -step):
        row = lanes[y]
        xs = np.flatnonzero(row)
        if xs.size == 0:
            centres = []
        else:
            breaks = np.flatnonzero(np.diff(xs) > 4)
            starts = np.concatenate([[0], breaks + 1])
            ends = np.concatenate([breaks, [xs.size - 1]])
            centres = [(xs[a] + xs[b]) / 2.0 for a, b in zip(starts, ends)
                       if xs[b] - xs[a] <= max_seg * (0.5 + y / h)]
        # Perspective: tolerance shrinks towards the horizon.
        tol = max(6.0, w * 0.035 * (y / h))
        used = set()
        for ch in sorted(chains, key=lambda c: -len(c["pts"])):
            if ch["closed"]:
                continue
            pts = ch["pts"]
            if len(pts) >= 2:
                (x0, y0), (x1, y1) = pts[-2], pts[-1]
                slope = (x1 - x0) / (y1 - y0) if y1 != y0 else 0.0
                pred = x1 + slope * (y - y1)
            else:
                pred = pts[-1][0]
            best, bd = None, tol * (1 + 0.15 * ch["miss"])
            for i, cx in enumerate(centres):
                if i in used:
                    continue
                d = abs(cx - pred)
                if d < bd:
                    best, bd = i, d
            if best is not None:
                used.add(best)
                pts.append((centres[best], float(y)))
                ch["hits"] += 1
                ch["miss"] = 0
            else:
                ch["miss"] += 1
                ch["gaps"] += 1
                if ch["miss"] > gap_rows:
                    ch["closed"] = True
        for i, cx in enumerate(centres):
            if i not in used:
                chains.append({"pts": [(cx, float(y))], "hits": 1, "miss": 0, "gaps": 0, "closed": False})

    curves: list[LaneCurve] = []
    for ch in chains:
        pts = np.array(ch["pts"], dtype=np.float32)
        if len(pts) < 5:
            continue
        span = pts[:, 1].max() - pts[:, 1].min()
        if span < h * 0.08:
            continue
        deg = 2 if span > h * 0.18 and len(pts) >= 10 else 1
        try:
            coeffs = np.polyfit(pts[:, 1], pts[:, 0], deg)
        except Exception:
            continue
        if deg == 2 and abs(coeffs[0]) * (span / 2) ** 2 > 0.12 * w:
            coeffs = np.polyfit(pts[:, 1], pts[:, 0], 1)
        # Reject near-horizontal fits (a lane line rises steeply in the image).
        if deg == 1 or len(coeffs) == 2:
            if abs(coeffs[-2]) > 3.5:
                continue
        ys = np.linspace(pts[:, 1].min(), pts[:, 1].max(), 14)
        xs = np.polyval(coeffs, ys)
        if np.all((xs < -0.1 * w) | (xs > 1.1 * w)):
            continue
        dashed = ch["gaps"] > 0.25 * (ch["hits"] + ch["gaps"])
        curves.append(LaneCurve(points=np.stack([xs, ys], axis=1).astype(np.float32), dashed=dashed))

    # Longest curves first; drop near-duplicates (both edges of a thick line).
    curves.sort(key=lambda c: -(c.points[-1, 1] - c.points[0, 1]))
    kept: list[LaneCurve] = []
    for c in curves:
        bottom_x = c.points[-1, 0]
        dup = False
        for k in kept:
            ys = np.clip(c.points[:, 1], k.points[0, 1], k.points[-1, 1])
            kx = np.interp(ys, k.points[:, 1], k.points[:, 0])
            if np.median(np.abs(kx - c.points[:, 0])) < max(8.0, w * 0.015):
                dup = True
                break
        if not dup:
            kept.append(c)
        if len(kept) >= max_curves:
            break

    if ego_polygon is not None and len(ego_polygon) >= 4:
        left, right = lane_sides(ego_polygon)
        for side, role in ((left, "ego_left"), (right, "ego_right")):
            side = np.asarray(side, dtype=np.float32)
            best, bd = None, w * 0.05
            for c in kept:
                if c.role != "other":
                    continue
                ys = np.clip(side[:, 1], c.points[0, 1], c.points[-1, 1])
                cx = np.interp(ys, c.points[:, 1], c.points[:, 0])
                d = float(np.median(np.abs(cx - side[:, 0])))
                if d < bd:
                    best, bd = c, d
            if best is not None:
                best.role = role
    return kept


def extract_road_edges(drivable: np.ndarray, lane_curves: list[LaneCurve]) -> list[LaneCurve]:
    """Left/right boundary of the road run in front of the camera (kerbs,
    grass edges), skipped where it just touches the frame border or runs on
    top of an already-traced lane line."""
    h, w = drivable.shape[:2]
    span = _drivable_span(drivable, w // 2)
    if span is None:
        return []
    top, bottom = span
    top = max(top, int(h * 0.40))
    left, right = [], []
    for y in np.linspace(bottom, top, 40).astype(int):
        row = drivable[y]
        c = w // 2
        if not row[c]:
            xs = np.flatnonzero(row)
            if xs.size == 0:
                continue
            c = int(xs[np.argmin(np.abs(xs - c))])
        zl = np.flatnonzero(row[:c] == 0)
        zr = np.flatnonzero(row[c:] == 0)
        lx = int(zl.max()) + 1 if zl.size else 0
        rx = c + int(zr.min()) - 1 if zr.size else w - 1
        if lx > 3:
            left.append((lx, y))
        if rx < w - 4:
            right.append((rx, y))
    out = []
    for pts, sign in ((left, -1.0), (right, 1.0)):
        if len(pts) < 12:
            continue
        a = np.array(pts, np.float32)
        if a[:, 1].max() - a[:, 1].min() < h * 0.15:
            continue
        coeffs = np.polyfit(a[:, 1], a[:, 0], 1)
        # Perspective: a left edge moves left as it comes towards the car
        # (dx/dy < 0), a right edge moves right. Anything else is a guardrail,
        # a parked car's outline or another false edge.
        if coeffs[0] * sign < 0.15:
            continue
        resid = np.abs(np.polyval(coeffs, a[:, 1]) - a[:, 0])
        if np.median(resid) > w * 0.02:
            continue
        ys = np.linspace(a[:, 1].min(), a[:, 1].max(), 14)
        xs = np.polyval(coeffs, ys)
        curve = LaneCurve(points=np.stack([xs, ys], 1).astype(np.float32), role="edge")
        near_line = False
        for c in lane_curves:
            yy = np.clip(ys, c.points[0, 1], c.points[-1, 1])
            if np.median(np.abs(np.interp(yy, c.points[:, 1], c.points[:, 0]) - xs)) < w * 0.03:
                near_line = True
                break
        if not near_line:
            out.append(curve)
    return out


def curves_to_norm(curves: list[LaneCurve], w: int, h: int) -> list[dict]:
    return [{"p": [[round(float(x) / w, 4), round(float(y) / h, 4)] for x, y in c.points],
             "r": {"ego_left": "L", "ego_right": "R", "edge": "E"}.get(c.role, "O"),
             "d": 1 if c.dashed else 0} for c in curves]


# ---------------------------------------------------------------------------
# Rendering
# ---------------------------------------------------------------------------
DRIVABLE_COLOR = (120, 200, 0)      # BGR teal-green
LANE_LINE_COLOR = (60, 230, 255)    # BGR warm yellow
EGO_FILL_TOP = (255, 170, 40)       # BGR azure
EGO_FILL_BOTTOM = (255, 120, 0)
DEPART_COLOR = (40, 40, 255)


def _resize_mask(mask: np.ndarray, shape: tuple[int, int]) -> np.ndarray:
    h, w = shape
    if mask.shape[:2] == (h, w):
        return mask
    return cv2.resize(mask, (w, h), interpolation=cv2.INTER_NEAREST)


def draw_segmentation(frame: np.ndarray, seg: SegmentationResult,
                      ego_polygon: np.ndarray | None = None,
                      ego_visible: bool = True, scale: float = 1.0) -> None:
    """Paint drivable area, lane markings and the ego lane onto ``frame``.

    ``ego_polygon`` should already be in ``frame`` coordinates (the tracked
    polygon from main.py); masks are rescaled to the frame here.
    """
    h, w = frame.shape[:2]
    drivable = _resize_mask(seg.drivable, (h, w)).astype(bool)
    lanes = _resize_mask(seg.lane_lines, (h, w)).astype(bool)

    # Drivable area: light tint so the road is still readable underneath.
    if drivable.any():
        tint = np.empty_like(frame)
        tint[:] = DRIVABLE_COLOR
        frame[drivable] = cv2.addWeighted(frame, 0.72, tint, 0.28, 0)[drivable]

    # Ego lane: vertical gradient fill, stronger near the car.
    if ego_polygon is not None and ego_visible and len(ego_polygon) >= 4:
        mask = np.zeros((h, w), dtype=np.uint8)
        cv2.fillPoly(mask, [ego_polygon.astype(np.int32)], 1)
        # Paint only real road pixels: keeps the fill off the bonnet and off
        # vehicles standing in the lane, which reads as pixel-accurate.
        road = cv2.dilate(drivable.astype(np.uint8), np.ones((9, 9), np.uint8))
        mask &= road
        ys, xs = np.nonzero(mask)
        if ys.size:
            y0, y1 = ys.min(), ys.max()
            t = ((ys - y0) / max(1, y1 - y0)).astype(np.float32)[:, None]
            color_top = np.array(EGO_FILL_TOP, np.float32)
            color_bot = np.array(DEPART_COLOR if seg.departure else EGO_FILL_BOTTOM, np.float32)
            col = color_top * (1 - t) + color_bot * t
            alpha = (0.18 + 0.30 * t)
            px = frame[ys, xs].astype(np.float32)
            frame[ys, xs] = np.clip(px * (1 - alpha) + col * alpha, 0, 255).astype(np.uint8)
        left, right = lane_sides(ego_polygon)
        if ys.size:
            y_max = ys.max()
            left = np.array([p for p in left if p[1] <= y_max + 2] or left)
            right = np.array([p for p in right if p[1] <= y_max + 2] or right)
        thick = max(2, int(round(4 * scale)))
        edge = DEPART_COLOR if seg.departure else (255, 200, 80)
        cv2.polylines(frame, [left.astype(np.int32).reshape(-1, 1, 2)], False, edge, thick, cv2.LINE_AA)
        cv2.polylines(frame, [right.astype(np.int32).reshape(-1, 1, 2)], False, edge, thick, cv2.LINE_AA)
        # Centre guide dashes.
        centre = ((left.astype(np.float32) + right.astype(np.float32)) / 2.0).astype(np.int32)
        for i in range(0, len(centre) - 1, 2):
            cv2.line(frame, tuple(map(int, centre[i])), tuple(map(int, centre[i + 1])),
                     (255, 255, 255), max(1, thick // 2), cv2.LINE_AA)

    # Lane markings on top, fully opaque so they pop.
    if lanes.any():
        frame[lanes] = LANE_LINE_COLOR


EGO_LINE_COLOR = (90, 255, 140)     # BGR green, like driver-assist ego edges
OTHER_LINE_COLOR = (255, 190, 70)   # BGR light blue for neighbouring lanes
ROAD_EDGE_COLOR = (225, 225, 225)   # BGR light grey for kerbs / road edges


def draw_adas_lanes(frame: np.ndarray, seg: SegmentationResult,
                    ego_polygon: np.ndarray | None = None, ego_visible: bool = True,
                    scale: float = 1.0) -> None:
    """Driver-assist style: faint road, subtle ego lane, thin traced lane lines."""
    h, w = frame.shape[:2]
    mh, mw = seg.drivable.shape[:2]
    sx, sy = w / max(1, mw), h / max(1, mh)
    drivable = _resize_mask(seg.drivable, (h, w)).astype(bool)
    if drivable.any():
        tint = np.empty_like(frame)
        tint[:] = DRIVABLE_COLOR
        frame[drivable] = cv2.addWeighted(frame, 0.86, tint, 0.14, 0)[drivable]

    if ego_polygon is not None and ego_visible and len(ego_polygon) >= 4:
        mask = np.zeros((h, w), dtype=np.uint8)
        cv2.fillPoly(mask, [ego_polygon.astype(np.int32)], 1)
        mask &= cv2.dilate(drivable.astype(np.uint8), np.ones((9, 9), np.uint8))
        ys, xs = np.nonzero(mask)
        if ys.size:
            y0, y1 = ys.min(), ys.max()
            t = ((ys - y0) / max(1, y1 - y0)).astype(np.float32)[:, None]
            col = np.array(DEPART_COLOR if seg.departure else EGO_FILL_BOTTOM, np.float32)
            alpha = 0.05 + 0.20 * t
            px = frame[ys, xs].astype(np.float32)
            frame[ys, xs] = np.clip(px * (1 - alpha) + col * alpha, 0, 255).astype(np.uint8)

    base = max(1, int(round(3 * scale)))
    for c in seg.curves:
        pts = c.points * np.array([sx, sy], np.float32)
        ego = c.role in ("ego_left", "ego_right")
        if c.role == "edge":
            color = ROAD_EDGE_COLOR
        else:
            color = (DEPART_COLOR if seg.departure else EGO_LINE_COLOR) if ego else OTHER_LINE_COLOR
        # Thinner towards the horizon, like a perspective-correct line.
        for i in range(len(pts) - 1):
            frac = (pts[i + 1][1] / h)
            thick = max(1, int(round(base * (0.5 + frac) * (1.2 if ego else 0.9))))
            p0 = tuple(int(v) for v in pts[i])
            p1 = tuple(int(v) for v in pts[i + 1])
            cv2.line(frame, p0, p1, color, thick, cv2.LINE_AA)


def draw_lane_hud(frame: np.ndarray, seg: SegmentationResult, scale: float = 1.0,
                  top: int = 0) -> None:
    """Small lane-position gauge in the top-right corner."""
    h, w = frame.shape[:2]
    gw, gh = int(260 * scale), int(64 * scale)
    x0, y0 = w - gw - int(16 * scale), top + int(16 * scale)
    overlay = frame.copy()
    cv2.rectangle(overlay, (x0, y0), (x0 + gw, y0 + gh), (25, 20, 15), -1)
    cv2.addWeighted(overlay, 0.65, frame, 0.35, 0, frame)
    font = cv2.FONT_HERSHEY_SIMPLEX
    status = "LANE OK" if seg.ego_ok and not seg.departure else (
        f"DRIFT {seg.departure}" if seg.departure else "LANE ESTIMATE")
    color = (80, 220, 120) if status == "LANE OK" else (DEPART_COLOR if seg.departure else (0, 190, 255))
    cv2.putText(frame, status, (x0 + int(10 * scale), y0 + int(22 * scale)), font,
                0.55 * scale, color, max(1, int(2 * scale)), cv2.LINE_AA)
    cv2.putText(frame, f"road {seg.drivable_ratio * 100:4.0f}%", (x0 + gw - int(100 * scale), y0 + int(22 * scale)),
                font, 0.45 * scale, (220, 220, 220), 1, cv2.LINE_AA)
    # Gauge bar: -1..+1 maps across the bar.
    bx0, bx1 = x0 + int(14 * scale), x0 + gw - int(14 * scale)
    by = y0 + int(44 * scale)
    cv2.line(frame, (bx0, by), (bx1, by), (120, 120, 120), max(1, int(2 * scale)), cv2.LINE_AA)
    for frac in (0.0, 0.5, 1.0):
        x = int(bx0 + frac * (bx1 - bx0))
        cv2.line(frame, (x, by - int(6 * scale)), (x, by + int(6 * scale)), (180, 180, 180), 1, cv2.LINE_AA)
    off = float(np.clip(seg.lane_offset, -1.0, 1.0))
    mx = int(bx0 + (off + 1) / 2 * (bx1 - bx0))
    cv2.circle(frame, (mx, by), max(4, int(7 * scale)), color, -1, cv2.LINE_AA)


def polygon_to_norm(polygon: np.ndarray | None, w: int, h: int, ndigits: int = 4) -> list[list[float]]:
    if polygon is None:
        return []
    return [[round(float(x) / w, ndigits), round(float(y) / h, ndigits)] for x, y in np.asarray(polygon)]


def mask_to_norm_contours(mask: np.ndarray, max_contours: int = 3, eps_ratio: float = 0.004,
                          min_area_ratio: float = 0.002) -> list[list[list[float]]]:
    """Largest outer contours of a binary mask, simplified and normalised to 0..1."""
    h, w = mask.shape[:2]
    contours, _ = cv2.findContours(mask.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    contours = sorted(contours, key=cv2.contourArea, reverse=True)
    out = []
    for c in contours[:max_contours]:
        if cv2.contourArea(c) < min_area_ratio * w * h:
            continue
        approx = cv2.approxPolyDP(c, eps_ratio * (w + h), True).reshape(-1, 2)
        if len(approx) >= 3:
            out.append([[round(float(x) / w, 4), round(float(y) / h, 4)] for x, y in approx])
    return out


def lane_line_polylines(mask: np.ndarray, max_lines: int = 8) -> list[list[list[float]]]:
    """Lane markings as simplified, normalised polylines (one per stroke)."""
    h, w = mask.shape[:2]
    m = cv2.dilate(mask.astype(np.uint8), np.ones((3, 3), np.uint8))
    contours, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    contours = sorted(contours, key=cv2.contourArea, reverse=True)[:max_lines]
    lines = []
    for c in contours:
        pts = c.reshape(-1, 2)
        if len(pts) < 6:
            continue
        # Collapse the thin stroke outline to its centreline by row.
        ys = pts[:, 1]
        y_lo, y_hi = int(ys.min()), int(ys.max())
        if y_hi - y_lo < h * 0.04:
            continue
        samples = []
        for y in np.linspace(y_lo, y_hi, 8).astype(int):
            row = pts[np.abs(pts[:, 1] - y) <= 2]
            if row.size:
                samples.append([round(float(row[:, 0].mean()) / w, 4), round(float(y) / h, 4)])
        if len(samples) >= 2:
            lines.append(samples)
    return lines
