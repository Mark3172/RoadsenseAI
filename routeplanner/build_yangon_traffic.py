"""Build the offline Yangon road network for the estimated-traffic map.

Roads: Overture Maps transportation theme (OpenStreetMap-derived, ODbL), read
anonymously from S3 for central Yangon. Main roads only (motorway to
unclassified), largest connected piece, degree-2 chains merged.

There is no traffic data in this file. The estimated traffic model (speeds by
road type, slow-downs by hour and weekday) lives in MODEL below and is copied
into the JSON so the browser and the docs use the same numbers.

    python -m routeplanner.build_yangon_traffic
"""
from __future__ import annotations

import json
import math
from collections import Counter
from pathlib import Path

from routeplanner import build_real_sample as base

ROOT = Path(__file__).resolve().parent.parent
FRONT = ROOT / "frontend" / "src" / "routeplanner" / "yangon_roads.json"
CACHE = ROOT / "output" / "cache" / "yangon"
AREA = (96.08, 16.76, 96.25, 16.92)  # W, S, E, N: central Yangon
CLASSES = {"motorway", "trunk", "primary", "secondary", "tertiary", "unclassified"}

# Estimated traffic. Assumptions, not measurements: see docs/ROUTE-PLANNER.md.
MODEL = {
    "free_speed_kmh": {"motorway": 55, "trunk": 45, "primary": 40, "secondary": 32, "tertiary": 28, "unclassified": 22},
    # weekday speed multiplier on main roads (trunk/primary/motorway), by hour 0-23
    "weekday_main": [1, 1, 1, 1, 1, 0.95, 0.85, 0.6, 0.5, 0.6, 0.75, 0.75,
                     0.72, 0.75, 0.75, 0.7, 0.6, 0.45, 0.5, 0.65, 0.8, 0.9, 0.95, 1],
    # how strongly each road type feels that slow-down (1 = fully, 0 = not at all)
    "sensitivity": {"motorway": 1, "trunk": 1, "primary": 1, "secondary": 0.8, "tertiary": 0.6, "unclassified": 0.45},
    "weekend_sensitivity": 0.5,
    # downtown (within this radius of Sule Pagoda) is slower 07:00-19:59
    "downtown": {"lat": 16.7748, "lng": 96.1588, "radius_m": 2200, "factor": 0.85, "from_h": 7, "to_h": 19},
    "junction_delay_s": 8,
    "bands": {"free": 0.75, "slow": 0.55, "heavy": 0.4},  # >= free: free flow; >= slow: slow; >= heavy: busy; else heavy
    # patchiness: +/- 15% per road and hour (fixed pseudo-random), and 10% slower
    # next to big junctions, only when the road is already slowed
    "variation": {"spread": 0.15, "busy_junction": 0.9},
}

PLACES = [
    ("sule", "Sule Pagoda (downtown)", 16.7748, 96.1588),
    ("shwedagon", "Shwedagon Pagoda", 16.7983, 96.1497),
    ("uit", "UIT (University of Information Technology), Parami Rd", 16.8559, 96.1353),
    ("uni", "University of Yangon", 16.8296, 96.1350),
    ("hledan", "Hledan Junction", 16.8270, 96.1290),
    ("junction-city", "Junction City", 16.7795, 96.1530),
    ("kandawgyi", "Kandawgyi Lake", 16.7930, 96.1620),
    ("myaynigone", "Myaynigone", 16.8030, 96.1360),
    ("thamine", "Thamine Junction", 16.8590, 96.1250),
    ("insein", "Insein", 16.8900, 96.1020),
    ("airport", "Yangon International Airport", 16.9073, 96.1332),
]


def build() -> dict:
    base.AREA = AREA
    base.DRIVE_CLASSES = CLASSES
    seg, _ = base.fetch_overture(CACHE)
    ways = base.read_roads(seg)
    edges, loc, _, _ = base.build_graph(ways)

    used = {e["from"] for e in edges} | {e["to"] for e in edges}
    ids = {n: i for i, n in enumerate(sorted(used, key=lambda n: (loc[n][1], loc[n][0])))}
    nodes = [[round(loc[n][0], 5), round(loc[n][1], 5)] for n in sorted(ids, key=ids.get)]
    out_edges = []
    for e in edges:
        pts = [[round(p[0], 5), round(p[1], 5)] for p in e["pts"]]
        pts = [p for i, p in enumerate(pts) if i == 0 or p != pts[i - 1]]
        out_edges.append({
            "a": ids[e["from"]], "b": ids[e["to"]], "len": round(e["length"]), "cls": e["highway"],
            **({"name": e["name"]} if e["name"] else {}), **({"oneway": 1} if e["oneway"] else {}),
            **({"max": round(e["speed"])} if e["speed"] else {}), "pts": pts,
        })

    def nearest(lat, lng):
        return min(range(len(nodes)), key=lambda i: (nodes[i][0] - lat) ** 2 + ((nodes[i][1] - lng) * math.cos(math.radians(lat))) ** 2)

    def split_at_nearest_vertex(lat, lng):
        """Give a place its own node: split the nearest road at its closest shape point."""
        best = None
        for ei, e in enumerate(out_edges):
            for k, p in enumerate(e["pts"]):
                d = base.haversine((lat, lng), tuple(p))
                if best is None or d < best[0]:
                    best = (d, ei, k)
        _, ei, k = best
        e = out_edges[ei]
        if k == 0:
            return e["a"]
        if k == len(e["pts"]) - 1:
            return e["b"]
        nodes.append(list(e["pts"][k]))
        n = len(nodes) - 1
        p1, p2 = e["pts"][: k + 1], e["pts"][k:]
        l1 = round(sum(base.haversine(tuple(x), tuple(y)) for x, y in zip(p1, p1[1:])))
        out_edges[ei] = {**e, "b": n, "pts": p1, "len": max(1, l1)}
        out_edges.insert(ei + 1, {**e, "a": n, "pts": p2, "len": max(1, e["len"] - l1)})
        return n

    places = []
    for pid, name, lat, lng in PLACES:
        if not (AREA[1] <= lat <= AREA[3] and AREA[0] <= lng <= AREA[2]):
            continue
        n = nearest(lat, lng)
        if base.haversine((lat, lng), tuple(nodes[n])) > 100:
            n = split_at_nearest_vertex(lat, lng)
        places.append({"id": pid, "name": name, "lat": lat, "lng": lng, "node": n,
                       "snap_m": round(base.haversine((lat, lng), tuple(nodes[n])))})

    return {
        "dataset": {
            "id": "yangon-roads-estimated", "region": "Central Yangon, Myanmar",
            "roads": "Overture Maps transportation theme (OpenStreetMap contributors, ODbL)",
            "overture_release": base.OVERTURE_RELEASE, "bbox": AREA,
            "traffic": "Estimated by RoadSense from road type, hour and weekday. Not measured or live traffic.",
            "classes": dict(Counter(e["cls"] for e in out_edges)),
        },
        "model": MODEL, "places": places, "nodes": nodes, "edges": out_edges,
    }


def main() -> None:
    data = build()
    FRONT.write_text(json.dumps(data, separators=(",", ":"), ensure_ascii=False))
    print(f"{len(data['nodes'])} nodes, {len(data['edges'])} edges, {FRONT.stat().st_size / 1e6:.2f} MB -> {FRONT}")
    for p in data["places"]:
        print(f"  {p['name']}: snapped {p['snap_m']} m")


if __name__ == "__main__":
    main()
