"""Investigate one recorded alert without changing it.

Three separate things, kept apart on purpose (RoadSense plan, phase 3):

* original  - the recorded decision for one tracked object at one frame, read
  verbatim from the run's detections CSV. Nothing here recomputes it.
* assessment - an independent statistical check of how reliable the evidence
  was, computed ONLY from observations at or before the decision frame (the
  evidence cutoff). It can flag the evidence for review; it can never cancel,
  downgrade or delay the original warning.
* hindsight - observations after the cutoff, served by a separate call and
  labelled as later evidence. They never feed the assessment.
"""

from __future__ import annotations

import statistics

LANE_THRESHOLD = 0.18          # main.py: in_lane = lane_overlap >= 0.18
WINDOW_S = 0.5                 # history window before the decision
MIN_TRACK_FRAMES = 5           # shorter histories are "insufficient"
JUMP = 0.10                    # one-frame overlap jump that warrants review
NEAR = 0.03                    # |overlap - threshold| that counts as borderline
METHOD = "Statistical baseline v1 (0.5 s window, past frames only)"


def _num(v):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if f == f else None  # NaN -> None


def _slim(r: dict) -> dict:
    return {
        "frame": r["frame"], "t": r["t"], "object": r["object"],
        "risk": r["risk"], "action": r["action"],
        "lane_overlap": r.get("lane_overlap"), "in_lane": r.get("in_lane"),
        "ttc_s": r.get("ttc_s"), "distance_m": r.get("distance_m"),
        "distance_method": r.get("distance_method"),
        "box": {"x": r["x"], "y": r["y"], "w": r["w"], "h": r["h"]},
    }


def track_rows(rows: list[dict], track_key: str) -> list[dict]:
    """All rows of one track, one per frame (highest confidence), in order."""
    best: dict[int, dict] = {}
    for r in rows:
        if r.get("track_key") == track_key:
            f = r["frame"]
            if f not in best or (r.get("conf") or 0) > (best[f].get("conf") or 0):
                best[f] = r
    return [best[f] for f in sorted(best)]


def pick_track(rows: list[dict], frame: int) -> str | None:
    """The most severe tracked object at a frame (used when no key is given)."""
    prio = {"SAFE": 0, "CAUTION": 1, "WARNING": 2, "CRITICAL": 3}
    at = [r for r in rows if r["frame"] == frame and r.get("track_key")]
    if not at:
        return None
    return max(at, key=lambda r: (prio.get(r["risk"], 0), r.get("conf") or 0))["track_key"]


def assess(history: list[dict], fps: float, lane_frames: set[int] | None) -> dict:
    """Evidence assessment from the history up to and including the cutoff.

    ``history`` must already stop at the cutoff frame; this function never sees
    later observations, so removing them cannot change its result."""
    cur = history[-1]
    window = max(1, round(WINDOW_S * fps))
    recent = [r for r in history if r["frame"] >= cur["frame"] - window]
    before = recent[:-1]
    reasons: list[dict] = []

    ov = _num(cur.get("lane_overlap"))
    prev_ov = _num(before[-1].get("lane_overlap")) if before else None
    past = [_num(r.get("lane_overlap")) for r in before]
    past = [p for p in past if p is not None]
    median = statistics.median(past) if past else None

    crossings = 0
    seq = [_num(r.get("lane_overlap")) for r in recent]
    seq = [s for s in seq if s is not None]
    for a, b in zip(seq, seq[1:]):
        if (a >= LANE_THRESHOLD) != (b >= LANE_THRESHOLD):
            crossings += 1

    expected = cur["frame"] - recent[0]["frame"] + 1
    gaps = max(0, expected - len(recent))
    methods = {r.get("distance_method") for r in recent if r.get("distance_method")}

    if len(history) < MIN_TRACK_FRAMES:
        reasons.append({"code": "short_track",
                        "text": f"The track has only {len(history)} frame(s) before the decision."})
    if ov is None:
        reasons.append({"code": "no_overlap", "text": "No lane overlap was recorded at the decision frame."})
    if ov is not None and prev_ov is not None and ov - prev_ov >= JUMP:
        reasons.append({"code": "overlap_jump",
                        "text": f"Lane overlap jumped from {prev_ov:.1%} to {ov:.1%} in one frame."})
    if ov is not None and abs(ov - LANE_THRESHOLD) <= NEAR:
        reasons.append({"code": "near_threshold",
                        "text": f"Overlap {ov:.1%} is within {NEAR:.0%} of the {LANE_THRESHOLD:.0%} lane threshold."})
    if crossings >= 2:
        reasons.append({"code": "threshold_flicker",
                        "text": f"Overlap crossed the lane threshold {crossings} times in the last {WINDOW_S} s."})
    if gaps > 2:
        reasons.append({"code": "track_gaps", "text": f"{gaps} frame(s) missing from the track in the last {WINDOW_S} s."})
    if len(methods) > 1:
        reasons.append({"code": "distance_method_changed",
                        "text": "Distance method changed within the window: " + ", ".join(sorted(methods)) + "."})
    lane_exact = None
    if lane_frames is not None:
        lane_exact = cur["frame"] in lane_frames
        if not lane_exact:
            reasons.append({"code": "lane_outline_approximate",
                            "text": "The lane outline was not stored for this exact frame (stored every few frames); "
                                    "the overlap value is the recorded one."})

    review_codes = {"overlap_jump", "near_threshold", "threshold_flicker", "track_gaps", "distance_method_changed"}
    if any(r["code"] in {"short_track", "no_overlap"} for r in reasons):
        status = "insufficient"
        summary = "Not enough evidence to assess this alert."
    elif any(r["code"] in review_codes for r in reasons):
        status = "review"
        summary = "The lane evidence is unstable: a person should check whether the vehicle really entered the lane."
    else:
        status = "stable"
        summary = "The lane evidence was steady before the decision."

    return {
        "status": status,
        "summary": summary,
        "reasons": reasons,
        "method": METHOD,
        "measures": {
            "track_frames_before_cutoff": len(history),
            "window_frames": len(recent),
            "overlap": ov,
            "previous_overlap": prev_ov,
            "median_overlap_before": None if median is None else round(median, 4),
            "threshold": LANE_THRESHOLD,
            "threshold_crossings": crossings,
            "missing_frames": gaps,
            "distance_methods": sorted(methods),
            "lane_outline_exact": lane_exact,
        },
        "note": "This assessment never changes the original warning, its level or its time.",
    }


def encounter(rows: list[dict], frame: int, track_key: str | None, fps: float,
              lane_frames: set[int] | None = None) -> dict | None:
    key = track_key or pick_track(rows, frame)
    if not key:
        return None
    track = track_rows(rows, key)
    history = [r for r in track if r["frame"] <= frame]
    if not history or history[-1]["frame"] != frame:
        return None
    cur = history[-1]
    window = max(1, round(WINDOW_S * fps))
    return {
        "track_key": key,
        "cutoff": {"frame": frame, "t": cur["t"]},
        "original": {
            **_slim(cur),
            "rule_id": cur.get("rule_id"),
            "rule_priority": cur.get("rule_priority"),
            "engine": cur.get("decision_source"),
            "explanation": cur.get("explanation"),
            "confidence": cur.get("conf"),
            "closing_speed_mps": cur.get("closing_speed_mps"),
            "recorded": True,
        },
        "previous": _slim(history[-2]) if len(history) > 1 else None,
        "history": [_slim(r) for r in history if r["frame"] >= frame - window],
        "assessment": assess(history, fps, lane_frames),
    }


def hindsight(rows: list[dict], frame: int, track_key: str, fps: float, ms: int = 200) -> dict:
    """Later evidence after the cutoff, for the explicit Reveal action only."""
    span = max(1, round(ms / 1000.0 * fps))
    later = [r for r in track_rows(rows, track_key) if frame < r["frame"] <= frame + span]
    return {
        "label": "Hindsight",
        "cutoff_frame": frame,
        "interval_ms": ms,
        "until_frame": frame + span,
        "frames": [_slim(r) for r in later],
        "clip_ended": not later,
        "note": "Later evidence. It does not change the original warning or the assessment.",
    }
