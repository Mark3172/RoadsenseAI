"""Site evidence (GET /sites/{id}) and reviewer decisions (POST /reviews).

Only aggregates leave this module: no individual crash records, no trip
endpoints. Observed history and the model forecast are returned separately.
"""

from __future__ import annotations

import json
import threading
import uuid
from collections import Counter
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Iterable

from .core import BAND_LABELS, LookupError_, Network, band_table, time_band

SEVERITIES = ["slight", "serious", "fatal"]
ACTIONS = {"investigate": "Investigate", "defer": "Defer", "request_data": "Request data"}
FILTER_KEYS = ("time_band", "severity", "vehicle", "weather", "day_type")


def _day_type(d: str) -> str:
    return "weekday" if date.fromisoformat(d).weekday() < 5 else "weekend"


def _band_of(bands: list[dict], hhmm: str) -> str:
    h, m = hhmm.split(":")
    return time_band(bands, datetime(2000, 1, 3, int(h), int(m)))


def _suppress(counter: Counter, k: int) -> dict:
    """Hide small non-zero cells (minimum group size agreed with the data owner)."""
    out = {}
    for key, n in counter.items():
        out[key] = None if (k and 0 < n < k) else n
    return out


def site_summary(data: dict, site_id: str, filters: dict | None = None, scenario: str = "standard") -> dict:
    net = Network(data)
    site = net.sites.get(site_id)
    if site is None:
        raise LookupError_(f"unknown site {site_id}")
    filters = {k: v for k, v in (filters or {}).items() if k in FILTER_KEYS and v not in (None, "", "all")}
    ds = net.dataset
    k = int(ds.get("min_group_size", 0) or 0)
    sc = net.scenarios.get(scenario)
    if sc is None:
        raise LookupError_(f"unknown scenario {scenario}")
    uncovered = set(sc.get("uncovered", []))

    rows = [dict(r, time_band=_band_of(net.bands, r["time"]), day_type=_day_type(r["date"]))
            for r in data.get("history", []) if r["site_id"] == site_id]

    # Which filters can be used here (disable those never recorded at this site).
    available = {
        "time_band": [b["id"] for b in net.bands],
        "day_type": ["weekday", "weekend"],
        "severity": [s for s in SEVERITIES if any(r["severity"] == s for r in rows)] or SEVERITIES,
        "vehicle": sorted({r["vehicle"] for r in rows if r.get("vehicle")}),
        "weather": sorted({r["weather"] for r in rows if r.get("weather")}),
    }
    disabled = [key for key in ("vehicle", "weather") if not available[key]]
    ignored = [key for key in filters if key in disabled]

    def keep(r: dict) -> bool:
        for key, want in filters.items():
            if key in disabled:
                continue
            if r.get(key) != want:
                return False
        return True

    picked = [r for r in rows if keep(r)]
    sev = Counter({s: 0 for s in SEVERITIES})
    sev.update(r["severity"] for r in picked)
    weather = Counter((r.get("weather") or "not recorded") for r in picked)

    covered = site.get("covered", True) and site_id not in uncovered
    forecast = []
    for b in net.bands:
        info = band_table(net.sites.values(), b["id"], uncovered)[site_id]
        forecast.append({"time_band": b["id"], "time_band_label": b["label"], **info})

    return {
        "site": {
            "id": site["id"], "name": site["name"], "kind": site["kind"],
            "junction_type": site.get("junction_type"), "road_class": site.get("road_class"),
            "length_m": site.get("length_m"),
            "traffic_volume": site.get("traffic_volume"),
            "traffic_volume_note": None if site.get("traffic_volume") is not None
            else "Unknown: no reliable count of vehicles passing this site",
            "covered": covered,
        },
        "dataset": {
            "id": ds["id"], "kind": ds["kind"], "label": ds.get("label"), "origin": ds.get("origin"),
            "licence": ds.get("licence"), "region": ds.get("region"),
        },
        "history": {
            "source": ds.get("origin"),
            "period": ds.get("history_period"),
            "filters": filters, "filters_available": available,
            "filters_disabled": disabled, "filters_ignored": ignored,
            "total": None if (k and 0 < len(picked) < k) else len(picked),
            "by_severity": _suppress(sev, k),
            "by_time_band": _suppress(Counter(r["time_band"] for r in picked), k),
            "by_vehicle": _suppress(Counter(r["vehicle"] for r in picked if r.get("vehicle")), k),
            "by_weather": _suppress(weather, k),
            "min_group_size": k,
            "note": "Observed reports only. Counts depend on traffic volume and reporting.",
        },
        "forecast": {
            "model_version": ds.get("model_version"), "period": ds.get("forecast_period"),
            "bands": forecast, "covered": covered,
            "note": "Model rank for review planning. It is not an individual's crash probability.",
        },
    }


class ReviewStore:
    """Append-only JSONL store of reviewer decisions. No locations, no trips."""

    def __init__(self, path: Path):
        self.path = Path(path)
        self._lock = threading.Lock()

    def add(self, data: dict, site_id: str, action: str, reason: str, reviewer: str | None = None) -> dict:
        if site_id not in {s["id"] for s in data["sites"]}:
            raise LookupError_(f"unknown site {site_id}")
        if action not in ACTIONS:
            raise ValueError(f"unknown action {action!r}; use one of {', '.join(ACTIONS)}")
        reason = (reason or "").strip()
        if not reason:
            raise ValueError("a reason is required")
        if len(reason) > 1000:
            raise ValueError("reason is too long (1000 characters max)")
        row = {
            "id": uuid.uuid4().hex[:12], "dataset_id": data["dataset"]["id"], "site_id": site_id,
            "action": action, "reason": reason, "reviewer": (reviewer or "reviewer")[:60],
            "created": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        }
        with self._lock:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with self.path.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(row) + "\n")
        return row

    def list(self, site_id: str | None = None) -> list[dict]:
        if not self.path.exists():
            return []
        rows: Iterable[dict] = (json.loads(l) for l in self.path.read_text(encoding="utf-8").splitlines() if l.strip())
        return [r for r in rows if site_id is None or r["site_id"] == site_id]


__all__ = ["ACTIONS", "BAND_LABELS", "ReviewStore", "site_summary"]
