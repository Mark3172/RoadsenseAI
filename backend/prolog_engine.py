"""Prolog risk engine wrapper for the dashboard (trace, what-if simulator).

The decision always comes from the resolver defined in expert_system.pl
(``decision_with_priority/5``: highest risk level first, then the highest rule
priority within that level), the same resolver the pipeline in main.py uses.

When SWI-Prolog (pyswip) is missing or a query fails, a Python mirror of the
same candidate rules and conflict resolution runs instead. The response then
says so: ``engine`` names the engine that actually produced the decision and
``fallback_reason`` explains why Prolog was not used. A valid Prolog result is
never replaced by the mirror.

Queries are serialised with a lock and the temporary ``observation/6`` fact is
removed before and after each query, so two simultaneous requests can never see
each other's facts or rule traces.
"""

from __future__ import annotations

import hashlib
import math
import threading
from pathlib import Path

try:
    from pyswip import Prolog
except Exception:  # pragma: no cover - environment dependent
    Prolog = None  # type: ignore[misc, assignment]

ROOT = Path(__file__).resolve().parent.parent
PROLOG_FILE = ROOT / "expert_system.pl"

ENGINE_PROLOG = "SWI-Prolog"
ENGINE_FALLBACK = "Python fallback"

# Class names as atoms, exactly as the facts in expert_system.pl.
PERSON = {"person"}
VEHICLE = {"car", "truck", "bus", "motorcycle", "bicycle"}
ROAD_DAMAGE = {"pothole", "road_crack", "crack"}
ANIMAL = {"dog", "cat", "cow", "horse", "sheep", "bird"}
OBSTACLE = {"tree", "fallen_tree", "obstacle", "cone", "barrier", "debris", "log", "branch"}
TRAFFIC_CONTROL = {"traffic_light", "stop_sign", "parking_meter"}

RISK_RANK = {"CRITICAL": 4, "WARNING": 3, "CAUTION": 2, "SAFE": 1}


def atom(text: str) -> str:
    """Same atom normalisation as main.py: 'traffic light' -> traffic_light."""
    value = "".join(c if c.isalnum() else "_" for c in str(text).lower()).strip("_")
    return value if value and not value[0].isdigit() else f"object_{value or 'unknown'}"


def _ttc(d: dict) -> float:
    t = d.get("ttc_s")
    try:
        t = float(t)
    except (TypeError, ValueError):
        return 999.0
    return max(0.0, t) if math.isfinite(t) else 999.0


def _band(d: dict, ttc: float, dist: float, ratio: float) -> bool:
    return _ttc(d) <= ttc or float(d.get("distance_m", 999.0)) <= dist or float(d.get("ratio", 0.0)) >= ratio


def _lane(d: dict) -> bool:
    return bool(d.get("in_lane")) and float(d.get("conf", 0.0)) >= 0.30


def _close(d: dict) -> bool:
    return _lane(d) and _band(d, 1.5, 3.0, 0.52)


def _medium(d: dict) -> bool:
    return _lane(d) and _band(d, 3.0, 7.0, 0.32)


def _early(d: dict) -> bool:
    return _lane(d) and _band(d, 5.0, 14.0, 0.17)


def _cls(d: dict) -> str:
    return atom(d.get("object", "object"))


# Mirror of the candidate/4 and rule_priority/2 clauses in expert_system.pl.
# rule_id and priority are the Prolog ones; tests check they stay in step.
RULES = [
    {"rule_id": "brake_immediately_person_ahead", "level": "CRITICAL", "priority": 100,
     "action": "brake_immediately_person_ahead", "label": "Brake immediately: person ahead",
     "when": "person in lane with TTC <= 1.5 s, distance <= 3 m, or box >= 52% of frame height",
     "advice": "BRAKE IMMEDIATELY. A pedestrian is directly in your path.",
     "match": lambda d: _close(d) and _cls(d) in PERSON},
    {"rule_id": "brake_and_avoid_road_damage", "level": "CRITICAL", "priority": 95,
     "action": "brake_and_avoid_road_damage", "label": "Brake and avoid road damage",
     "when": "pothole or crack in lane with TTC <= 1.5 s, distance <= 3 m, or box >= 52% of frame height",
     "advice": "BRAKE AND AVOID. The road damage is close enough to damage a wheel or cause loss of control.",
     "match": lambda d: _close(d) and _cls(d) in ROAD_DAMAGE},
    {"rule_id": "brake_and_avoid_obstacle", "level": "CRITICAL", "priority": 94,
     "action": "brake_and_avoid_obstacle", "label": "Brake and avoid obstacle",
     "when": "obstacle (tree, debris, barrier, cone) in lane with TTC <= 1.5 s, distance <= 3 m, or box >= 52%",
     "advice": "BRAKE AND AVOID. An obstacle is blocking your lane.",
     "match": lambda d: _close(d) and _cls(d) in OBSTACLE},
    {"rule_id": "brake_now_object_too_close", "level": "CRITICAL", "priority": 90,
     "action": "brake_now_object_too_close", "label": "Brake now: object too close",
     "when": "any object in lane with TTC <= 1.5 s, distance <= 3 m, or box >= 52% of frame height",
     "advice": "BRAKE NOW. The object is too close to continue at current speed.",
     "match": _close},
    {"rule_id": "animal_warning", "level": "WARNING", "priority": 65,
     "action": "slow_down_animal_ahead", "label": "Slow down: animal ahead",
     "when": "animal in lane with TTC <= 3 s, distance <= 7 m, or box >= 32% of frame height",
     "advice": "SLOW DOWN. An animal is ahead in your lane.",
     "match": lambda d: _medium(d) and _cls(d) in ANIMAL},
    {"rule_id": "road_damage_warning", "level": "WARNING", "priority": 62,
     "action": "slow_down_and_prepare_to_avoid_road_damage", "label": "Slow down and prepare to avoid road damage",
     "when": "pothole or crack in lane with TTC <= 3 s, distance <= 7 m, or box >= 32% of frame height",
     "advice": "SLOW DOWN and prepare to avoid the pothole or crack.",
     "match": lambda d: _medium(d) and _cls(d) in ROAD_DAMAGE},
    {"rule_id": "obstacle_warning", "level": "WARNING", "priority": 61,
     "action": "slow_down_and_prepare_to_avoid_obstacle", "label": "Slow down and prepare to avoid obstacle",
     "when": "obstacle in lane with TTC <= 3 s, distance <= 7 m, or box >= 32% of frame height",
     "advice": "SLOW DOWN and prepare to avoid the obstacle.",
     "match": lambda d: _medium(d) and _cls(d) in OBSTACLE},
    {"rule_id": "vehicle_following_distance", "level": "WARNING", "priority": 60,
     "action": "slow_down_and_increase_following_distance", "label": "Slow down and increase following distance",
     "when": "vehicle in lane with TTC <= 3 s, distance <= 7 m, or box >= 32% of frame height",
     "advice": "SLOW DOWN and increase your following distance.",
     "match": lambda d: _medium(d) and _cls(d) in VEHICLE},
    {"rule_id": "generic_warning", "level": "WARNING", "priority": 55,
     "action": "slow_down_hazard_ahead", "label": "Slow down: hazard ahead",
     "when": "any object in lane with TTC <= 3 s, distance <= 7 m, or box >= 32% of frame height",
     "advice": "SLOW DOWN. A hazard is ahead in your lane.",
     "match": _medium},
    {"rule_id": "observe_traffic_control", "level": "CAUTION", "priority": 45,
     "action": "observe_traffic_control", "label": "Observe traffic control",
     "when": "traffic light or stop sign in lane with confidence >= 0.30",
     "advice": "Watch for signals or stops.",
     "match": lambda d: _lane(d) and _cls(d) in TRAFFIC_CONTROL},
    {"rule_id": "caution_object_in_vehicle_lane", "level": "CAUTION", "priority": 40,
     "action": "caution_object_in_vehicle_lane", "label": "Caution: object in vehicle lane",
     "when": "object in lane with TTC <= 5 s, distance <= 14 m, or box >= 17% of frame height",
     "advice": "CAUTION. Stay alert and reduce speed slightly.",
     "match": _early},
    {"rule_id": "object_outside_vehicle_lane", "level": "SAFE", "priority": 25,
     "action": "object_outside_vehicle_lane", "label": "Object outside vehicle lane",
     "when": "object is not inside the detected driving lane",
     "advice": "Recorded but not treated as an immediate threat.",
     "match": lambda d: not bool(d.get("in_lane"))},
    {"rule_id": "object_at_safe_distance", "level": "SAFE", "priority": 20,
     "action": "object_at_safe_distance", "label": "Object at safe distance",
     "when": "no higher-priority rule matched",
     "advice": "Road clear. Continue carefully.",
     "match": lambda d: True},
]
RULES_BY_ID = {r["rule_id"]: r for r in RULES}


def _rule_source(rule_id: str) -> str:
    """The candidate/4 clause for a rule, read from expert_system.pl."""
    try:
        text = PROLOG_FILE.read_text(encoding="utf-8")
    except OSError:
        return ""
    for block in text.split("\n\n"):
        code = "\n".join(line for line in block.splitlines() if not line.lstrip().startswith("%")).strip()
        if code.startswith("candidate(") and f", {rule_id}," in code.split(":-")[0]:
            return code
    return ""


def rule_version() -> str:
    """Short content hash of expert_system.pl, stored with every trace."""
    try:
        return hashlib.sha1(PROLOG_FILE.read_bytes()).hexdigest()[:10]
    except OSError:
        return "unavailable"


def mirror_resolve(d: dict) -> tuple[dict, list[dict]]:
    """Python mirror of resolve_decision/5: every matching rule is a candidate,
    the winner is the highest risk rank, then the highest priority."""
    fired = [r for r in RULES if r["match"](d)]
    fired.sort(key=lambda r: (RISK_RANK[r["level"]], r["priority"]), reverse=True)
    return fired[0], fired


class PrologEngine:
    def __init__(self, path: Path = PROLOG_FILE) -> None:
        self.path = path
        self.available = False
        self.prolog = None
        self.load_error = ""
        self._lock = threading.Lock()
        if Prolog is None:
            self.load_error = "pyswip / SWI-Prolog is not installed"
        elif not path.exists():
            self.load_error = f"{path.name} not found"
        else:
            try:
                self.prolog = Prolog()
                self.prolog.consult(str(path.resolve()).replace("\\", "/"))
                self.available = True
            except Exception as exc:  # pragma: no cover - environment dependent
                self.prolog = None
                self.load_error = f"could not load {path.name}: {exc}"

    @property
    def engine_name(self) -> str:
        return ENGINE_PROLOG if self.available else ENGINE_FALLBACK

    def _fact(self, d: dict) -> str:
        def num(key: str, default: float) -> float:
            try:
                v = float(d.get(key, default))
            except (TypeError, ValueError):
                return default
            return v if math.isfinite(v) else default

        return (
            f"observation({atom(d.get('object', 'object'))},{num('distance_m', 999.0):.3f},"
            f"{_ttc(d):.3f},{str(bool(d.get('in_lane'))).lower()},"
            f"{num('conf', 0.0):.3f},{num('ratio', 0.0):.3f})"
        )

    def _query(self, d: dict) -> tuple[dict, list[dict]]:
        """Run the Prolog resolver. Raises on any failure (caller falls back)."""
        assert self.prolog is not None
        fact = self._fact(d)
        with self._lock:
            list(self.prolog.query("retractall(observation(_,_,_,_,_,_))"))
            try:
                list(self.prolog.query(f"assertz({fact})"))
                win = list(self.prolog.query(
                    "decision_with_priority(Level,Action,RuleID,Explanation,Priority)"))
                if not win:
                    raise RuntimeError("decision_with_priority/5 returned no solution")
                fired = list(self.prolog.query("triggered_rule(Level,_,RuleID,Explanation,Priority)"))
            finally:
                list(self.prolog.query("retractall(observation(_,_,_,_,_,_))"))
        w = win[0]
        winner = {
            "rule_id": str(w["RuleID"]), "level": str(w["Level"]).upper(),
            "action": str(w["Action"]), "priority": int(w["Priority"]),
            "explanation": str(w["Explanation"]),
        }
        rules = [{"priority": int(r["Priority"]), "level": str(r["Level"]).upper(),
                  "rule_id": str(r["RuleID"]), "explanation": str(r["Explanation"])} for r in fired]
        rules.sort(key=lambda r: (RISK_RANK.get(r["level"], 0), r["priority"]), reverse=True)
        return winner, rules

    def decide(self, d: dict) -> tuple[str, str]:
        """Return (level, action) for a detection dict."""
        t = self.trace(d)
        return t["level"], t["action"]

    def trace(self, d: dict, force_fallback_reason: str | None = None) -> dict:
        """Decision plus the rule trace and the engine that actually ran.

        ``force_fallback_reason`` simulates a failed query (used by tests and
        the reference-case checks)."""
        engine, reason = ENGINE_PROLOG, None
        winner = fired = None
        if not self.available:
            engine, reason = ENGINE_FALLBACK, self.load_error or "SWI-Prolog unavailable"
        elif force_fallback_reason:
            engine, reason = ENGINE_FALLBACK, force_fallback_reason
        else:
            try:
                winner, fired = self._query(d)
            except Exception as exc:
                engine, reason = ENGINE_FALLBACK, f"Prolog query failed: {exc}"
        if winner is None:
            rule, matched = mirror_resolve(d)
            winner = {"rule_id": rule["rule_id"], "level": rule["level"], "action": rule["action"],
                      "priority": rule["priority"], "explanation": rule["advice"]}
            fired = [{"priority": r["priority"], "level": r["level"], "rule_id": r["rule_id"],
                      "explanation": r["label"]} for r in matched]

        meta = RULES_BY_ID.get(winner["rule_id"], {})
        ttc = d.get("ttc_s")
        return {
            "object": d.get("object", "object"),
            "confidence": round(float(d.get("conf", 0.0)), 3),
            "distance_m": round(float(d.get("distance_m", 0.0)), 2),
            "ttc_s": None if ttc is None else round(float(ttc), 3),
            "in_lane": bool(d.get("in_lane", False)),
            "box_height_ratio": round(float(d.get("ratio", 0.0)), 3),
            "level": winner["level"],
            "action": winner["action"],
            "rule": winner["rule_id"],
            "rule_label": meta.get("label", winner["rule_id"].replace("_", " ")),
            "priority": winner["priority"],
            "when": meta.get("when", ""),
            "advice": meta.get("advice", winner["explanation"]),
            "explanation": winner["explanation"],
            "code": _rule_source(winner["rule_id"]),
            "triggered": fired or [],
            "engine": engine,
            "fallback_reason": reason,
            "rule_version": rule_version(),
        }


ENGINE = PrologEngine()
