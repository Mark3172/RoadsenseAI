"""ByteTrack identity assignment for ego-filtered detections.

main.extract() runs plain ``model.predict`` so the camera car's own bonnet can
be removed *before* any tracker sees it.  Previously that meant no tracker IDs
at all: every object was keyed by a coarse 40 px grid cell, so a car changed
identity whenever its box crossed a cell edge, resetting its Kalman filter,
distance smoothing and TTC history.

This module feeds the filtered boxes to Ultralytics' BYTETracker directly:

* real, persistent track IDs (one tracker per video and per model);
* ByteTrack's second association keeps a track alive through frames where the
  detector's confidence dips below the reporting threshold (occlusion, blur,
  night), instead of the object blinking out;
* a confidence-weighted class vote per track, so a vehicle flickering between
  ``car`` and ``truck`` keeps one label (the width prior used for distance
  depends on the label, so flicker also caused distance jumps).
"""
from __future__ import annotations

from collections import Counter, defaultdict
from dataclasses import dataclass
from types import SimpleNamespace

import numpy as np

try:  # Ultralytics is a hard dependency of the pipeline, but keep import lazy-safe.
    from ultralytics.trackers.byte_tracker import BYTETracker
except Exception:  # pragma: no cover - exercised only without ultralytics
    BYTETracker = None  # type: ignore[assignment]

# Detections down to this confidence may extend an existing track; only
# detections at or above the model's normal threshold can start a new one.
LOW_CONFIDENCE_FLOOR = 0.15
TRACK_BUFFER_S = 1.0     # how long a lost track may be re-found
MATCH_THRESH = 0.8       # ByteTrack IoU-cost gate (1 - IoU)


def _ensure_lap() -> None:
    """ByteTrack's assignment step needs the `lap` package (see requirements.txt)."""
    try:
        import lap  # noqa: F401
    except ImportError:  # same auto-install Ultralytics does inside model.track()
        from ultralytics.utils.checks import check_requirements
        check_requirements("lap>=0.5.12")


class _Detections:
    """Minimal numpy-backed results object accepted by BYTETracker.update."""

    def __init__(self, xyxy: np.ndarray, conf: np.ndarray, cls: np.ndarray) -> None:
        self.xyxy = xyxy.astype(np.float32).reshape(-1, 4)
        self.conf = conf.astype(np.float32).reshape(-1)
        self.cls = cls.astype(np.float32).reshape(-1)
        xy = (self.xyxy[:, :2] + self.xyxy[:, 2:]) / 2.0
        wh = self.xyxy[:, 2:] - self.xyxy[:, :2]
        self.xywh = np.concatenate([xy, wh], axis=1)

    def __len__(self) -> int:
        return len(self.conf)

    def __getitem__(self, index) -> "_Detections":
        return _Detections(self.xyxy[index], self.conf[index], self.cls[index])


@dataclass
class TrackedBox:
    index: int        # index into the boxes passed to assign()
    track_id: int
    name: str         # class label after the per-track vote


class ObjectTracker:
    """One ByteTrack instance plus per-track class votes."""

    def __init__(self, high_thresh: float, frame_rate: float = 30.0,
                 low_thresh: float | None = None) -> None:
        if BYTETracker is None:
            raise RuntimeError("ultralytics BYTETracker is unavailable")
        _ensure_lap()
        low = min(LOW_CONFIDENCE_FLOOR, high_thresh) if low_thresh is None else low_thresh
        args = SimpleNamespace(
            track_high_thresh=float(high_thresh),
            track_low_thresh=float(low),
            new_track_thresh=float(high_thresh),
            track_buffer=max(5, int(round(TRACK_BUFFER_S * max(1.0, frame_rate)))),
            match_thresh=MATCH_THRESH,
            fuse_score=True,
        )
        self.low_thresh = float(low)
        self._tracker = BYTETracker(args)
        self._votes: dict[int, Counter] = defaultdict(Counter)

    def assign(self, boxes: list[tuple[int, int, int, int]], confidences: list[float],
               names: list[str]) -> list[TrackedBox]:
        """Return the boxes ByteTrack confirmed this frame, with their IDs."""
        if boxes:
            labels = sorted(set(names))
            cls = np.array([labels.index(n) for n in names], dtype=np.float32)
            dets = _Detections(np.asarray(boxes, dtype=np.float32),
                               np.asarray(confidences, dtype=np.float32), cls)
        else:
            dets = _Detections(np.zeros((0, 4)), np.zeros(0), np.zeros(0))
        out = self._tracker.update(dets)
        tracked: list[TrackedBox] = []
        seen: set[int] = set()
        for row in np.asarray(out).reshape(-1, 8):
            idx = int(row[7])
            if idx < 0 or idx >= len(boxes) or idx in seen:
                continue
            seen.add(idx)
            tid = int(row[4])
            votes = self._votes[tid]
            votes[names[idx]] += float(confidences[idx])
            tracked.append(TrackedBox(index=idx, track_id=tid, name=votes.most_common(1)[0][0]))
        return tracked


class TrackerRegistry:
    """Trackers keyed by (video stream, model source)."""

    def __init__(self) -> None:
        self._trackers: dict[tuple[str, str], ObjectTracker] = {}
        self.frame_rate = 30.0

    def get(self, stream_id: str, source: str, high_thresh: float) -> ObjectTracker:
        key = (stream_id, source)
        tracker = self._trackers.get(key)
        if tracker is None:
            tracker = ObjectTracker(high_thresh, self.frame_rate)
            self._trackers[key] = tracker
        return tracker

    def reset(self, frame_rate: float | None = None) -> None:
        self._trackers.clear()
        if frame_rate:
            self.frame_rate = float(frame_rate)


TRACKERS = TrackerRegistry()
