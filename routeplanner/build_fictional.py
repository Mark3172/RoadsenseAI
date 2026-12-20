"""Build the fictional RoadSense campus network (the page-1 acceptance trip).

Everything in the generated file is invented for the competition demo. It tests
routing logic only and says nothing about real roads, real crashes or model
accuracy.

    python -m routeplanner.build_fictional

writes routeplanner/data/fictional_campus.json and an identical copy at
frontend/src/routeplanner/fictional_campus.json (the dashboard's offline copy),
plus a copy of routeplanner/data/datasets.json for the offline Data sources tab.
"""

from __future__ import annotations

import json
import random
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "routeplanner" / "data" / "fictional_campus.json"
FRONT = ROOT / "frontend" / "src" / "routeplanner" / "fictional_campus.json"
REGISTRY = ROOT / "routeplanner" / "data" / "datasets.json"
FRONT_REGISTRY = ROOT / "frontend" / "src" / "routeplanner" / "datasets.json"

DATASET = {
    "id": "fictional-campus-v1",
    "kind": "fictional",
    "label": "Fictional demo",
    "origin": "Invented by the RoadSense team for the competition demo",
    "licence": "CC0 (demo data, no real records)",
    "region": "Fictional campus corridor",
    "history_period": {"start": "2025-10-01", "end": "2026-09-30"},
    "forecast_period": "2026-Q4",
    "model_version": "demo-forecast-0.1 (hand-set values, not a trained model)",
    "min_group_size": 0,
    "predictions_enabled": True,
    "timezone": "+06:30",
}

TIME_BANDS = [
    {"id": "night", "label": "Night 7 pm-6 am", "start": "19:00", "end": "06:00"},
    {"id": "am_peak", "label": "Morning 6-9 am", "start": "06:00", "end": "09:00"},
    {"id": "midday", "label": "Daytime 9 am-4 pm", "start": "09:00", "end": "16:00"},
    {"id": "pm_peak", "label": "Evening 4-7 pm", "start": "16:00", "end": "19:00"},
]
BANDS = [b["id"] for b in TIME_BANDS]

PLACES = [
    {"id": "home", "label": "Home (fictional)", "node": "H", "supported": True},
    {"id": "campus", "label": "Campus (fictional)", "node": "CAMP", "supported": True},
    {"id": "market", "label": "Market (not in demo)", "node": None, "supported": False},
    {"id": "hospital", "label": "Hospital (not in demo)", "node": None, "supported": False},
]

# SVG coordinates on a 100 x 100 canvas.
NODES = {
    "H": [4, 50], "J1": [15, 50], "X": [33, 47], "Y": [58, 53], "Z": [82, 50], "CAMP": [96, 50],
    "B1": [24, 27], "W": [46, 16], "B2": [68, 22],
    "C1": [26, 76], "C2": [48, 86], "C3": [70, 78],
}
JUNCTIONS = {
    # id: (name, junction type, road class)
    "J1": ("Junction J1", "T", "collector"),
    "X": ("Junction X", "crossroads", "arterial"),
    "Y": ("Junction Y", "roundabout", "arterial"),
    "Z": ("Junction Z", "crossroads", "arterial"),
    "W": ("Junction W", "crossroads", "collector"),
    "B1": ("Junction B1", "T", "collector"),
    "B2": ("Junction B2", "T", "collector"),
    "C1": ("Junction C1", "T", "local"),
    "C2": ("Junction C2", "T", "local"),
    "C3": ("Junction C3", "T", "local"),
}

# (from, to, metres, seconds, road class). Route edges are exact so that
# A = 8.0 km / 20 min, B = 8.6 km / 22 min, C = 9.1 km / 24 min.
EDGES = [
    ("H", "J1", 800, 120, "collector"),
    ("J1", "X", 1800, 270, "arterial"),
    ("X", "Y", 2400, 360, "arterial"),
    ("Y", "Z", 2000, 300, "arterial"),
    ("Z", "CAMP", 1000, 150, "collector"),
    ("J1", "B1", 1500, 240, "collector"),
    ("B1", "W", 1600, 240, "collector"),
    ("W", "B2", 1900, 300, "collector"),
    ("B2", "Z", 1800, 270, "collector"),
    ("J1", "C1", 1800, 270, "local"),
    ("C1", "C2", 1900, 300, "local"),
    ("C2", "C3", 1900, 300, "local"),
    ("C3", "Z", 1700, 300, "local"),
    # Background streets: shown on the hotspot layer, not used by the routes.
    ("B1", "X", 1300, 210, "local"),
    ("W", "Y", 2200, 330, "local"),
    ("Y", "C2", 1900, 300, "local"),
    ("C3", "CAMP", 2900, 420, "local"),
]

ROUTES = [
    {"id": "A", "label": "Fastest", "path": ["H", "J1", "X", "Y", "Z", "CAMP"]},
    {"id": "B", "label": "Balanced", "path": ["H", "J1", "B1", "W", "B2", "Z", "CAMP"]},
    {"id": "C", "label": "Fewest flags", "path": ["H", "J1", "C1", "C2", "C3", "Z", "CAMP"]},
]

# Sites that sit in the top tenth of forecast counts for each band.
HIGH = {
    "am_peak": {"Z": 2.8, "X": 2.4, "W": 2.2, "Y": 2.1},
    "midday": {"Z": 2.3, "X": 2.0, "S-W-Y-1": 2.1, "S-Y-C2-2": 2.0},
    "pm_peak": {"Z": 2.6, "Y": 2.3, "W": 2.0, "S-B1-X-1": 2.1},
    "night": {"Z": 2.0, "X": 2.2, "S-C3-CAMP-1": 2.4, "S-Y-C2-1": 2.1},
}
UNCOVERED = {"S-C3-CAMP-2"}  # one background section without reporting coverage
SCENARIOS = {
    "standard": {"label": "Standard demo", "uncovered": [], "closed_routes": []},
    "missing_coverage": {
        "label": "Missing coverage on route C",
        "uncovered": ["S-C1-C2-2"],
        "closed_routes": [],
    },
    "single_route": {
        "label": "Only one route available (B and C closed)",
        "uncovered": [],
        "closed_routes": ["B", "C"],
    },
}


def section_ids(a: str, b: str) -> list[str]:
    return [f"S-{a}-{b}-1", f"S-{a}-{b}-2"]


def build() -> dict:
    rng = random.Random(20261220)
    sites: list[dict] = []
    for jid, (name, jtype, rclass) in JUNCTIONS.items():
        sites.append({
            "id": jid, "kind": "junction", "name": name, "node": jid,
            "junction_type": jtype, "road_class": rclass,
            "traffic_volume": None, "covered": True,
        })
    edges = []
    for a, b, metres, seconds, rclass in EDGES:
        ids = section_ids(a, b)
        half_m, half_s = metres // 2, seconds // 2
        for i, sid in enumerate(ids):
            sites.append({
                "id": sid, "kind": "section", "name": f"{a}-{b} section {i + 1}",
                "edge": f"{a}-{b}", "part": i, "length_m": half_m if i == 0 else metres - half_m,
                "junction_type": None, "road_class": rclass,
                "traffic_volume": None, "covered": sid not in UNCOVERED,
            })
        edges.append({"id": f"{a}-{b}", "from": a, "to": b, "length_m": metres,
                      "seconds": seconds, "sections": ids,
                      "section_seconds": [half_s, seconds - half_s]})
    for s in sites:
        base = 0.55 + rng.random() * 0.75 if s["kind"] == "junction" else 0.05 + rng.random() * 0.9
        fc = {}
        for band in BANDS:
            scale = {"am_peak": 1.0, "midday": 0.8, "pm_peak": 0.95, "night": 0.6}[band]
            fc[band] = round(HIGH[band].get(s["id"], base * scale * (0.8 + 0.4 * rng.random())), 2)
        s["forecast"] = fc
    return {
        "dataset": DATASET, "time_bands": TIME_BANDS, "places": PLACES, "nodes": NODES,
        "sites": sites, "edges": edges, "routes": ROUTES, "scenarios": SCENARIOS,
        "history": build_history(rng),
    }


def _weekday_dates(rng: random.Random, n: int, weekday: bool) -> list[date]:
    start = date(2025, 10, 1)
    out = []
    while len(out) < n:
        d = start + timedelta(days=rng.randrange(365))
        if (d.weekday() < 5) == weekday:
            out.append(d)
    return sorted(out)


def build_history(rng: random.Random) -> list[dict]:
    """Fictional crash records. Only aggregates ever leave the server."""
    vehicles = ["car", "motorcycle", "bus", "truck", "bicycle"]
    rows: list[dict] = []

    def add(site, d, hhmm, severity, vehicle, weather):
        rows.append({"id": f"F{len(rows) + 1:04d}", "site_id": site, "date": d.isoformat(),
                     "time": hhmm, "severity": severity, "vehicle": vehicle, "weather": weather})

    # Junction Z: weekday mornings, four slight and two serious (page-3 card).
    for i, (sev, veh, wx) in enumerate([
        ("slight", "motorcycle", "dry"), ("slight", "car", "rain"), ("serious", "motorcycle", "rain"),
        ("slight", "car", "dry"), ("serious", "bus", "dry"), ("slight", "motorcycle", None),
    ]):
        d = _weekday_dates(rng, 1, True)[0]
        add("Z", d, f"0{6 + i % 3}:{rng.choice(['05', '20', '35', '50'])}", sev, veh, wx)
    for _ in range(3):  # other times of day at Z
        d = _weekday_dates(rng, 1, rng.random() < 0.7)[0]
        add("Z", d, rng.choice(["12:40", "17:15", "21:05"]), "slight", rng.choice(vehicles), rng.choice(["dry", "rain"]))
    plan = {"X": 5, "Y": 4, "W": 4, "J1": 1, "B1": 1, "C2": 1}
    for site, n in plan.items():
        for _ in range(n):
            d = _weekday_dates(rng, 1, rng.random() < 0.8)[0]
            hh = rng.choice([6, 7, 8, 8, 10, 13, 17, 18, 22])
            sev = "serious" if rng.random() < 0.25 else "slight"
            # Weather was not recorded at W (its filter is disabled).
            wx = None if site == "W" else rng.choice(["dry", "dry", "rain"])
            add(site, d, f"{hh:02d}:{rng.choice(['10', '25', '40', '55'])}", sev, rng.choice(vehicles), wx)
    return rows


def main() -> None:
    data = build()
    text = json.dumps(data, indent=1, ensure_ascii=False) + "\n"
    for path in (OUT, FRONT):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
        print(f"wrote {path.relative_to(ROOT)}")
    FRONT_REGISTRY.write_text(REGISTRY.read_text(encoding="utf-8"), encoding="utf-8")
    print(f"wrote {FRONT_REGISTRY.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
