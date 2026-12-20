"""Load the real pipeline output (output/*_summary.json + *_detections.csv)
into in-memory structures served by the API."""

from __future__ import annotations

import csv
import hashlib
import json
import math
import re
from collections import defaultdict
from pathlib import Path
from typing import SupportsFloat

ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / "output"
PUBLIC_VIDEOS = ROOT / "frontend" / "public" / "videos"


def clip_id(stem: str) -> str:
    """Stable clip ID from the output file stem.

    IDs used to be ``video_<n>`` by sort position, so importing a file that
    sorts earlier renumbered every clip and a paused replay could jump to a
    different video. The ID now depends only on the clip's own name.
    """
    slug = re.sub(r"[^a-z0-9]+", "_", str(stem).lower()).strip("_") or "clip"
    return f"{slug[:40]}_{hashlib.sha1(str(stem).encode('utf-8')).hexdigest()[:6]}"

LEVELS = ["SAFE", "CAUTION", "WARNING", "CRITICAL"]
LEVEL_PRIORITY = {"SAFE": 0, "CAUTION": 1, "WARNING": 2, "CRITICAL": 3}
LEVEL_WEIGHT = {"SAFE": 0, "CAUTION": 1, "WARNING": 2, "CRITICAL": 3}
# Only red (CRITICAL) decisions raise alerts, chimes and spoken warnings.
ALERT_MIN_PRIORITY = LEVEL_PRIORITY["CRITICAL"]

# Classes that matter for a road-safety dashboard (mirrors the frontend
# generator so counts stay consistent between static and live builds).
RELEVANT_CLASSES = {
    "car", "truck", "bus", "motorcycle", "bicycle", "person",
    "traffic light", "stop sign", "parking meter",
    "pothole", "road crack", "road_crack", "crack",
    "longitudinal", "transverse", "alligator",
}

DISPLAY_NAMES = {
    "road_crack": "road crack",
    "crack": "road crack",
    "longitudinal": "longitudinal crack",
    "transverse": "transverse crack",
    "alligator": "alligator cracking",
}

META = {
    "road_video_1.mp4.MP4": {
        "title": "Urban Traffic and Pedestrian Hazard Detection",
        "location": "City centre, 4-lane arterial",
        "weather": "Heavy rain",
        "raw": "road_video_1.mp4.MP4",
    },
    "road_video_2.mp4.MP4": {
        "title": "Multi-Vehicle Collision Risk and Safety Analysis",
        "location": "Two-lane residential",
        "weather": "Clear",
        "raw": "road_video_2.mp4.MP4",
    },
    "road_video_3.mp4.mp4": {
        "title": "Pothole and Road-Surface Hazard Detection",
        "location": "Dual carriageway",
        "weather": "Night, dry",
        "raw": "road_video_3.mp4.mp4",
    },
}

RAW_EXTENSIONS = (".mp4", ".mov", ".avi", ".mkv", ".MP4", ".MOV")


def resolve_raw_file(stem: str) -> str:
    """Find the real on-disk raw clip for a processed-video stem.

    The summary's ``video`` field can hold a renamed presentation name that does
    not match the actual file, so prefix-match against the clips in videos/."""
    try:
        entries = [p.name for p in (ROOT / "videos").iterdir()
                   if p.suffix in RAW_EXTENSIONS and p.name.startswith(stem)]
    except OSError:
        return stem
    return sorted(entries)[0] if entries else stem


def mmss(seconds: float) -> str:
    seconds = max(0, int(round(seconds)))
    return f"{seconds // 60:02d}:{seconds % 60:02d}"


def _f(value: object, default: float = 0.0) -> float:
    try:
        return float(value) if isinstance(value, (str, bytes, bytearray, SupportsFloat)) else default
    except (TypeError, ValueError):
        return default


def _maybe_float(value: object) -> float | None:
    if value in ("", None):
        return None
    try:
        return round(float(value), 3) if isinstance(value, (str, bytes, bytearray, SupportsFloat)) else None
    except (TypeError, ValueError):
        return None


def _is_ego_row(row: dict, width: int, height: int) -> bool:
    """Defensive page-data filter for outputs generated before the pipeline fix."""
    x1, y1, x2, y2 = (_f(row.get(k)) for k in ("x1", "y1", "x2", "y2"))
    if x2 <= x1 or y2 <= y1 or width <= 0 or height <= 0:
        return False
    roi_x1, roi_x2 = width * 0.25, width * 0.75
    roi_y1 = height * 0.78
    cx, cy = (x1 + x2) / 2, (y1 + y2) / 2
    if roi_x1 <= cx <= roi_x2 and roi_y1 <= cy <= height:
        return True
    ox1, oy1 = max(x1, roi_x1), max(y1, roi_y1)
    ox2, oy2 = min(x2, roi_x2), min(y2, height)
    overlap = max(0.0, ox2 - ox1) * max(0.0, oy2 - oy1)
    return overlap / max(1.0, (x2 - x1) * (y2 - y1)) >= 0.25


def overall_risk(risk_counts: dict) -> str:
    total = sum(risk_counts.values()) or 1
    score = sum(LEVEL_WEIGHT[l] * risk_counts.get(l, 0) for l in LEVEL_WEIGHT) / total
    if score >= 0.60:
        return "CRITICAL"
    if score >= 0.35:
        return "WARNING"
    if score >= 0.15:
        return "CAUTION"
    return "SAFE"


def make_event(row: dict, t: float, duration: float, w: int, h: int) -> dict:
    x1, y1, x2, y2 = (_f(row.get(k)) for k in ("x1", "y1", "x2", "y2"))
    obj = DISPLAY_NAMES.get(row.get("object", ""), row.get("object", "object"))
    conf = _f(row.get("confidence"))
    distance = round(_f(row.get("distance_m")), 1)
    ttc = _maybe_float(row.get("ttc_s"))
    risk = row.get("risk", "SAFE")
    action = row.get("action", "CONTINUE CAREFULLY").replace("_", " ").title()
    return {
        "t": mmss(t),
        "time_s": round(t, 3),
        "frame": int(_f(row.get("frame"))),
        "pct": round(min(100.0, max(0.0, t / duration * 100.0 if duration > 0 else 0.0)), 1),
        "level": risk,
        "object": obj,
        "label": action,
        "action": action.upper(),
        "distance_m": distance,
        "ttc_s": None if ttc is None else round(ttc, 2),
        "confidence": round(conf, 2),
        "boxes": [
            {
                "x": round(x1 / w * 100.0, 1) if w else 0,
                "y": round(y1 / h * 100.0, 1) if h else 0,
                "w": round((x2 - x1) / w * 100.0, 1) if w else 0,
                "h": round((y2 - y1) / h * 100.0, 1) if h else 0,
                "tag": f"{obj} {conf:.0%}",
            }
        ],
        "track_id": _track_id(row.get("track_key")),
        "track_key": row.get("track_key") or None,
        "rule_id": row.get("rule_id") or None,
        "rule_priority": int(_f(row.get("rule_priority"))) if row.get("rule_priority") not in (None, "") else None,
        "engine": row.get("decision_source") or None,
    }


def build_events(rows: list[dict], duration: float, w: int, h: int) -> list[dict]:
    by_frame: dict[int, list[dict]] = defaultdict(list)
    for row in rows:
        try:
            by_frame[int(_f(row["frame"]))].append(row)
        except (KeyError, ValueError):
            continue
    frames = sorted(by_frame)
    events: list[dict] = []
    last_level_prio = -1
    last_time = -999.0
    for frame in frames:
        best = max(
            by_frame[frame],
            key=lambda r: (LEVEL_PRIORITY.get(r.get("risk", "SAFE"), 0), -_f(r.get("ttc_s"), -999), _f(r.get("confidence"))),
        )
        risk = best.get("risk", "SAFE")
        prio = LEVEL_PRIORITY.get(risk, 0)
        t = _f(best.get("video_time_s"))
        if prio > last_level_prio or (prio >= 2 and t - last_time >= 2.0):
            if prio >= 1 or not events:
                events.append(make_event(best, t, duration, w, h))
                last_level_prio = max(last_level_prio, prio)
                last_time = t
                if len(events) >= 12:
                    break
    events.sort(key=lambda e: e["pct"])
    return events


def _track_id(value: object) -> str | None:
    """Expose the stable local identity without leaking stream keys."""
    if not value:
        return None
    return str(value).rsplit(":", 1)[-1] or None


class DataStore:
    """Loads output/ once and exposes structured views for the API."""

    def __init__(self, output: Path = OUTPUT) -> None:
        self.output = output
        self.videos: list[dict] = []
        self.frames: dict[str, list[dict]] = {}
        self.alerts: list[dict] = []
        self._lanes: dict[str, dict | None] = {}
        self.load()

    def load(self) -> None:
        # Reset in place so modules holding references (feed, server) see the
        # reloaded data after a new clip is analysed.
        self.videos.clear()
        self.frames.clear()
        self.alerts.clear()
        self._lanes = {}
        for summary_path in sorted(self.output.glob("*_summary.json")):
            try:
                summary = json.loads(summary_path.read_text(encoding="utf-8"))
            except (json.JSONDecodeError, OSError):
                continue
            try:
                stem = summary_path.name.replace("_summary.json", "")
                raw_name = resolve_raw_file(stem)
                if not raw_name or str(raw_name).lower() == "null" or stem in {"batch", "null"}:
                    continue
                meta = META.get(raw_name, {})
                csv_path = self.output / f"{stem}_detections.csv"
                processed_path = self.output / f"{stem}_advanced.mp4"
                if not csv_path.exists() or not processed_path.exists():
                    continue

                with csv_path.open(newline="", encoding="utf-8") as f:
                    rows = list(csv.DictReader(f))

                clean = []
                for r in rows:
                    obj = r.get("object", "")
                    if obj in RELEVANT_CLASSES or DISPLAY_NAMES.get(obj):
                        r["object"] = DISPLAY_NAMES.get(obj, obj)
                        clean.append(r)

                # Video resolution (used to normalise box coordinates).
                # CSV boxes are in the pipeline's *processing* resolution,
                # which is downscaled from sources wider than 1920 px.
                if summary.get("processing_width") and summary.get("processing_height"):
                    w, h = int(summary["processing_width"]), int(summary["processing_height"])
                else:
                    w, h = self._video_size(stem, int(_f(summary.get("width"), 1280)), 720)
                    if w > 1920:
                        w, h = 1920, int(round(h * 1920 / w))
                source_fps = _f(summary.get("source_fps")) or self._video_fps(raw_name, 30.0)
                clean = [r for r in clean if not _is_ego_row(r, w, h)]
                # Timeline positions must use the clip's real length, not the
                # time of the last detection, or every seek lands early.
                duration = _f(summary.get("duration_s")) or (
                    _f(summary.get("frames")) / source_fps if source_fps else 0.0
                ) or max((_f(r.get("video_time_s")) for r in clean), default=0.0)

                object_counts: dict[str, int] = {}
                risk_counts: dict[str, int] = {}
                for r in clean:
                    object_counts[r["object"]] = object_counts.get(r["object"], 0) + 1
                    rc = r.get("risk", "SAFE")
                    risk_counts[rc] = risk_counts.get(rc, 0) + 1

                # Full counts from the summary include non-relevant ("noise")
                # classes — used as a real false-positive proxy.
                raw_counts = summary.get("object_counts", {})
                noise_counts = {k: v for k, v in raw_counts.items()
                                if k not in RELEVANT_CLASSES
                                and DISPLAY_NAMES.get(k, k) not in object_counts}

                events = build_events(clean, duration, w, h)
                clean_ttc = [_f(r.get("ttc_s"), math.inf) for r in clean]
                minimum_ttc = min((v for v in clean_ttc if math.isfinite(v)), default=None)
                has_alerting_row = any(LEVEL_PRIORITY.get(r.get("risk", "SAFE"), 0) >= 2 for r in clean)
                vid = clip_id(stem)
                video = {
                    "id": vid,
                    "title": meta.get("title", stem.replace("_", " ").title()),
                    "file": f"{stem}_processed.mp4",
                    # Live overlays must use the original camera clip, never the
                    # annotated advanced output used by replay/gallery views.
                    "raw": meta.get("raw", raw_name),
                    "thumb": f"{stem}_thumb.jpg",
                    "location": meta.get("location", "Untagged route"),
                    "weather": meta.get("weather", "Unknown"),
                    "duration": mmss(duration),
                    "duration_s": round(duration, 3),
                    "frames": int(_f(summary.get("frames"))),
                    "source_fps": source_fps,
                    "total_detections": sum(object_counts.values()),
                    "incidents": int(_f(summary.get("incidents"))) if has_alerting_row else 0,
                    "minimum_ttc_s": None if minimum_ttc is None else round(minimum_ttc, 3),
                    # Measured by main.py; None when the run did not record it.
                    "average_processing_fps": (round(_f(summary.get("average_processing_fps")), 2)
                                               if summary.get("average_processing_fps") else None),
                    "processing_seconds": _maybe_float(summary.get("processing_seconds")),
                    "critical_encounters": len({r.get("track_key") or f"row{i}" for i, r in enumerate(clean)
                                                if r.get("risk") == "CRITICAL"}),
                    "processing_seconds": round(_f(summary.get("processing_seconds")), 1),
                    "risk_counts": risk_counts,
                    "object_counts": object_counts,
                    "noise_counts": noise_counts,
                    "overall_risk": overall_risk(risk_counts),
                    "events": events,
                    "raw_name": raw_name,
                    "stem": stem,
                    "models": summary.get("models"),
                    "lane_analysis": summary.get("lane_analysis"),
                    "tracking": summary.get("tracking"),
                    "distance_calibration": summary.get("distance_calibration"),
                    "lanes": f"{stem}_lanes.json" if self._lanes_path(stem) else None,
                }
                self.videos.append(video)
                self.frames[vid] = [self._frame_row(r, w, h) for r in clean]
            except Exception:
                # Skip individual corrupted/incomplete videos so the rest still load
                continue

        # Alerts: only red (CRITICAL) moments, newest first.
        for v in self.videos:
            for e in v["events"]:
                if LEVEL_PRIORITY.get(e["level"], 0) >= ALERT_MIN_PRIORITY:
                    self.alerts.append({
                        "id": f"{v['id']}-{len(self.alerts)}",
                        "video_id": v["id"],
                        "video_title": v["title"],
                        "time": e["t"],
                        "pct": e["pct"],
                        "level": e["level"],
                        "object": e["object"],
                        "label": e["label"],
                        "distance_m": e["distance_m"],
                        "ttc_s": e["ttc_s"],
                        "confidence": e["confidence"],
                        "status": "open",
                        "assignee": None,
                    })
        self.alerts.sort(
            key=lambda a: (LEVEL_PRIORITY.get(a["level"], 0), a["video_id"]),
            reverse=True,
        )

    def lanes(self, video_id: str) -> dict | None:
        """Per-frame pixel road/lane geometry for one video, loaded on demand."""
        if video_id in self._lanes:
            return self._lanes[video_id]
        video = next((v for v in self.videos if v["id"] == video_id), None)
        if video is None or not video.get("lanes"):
            return None
        path = self._lanes_path(video["stem"])
        try:
            data = json.loads(path.read_text(encoding="utf-8")) if path else None
        except (OSError, json.JSONDecodeError):
            data = None
        self._lanes[video_id] = data
        return data

    def _lanes_path(self, stem: str) -> Path | None:
        """Lane geometry for a clip: the pipeline's output, or the copy that
        ships with the frontend (output/ is not in git, so a fresh checkout
        only has the public copy)."""
        for folder in (self.output, PUBLIC_VIDEOS):
            path = folder / f"{stem}_lanes.json"
            if path.exists():
                return path
        return None

    def _video_size(self, stem: str, default_w: int, default_h: int) -> tuple[int, int]:
        try:
            import cv2  # noqa: PLC0415
        except Exception:
            return default_w, default_h
        for name in (f"{stem}_advanced.mp4",):
            path = self.output / name
            if path.exists():
                try:
                    cap = cv2.VideoCapture(str(path))
                    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)) or default_w
                    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)) or default_h
                    cap.release()
                    return w, h
                except Exception:
                    return default_w, default_h
        return default_w, default_h

    def _video_fps(self, raw_name: str, fallback: float = 30.0) -> float:
        """Read source cadence, not the pipeline's processing throughput."""
        try:
            import cv2  # noqa: PLC0415
            path = ROOT / "videos" / raw_name
            cap = cv2.VideoCapture(str(path))
            fps = float(cap.get(cv2.CAP_PROP_FPS))
            cap.release()
            return round(fps, 6) if math.isfinite(fps) and fps > 0 else fallback
        except Exception:
            return fallback

    def _frame_row(self, r: dict, w: int, h: int) -> dict:
        x1, y1, x2, y2 = (_f(r.get(k)) for k in ("x1", "y1", "x2", "y2"))
        ttc = _maybe_float(r.get("ttc_s"))
        return {
            "frame": int(_f(r.get("frame"))),
            "t": round(_f(r.get("video_time_s")), 3),
            "object": DISPLAY_NAMES.get(r.get("object", ""), r.get("object", "")),
            "source": r.get("source", ""),
            "conf": round(_f(r.get("confidence")), 3),
            "x": round(x1 / w * 100.0, 2) if w else 0,
            "y": round(y1 / h * 100.0, 2) if h else 0,
            "w": round((x2 - x1) / w * 100.0, 2) if w else 0,
            "h": round((y2 - y1) / h * 100.0, 2) if h else 0,
            "distance_m": round(_f(r.get("distance_m")), 2),
            "ttc_s": ttc,
            "in_lane": str(r.get("in_lane", "False")).lower() == "true",
            "risk": r.get("risk", "SAFE"),
            "action": r.get("action", "").replace("_", " "),
            "track_id": str(r.get("track_id") or "") or _track_id(r.get("track_key")),
            # Evidence fields for investigating one alert (recorded, never recomputed).
            "track_key": r.get("track_key") or None,
            "lane_overlap": _maybe_float(r.get("lane_overlap")),
            "distance_method": r.get("distance_method") or None,
            "closing_speed_mps": _maybe_float(r.get("closing_speed_mps")),
            "rule_id": r.get("rule_id") or None,
            "rule_priority": int(_f(r.get("rule_priority"))) if r.get("rule_priority") not in (None, "") else None,
            "decision_source": r.get("decision_source") or None,
            "explanation": r.get("explanation") or None,
        }

    def counts(self) -> dict:
        total = {k: 0 for k in LEVELS}
        objects: dict[str, int] = {}
        for v in self.videos:
            for lv in LEVELS:
                total[lv] += v["risk_counts"].get(lv, 0)
            for obj, n in v["object_counts"].items():
                objects[obj] = objects.get(obj, 0) + n
        return {
            "clips": len(self.videos),
            "frames": sum(v["frames"] for v in self.videos),
            "detections": sum(v["total_detections"] for v in self.videos),
            "incidents": sum(v["incidents"] for v in self.videos),
            # Per-frame CRITICAL rows repeat the same object many times; an
            # encounter is one tracked object that reached CRITICAL at least once.
            "critical_rows": sum(v["risk_counts"].get("CRITICAL", 0) for v in self.videos),
            "critical_encounters": sum(v.get("critical_encounters", 0) for v in self.videos),
            "min_ttc": min((v["minimum_ttc_s"] for v in self.videos if v["minimum_ttc_s"]), default=None),
            "avg_fps": _mean([v["average_processing_fps"] for v in self.videos if v.get("average_processing_fps")]),
            "risk_counts": total,
            "object_counts": objects,
        }


def _mean(values: list) -> float | None:
    """Average of measured values, or None when nothing was measured."""
    vals = [float(v) for v in values if v]
    return round(sum(vals) / len(vals), 2) if vals else None


STORE = DataStore()
