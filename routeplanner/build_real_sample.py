"""Build the real public sample for Safer Routes: University of Leeds area, UK.

Inputs (all open data):
  * Roads: Overture Maps transportation theme (segments + connectors), which
    is built from OpenStreetMap. Read straight from the public Overture
    bucket on AWS (s3://overturemaps-us-west-2, no account needed). ODbL,
    (c) OpenStreetMap contributors.
  * STATS19 reported injury collisions, Department for Transport
    (data.dft.gov.uk, road-accidents-safety-data). Open Government Licence v3.

    pip install osmium networkx
    pip install pyarrow shapely networkx
    python -m routeplanner.build_real_sample

It reads the Overture area straight from AWS and downloads STATS19 2021-2024
into output/cache/ (or pass --stats19 FILE ... to use files you already have).

Writes routeplanner/data/leeds_campus.json and the dashboard copy in
frontend/src/routeplanner/. Rankings use the historical baseline (prior
counts per time band), not the model: the model has not been shown to beat
that baseline on this data, and a ranking is never a personal crash risk.
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import urllib.request
from collections import Counter, defaultdict
from datetime import date, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "routeplanner" / "data" / "leeds_campus.json"
FRONT = ROOT / "frontend" / "src" / "routeplanner" / "leeds_campus.json"
CACHE = ROOT / "output" / "cache"
STATS19_URL = "https://data.dft.gov.uk/road-accidents-safety-data/dft-road-casualty-statistics-collision-{year}.csv"
YEARS = [2021, 2022, 2023, 2024]
HISTORY_START, HISTORY_END = date(2022, 1, 1), date(2024, 12, 31)  # ranking window: last 3 years

DRIVE = {"trunk", "trunk_link", "primary", "primary_link", "secondary", "secondary_link",
         "tertiary", "tertiary_link", "unclassified", "residential", "living_street"}
# Urban speeds well below the limit, plus a fixed delay per junction: no live traffic.
SPEED_KMH = {"trunk": 28, "trunk_link": 22, "primary": 26, "secondary": 24, "tertiary": 22,
             "unclassified": 18, "residential": 16, "living_street": 10}
JUNCTION_DELAY_S = 6
SECTION_MAX_M = 200
MATCH_JUNCTION_M = 25
MATCH_SECTION_M = 30

TIME_BANDS = [
    {"id": "night", "label": "Night 7 pm-6 am", "start": "19:00", "end": "06:00"},
    {"id": "am_peak", "label": "Morning 6-9 am", "start": "06:00", "end": "09:00"},
    {"id": "midday", "label": "Daytime 9 am-4 pm", "start": "09:00", "end": "16:00"},
    {"id": "pm_peak", "label": "Evening 4-7 pm", "start": "16:00", "end": "19:00"},
]


def band_of(hhmm: str) -> str:
    h = int(hhmm.split(":")[0])
    return "am_peak" if 6 <= h < 9 else "midday" if 9 <= h < 16 else "pm_peak" if 16 <= h < 19 else "night"


def haversine(a, b) -> float:
    lat1, lon1, lat2, lon2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 6371000 * 2 * math.asin(math.sqrt(h))


def fetch(url: str, dest: Path) -> Path:
    if not dest.exists():
        dest.parent.mkdir(parents=True, exist_ok=True)
        print(f"downloading {url}")
        urllib.request.urlretrieve(url, dest)
    return dest


# ──────────────────────────────────────────────────────────────── roads
OVERTURE_RELEASE = "2026-12-16.0"
AREA = (-1.580, 53.795, -1.530, 53.822)  # W, S, E, N: Woodhouse and the University of Leeds
DRIVE_CLASSES = {"motorway", "trunk", "primary", "secondary", "tertiary", "unclassified",
                 "residential", "living_street"}


def fetch_overture(dest: Path) -> tuple[Path, Path]:
    """Cut the area out of Overture's transportation theme (anonymous S3 read)."""
    import pyarrow.compute as pc
    import pyarrow.dataset as pads
    import pyarrow.fs as pafs
    import pyarrow.parquet as pq

    out = (dest / "overture-segment.parquet", dest / "overture-connector.parquet")
    if all(p.exists() for p in out):
        return out
    dest.mkdir(parents=True, exist_ok=True)
    fs = pafs.S3FileSystem(anonymous=True, region="us-west-2")
    w, s, e, n = AREA
    for typ, path in zip(("segment", "connector"), out):
        d = pads.dataset(f"overturemaps-us-west-2/release/{OVERTURE_RELEASE}/theme=transportation/type={typ}/",
                         filesystem=fs, format="parquet")
        f = ((pc.field("bbox", "xmin") < e) & (pc.field("bbox", "xmax") > w)
             & (pc.field("bbox", "ymin") < n) & (pc.field("bbox", "ymax") > s))
        print(f"reading Overture {typ}s")
        pq.write_table(d.to_table(filter=f), path)
    return out


def _car_rule(rule: dict) -> bool:
    when = rule.get("when") or {}
    modes = when.get("mode")
    return (not when.get("using") and not when.get("recognized") and not when.get("during")
            and (modes is None or any(m in modes for m in ("motor_vehicle", "car", "vehicle"))))


def read_roads(segments: Path) -> list[dict]:
    """Drivable Overture segments as way-like records with connector nodes."""
    import pyarrow.parquet as pq
    from shapely import wkb

    ways = []
    for r in pq.read_table(segments).to_pylist():
        if r["subtype"] != "road" or r["class"] not in DRIVE_CLASSES:
            continue
        rules = [x for x in (r.get("access_restrictions") or []) if x["access_type"] == "denied" and _car_rule(x)]
        if any(not (x.get("when") or {}).get("heading") for x in rules):
            continue  # no cars at all
        heading = {(x.get("when") or {}).get("heading") for x in rules}
        line = wkb.loads(r["geometry"])
        coords = [(lat, lon) for lon, lat in line.coords]
        speed = None
        for sl in r.get("speed_limits") or []:
            mx = sl.get("max_speed") or {}
            if mx.get("value"):
                speed = mx["value"] * (1.609 if mx.get("unit") == "mph" else 1)
        conns = sorted(r.get("connectors") or [], key=lambda c: c["at"])
        ways.append({"id": r["id"], "highway": r["class"], "name": (r.get("names") or {}).get("primary"),
                     "oneway": "yes" if "backward" in heading else "-1" if "forward" in heading else None,
                     "maxspeed_kmh": speed, "coords": coords, "connectors": conns,
                     "osm": next((x["record_id"] for x in r.get("sources") or [] if x.get("record_id")), None)})
    return ways


def _cut(coords, at0, at1):
    """Sub-polyline between two linear-reference positions (0..1)."""
    seg = [haversine(p, q) for p, q in zip(coords, coords[1:])]
    total = sum(seg) or 1
    pts, acc = [], 0.0

    def point(target):
        a = 0.0
        for i, d in enumerate(seg):
            if a + d >= target or i == len(seg) - 1:
                t = 0 if d == 0 else min(1, max(0, (target - a) / d))
                return (coords[i][0] + (coords[i + 1][0] - coords[i][0]) * t,
                        coords[i][1] + (coords[i + 1][1] - coords[i][1]) * t)
            a += d
        return coords[-1]

    lo, hi = at0 * total, at1 * total
    pts.append(point(lo))
    for i, d in enumerate(seg):
        acc += d
        if lo < acc < hi:
            pts.append(coords[i + 1])
    pts.append(point(hi))
    return pts


def build_graph(ways: list[dict]):
    """Split segments at their connectors; each piece is an edge between two connectors."""
    loc, names, use = {}, defaultdict(set), Counter()
    edges = []
    for w in ways:
        cs = w["connectors"]
        if len(cs) < 2:
            continue
        for k, (c0, c1) in enumerate(zip(cs, cs[1:])):
            pts = _cut(w["coords"], c0["at"], c1["at"])
            length = sum(haversine(p, q) for p, q in zip(pts, pts[1:]))
            if length < 1:
                continue
            a, b = c0["connector_id"], c1["connector_id"]
            loc.setdefault(a, pts[0])
            loc.setdefault(b, pts[-1])
            for c in (a, b):
                use[c] += 1
                if w["name"]:
                    names[c].add(w["name"])
            reverse = w["oneway"] == "-1"
            if reverse:
                a, b, pts = b, a, pts[::-1]
            edges.append({"way": w["osm"] or w["id"][:8], "part": k, "from": a, "to": b, "pts": pts,
                          "length": length, "highway": w["highway"], "name": w["name"],
                          "oneway": w["oneway"] is not None, "speed": w["maxspeed_kmh"]})
    # Keep the largest connected piece of road network only.
    import networkx as nx
    U = nx.Graph()
    U.add_edges_from((e["from"], e["to"]) for e in edges)
    keep = max(nx.connected_components(U), key=len)
    edges = contract([e for e in edges if e["from"] in keep])
    loc = {n: p for n, p in loc.items() if n in keep}
    return edges, loc, names, use


def contract(edges: list[dict]) -> list[dict]:
    """Join road pieces through nodes that only link two pieces (no real junction)."""
    edges = [dict(e) for e in edges]
    while True:
        inc = defaultdict(list)
        for i, e in enumerate(edges):
            inc[e["from"]].append(i)
            inc[e["to"]].append(i)
        merged = False
        dead = set()
        for n, ids in inc.items():
            if len(ids) != 2 or ids[0] in dead or ids[1] in dead or ids[0] == ids[1]:
                continue
            e1, e2 = edges[ids[0]], edges[ids[1]]
            if e1["oneway"] != e2["oneway"] or e1["highway"] != e2["highway"]:
                continue
            if not e1["oneway"]:
                if e1["to"] != n:
                    e1 = {**e1, "from": e1["to"], "to": e1["from"], "pts": e1["pts"][::-1]}
                if e2["from"] != n:
                    e2 = {**e2, "from": e2["to"], "to": e2["from"], "pts": e2["pts"][::-1]}
            else:
                if e1["from"] == n and e2["to"] == n:
                    e1, e2 = e2, e1
                if not (e1["to"] == n and e2["from"] == n):
                    continue
            if e1["from"] == e2["to"]:
                continue  # would make a loop
            edges[ids[0]] = {**e1, "to": e2["to"], "pts": e1["pts"] + e2["pts"][1:],
                             "length": e1["length"] + e2["length"], "name": e1["name"] or e2["name"],
                             "speed": min(x for x in (e1["speed"], e2["speed"], 999) if x)}
            dead.add(ids[1])
            merged = True
        edges = [e for i, e in enumerate(edges) if i not in dead]
        if not merged:
            return edges


def split_polyline(pts, n):
    """Cut a polyline into n pieces of equal length."""
    seg = [haversine(p, q) for p, q in zip(pts, pts[1:])]
    total = sum(seg)
    out, cur, acc, i = [], [pts[0]], 0.0, 0
    for k in range(1, n):
        target = total * k / n
        while acc + seg[i] < target:
            acc += seg[i]
            i += 1
            cur.append(pts[i])
        t = (target - acc) / seg[i] if seg[i] else 0
        p = (pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t)
        cur.append(p)
        out.append(cur)
        cur = [p]
    cur += pts[i + 1:]
    out.append(cur)
    return out


# ──────────────────────────────────────────────────────────────── crashes
WEATHER = {"1": "fine", "4": "fine", "2": "rain", "5": "rain", "3": "snow", "6": "snow", "7": "fog"}
SEVERITY = {"1": "fatal", "2": "serious", "3": "slight"}


def read_crashes(paths: list[Path], bbox) -> tuple[list[dict], dict]:
    lat0, lat1, lon0, lon1 = bbox
    rows, seen, dup, bad = [], set(), 0, 0
    for p in paths:
        with open(p, newline="", encoding="utf-8-sig") as fh:
            for r in csv.DictReader(fh):
                try:
                    lat, lon = float(r["latitude"]), float(r["longitude"])
                except (TypeError, ValueError):
                    bad += 1
                    continue
                if not (lat0 <= lat <= lat1 and lon0 <= lon <= lon1):
                    continue
                cid = r.get("collision_index") or r.get("accident_index")
                if cid in seen:
                    dup += 1
                    continue
                seen.add(cid)
                d = datetime.strptime(r["date"], "%d/%m/%Y").date()
                rows.append({"id": cid, "lat": lat, "lon": lon, "date": d.isoformat(), "time": r["time"][:5],
                             "severity": SEVERITY.get(r.get("collision_severity") or r.get("accident_severity"), "slight"),
                             "weather": WEATHER.get(r.get("weather_conditions", "")),
                             "junction": (r.get("junction_detail") or "0") not in ("0", "-1", "99")})
    return rows, {"duplicates_removed": dup, "missing_location": bad}


def nearest_on_segment(p, a, b):
    """Distance in metres from p to segment ab (local flat approximation)."""
    kx = 111320 * math.cos(math.radians(p[0]))
    ky = 110540
    ax, ay, bx, by, px, py = a[1] * kx, a[0] * ky, b[1] * kx, b[0] * ky, p[1] * kx, p[0] * ky
    dx, dy = bx - ax, by - ay
    t = 0 if dx == dy == 0 else max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


# ──────────────────────────────────────────────────────────────── build
# Named trips. Coordinates are approximate and snap to the nearest drivable junction.
PLACES = [
    ("hyde-park", "Hyde Park Corner", 53.8189, -1.5644),
    ("parkinson", "University of Leeds (Parkinson Building)", 53.8083, -1.5530),
    ("lgi", "Leeds General Infirmary", 53.8020, -1.5520),
    ("burley", "Burley Road (Kirkstall Road end)", 53.8020, -1.5720),
    ("arena", "Leeds Arena (Claypit Lane)", 53.8040, -1.5420),
]
TRIPS = [("hyde-park", "lgi"), ("burley", "parkinson"), ("arena", "hyde-park")]


def build(segments: Path, stats19: list[Path]) -> dict:
    import networkx as nx

    ways = read_roads(segments)
    raw_edges, loc, names, use = build_graph(ways)
    lats = [p[0] for p in loc.values()]
    lons = [p[1] for p in loc.values()]
    bbox = (min(lats), max(lats), min(lons), max(lons))

    deg = Counter()
    for e in raw_edges:
        deg[e["from"]] += 1
        deg[e["to"]] += 1
    # Junction sites: connectors where three or more road pieces meet, numbered west to east.
    junction_nodes = sorted((n for n, d in deg.items() if d >= 3), key=lambda n: (loc[n][1], loc[n][0]))
    jid = {n: f"J{i + 1}" for i, n in enumerate(junction_nodes)}
    other = sorted((n for n in deg if n not in jid), key=lambda n: (loc[n][1], loc[n][0]))
    nid = {n: f"N{i + 1}" for i, n in enumerate(other)}
    node_key = lambda n: jid.get(n) or nid[n]  # noqa: E731

    kx = math.cos(math.radians((bbox[0] + bbox[1]) / 2))
    scale = 90 / max((bbox[3] - bbox[2]) * kx, bbox[1] - bbox[0])

    def xy(p):
        return [round(5 + (p[1] - bbox[2]) * kx * scale, 1), round(5 + (bbox[1] - p[0]) * scale, 1)]

    nodes = {node_key(n): xy(loc[n]) for n in deg}
    sites, edges, section_geom = [], [], {}
    for n in junction_nodes:
        nm = sorted(names[n])
        sites.append({"id": jid[n], "kind": "junction", "short": jid[n],
                      "name": " / ".join(nm[:2]) if nm else f"Unnamed junction {jid[n]}",
                      "node": jid[n], "lat": round(loc[n][0], 6), "lon": round(loc[n][1], 6),
                      "junction_type": "junction", "road_class": None, "traffic_volume": None, "covered": True})
    for e in raw_edges:
        n_sec = max(1, math.ceil(e["length"] / SECTION_MAX_M))
        pieces = split_polyline(e["pts"], n_sec) if n_sec > 1 else [e["pts"]]
        speed = min(SPEED_KMH.get(e["highway"], 18), 0.6 * (e["speed"] or 999)) / 3.6
        ids, secs = [], []
        for k, piece in enumerate(pieces):
            sid = f"S{len(section_geom) + 1}"
            length = sum(haversine(p, q) for p, q in zip(piece, piece[1:]))
            ids.append(sid)
            secs.append(max(1, round(length / speed)))
            section_geom[sid] = piece
            geo = [xy(p) for p in piece]
            geo = [g for i, g in enumerate(geo) if i == 0 or g != geo[i - 1]]
            sites.append({"id": sid, "kind": "section",
                          "name": f"{e['name'] or e['highway'].replace('_', ' ').title()} ({sid})",
                          "length_m": round(length), "road_class": e["highway"], "geometry": geo})
        if e["to"] in jid:
            secs[-1] += JUNCTION_DELAY_S
        edges.append({"id": f"{node_key(e['from'])}-{node_key(e['to'])}", "from": node_key(e["from"]),
                      "to": node_key(e["to"]), "length_m": round(e["length"]), "seconds": sum(secs),
                      "sections": ids, "section_seconds": secs, "oneway": e["oneway"],
                      "name": e["name"], "road_class": e["highway"]})
    seen_e = Counter()
    for e in edges:  # unique IDs when two pieces join the same pair of junctions
        seen_e[e["id"]] += 1
        if seen_e[e["id"]] > 1:
            e["id"] = f"{e['id']}~{seen_e[e['id']]}"

    crashes, stats = read_crashes(stats19, (bbox[0], bbox[1], bbox[2], bbox[3]))
    history, unmatched = [], 0
    for c in crashes:
        p = (c["lat"], c["lon"])
        dj, site = min(((haversine(p, loc[n]), jid[n]) for n in junction_nodes), default=(1e9, None))
        if dj > MATCH_JUNCTION_M:
            d, s = min(((min(nearest_on_segment(p, a, b) for a, b in zip(g, g[1:])), sid)
                        for sid, g in section_geom.items()), default=(1e9, None))
            site = s if d <= MATCH_SECTION_M else None
        if site is None:
            unmatched += 1
            continue
        history.append({"id": c["id"], "site_id": site, "date": c["date"], "time": c["time"],
                        "severity": c["severity"], "vehicle": None, "weather": c["weather"]})

    window = [r for r in history if HISTORY_START.isoformat() <= r["date"] <= HISTORY_END.isoformat()]
    counts = Counter((r["site_id"], band_of(r["time"])) for r in window)
    for s in sites:
        s["forecast"] = {b["id"]: round(counts[(s["id"], b["id"])] / 12, 3) for b in TIME_BANDS}

    places, routes = choose_trips(nx, edges, nodes, loc, node_key, deg)
    first = routes[0]
    return {
        "dataset": {
            "id": "leeds-campus-real", "kind": "public_sample",
            "label": "Real sample: University of Leeds area (UK)",
            "origin": "STATS19 reported injury collisions (Department for Transport) matched to "
                      "Overture Maps / OpenStreetMap roads",
            "licence": "STATS19: Open Government Licence v3.0. Roads: ODbL, (c) OpenStreetMap contributors, Overture Maps",
            "region": "Woodhouse and Leeds city centre edge, UK",
            "history_period": {"start": HISTORY_START.isoformat(), "end": HISTORY_END.isoformat()},
            "forecast_period": "next quarter, estimated from 2022-2024 counts",
            "model_version": "historical baseline: reported injury collisions per quarter, 2022-2024, same time band",
            "min_group_size": 0, "predictions_enabled": True, "timezone": "+00:00",
            "drive_times": "Estimated from road class and speed limit plus 6 s per junction. No live traffic.",
            "overture_release": OVERTURE_RELEASE,
            "crashes_in_area": len(crashes), "crashes_matched": len(history), "crashes_unmatched": unmatched,
            "crashes_in_window": len(window), **stats,
            "default_trip": {"origin": first["origin"], "destination": first["destination"],
                             "date": "2025-03-03", "time": "17:30", "detour": 2},
            "bbox": [round(v, 6) for v in bbox],
        },
        "time_bands": TIME_BANDS, "places": places, "nodes": nodes, "sites": sites, "edges": edges,
        "routes": routes,
        "scenarios": {"standard": {"label": "Real data as published", "uncovered": [], "closed_routes": []}},
        "history": window,  # the dated records behind the ranking
    }


def choose_trips(nx, edges, nodes, loc, node_key, deg, k=3):
    G = nx.DiGraph()
    for e in edges:
        for a, b in ([(e["from"], e["to"])] + ([] if e["oneway"] else [(e["to"], e["from"])])):
            if not G.has_edge(a, b) or G[a][b]["seconds"] > e["seconds"]:
                G.add_edge(a, b, seconds=e["seconds"])
    keyed = {node_key(n): loc[n] for n in deg}
    strong = max(nx.strongly_connected_components(G), key=len)

    def snap(lat, lon):
        return min((n for n in keyed if n in strong and n.startswith("J")),
                   key=lambda n: haversine((lat, lon), keyed[n]))

    places = []
    node_of = {}
    for pid, label, lat, lon in PLACES:
        node_of[pid] = snap(lat, lon)
        places.append({"id": pid, "label": label, "node": node_of[pid], "supported": True})
    routes = []
    for o, d in TRIPS:
        kept = []
        for p in nx.shortest_simple_paths(G, node_of[o], node_of[d], weight="seconds"):
            t = sum(G[a][b]["seconds"] for a, b in zip(p, p[1:]))
            if kept and t > kept[0][1] + 360:
                break
            es = set(zip(p, p[1:]))
            if all(len(es & q[2]) / len(es) < 0.6 for q in kept):
                kept.append((p, t, es))
            if len(kept) == k:
                break
        for i, (p, _, _) in enumerate(kept):
            routes.append({"id": "ABC"[i], "origin": o, "destination": d,
                           "label": ["Fastest", "Alternative", "Second alternative"][i], "path": p})
    places.append({"id": "yangon", "label": "Yangon (no local data yet)", "node": None, "supported": False})
    return places, routes


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--stats19", type=Path, action="append")
    ap.add_argument("--roads", type=Path, help="Overture segment parquet already cut to the area")
    a = ap.parse_args(argv)
    seg = a.roads or fetch_overture(CACHE)[0]
    files = a.stats19 or [fetch(STATS19_URL.format(year=y), CACHE / f"stats19-collision-{y}.csv") for y in YEARS]
    data = build(seg, files)
    text = json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n"
    for path in (OUT, FRONT):
        path.write_text(text, encoding="utf-8")
        print(f"wrote {path.relative_to(ROOT)} ({len(text) // 1024} KB)")
    ds = data["dataset"]
    print(f"{len(data['sites'])} sites, {len(data['routes'])} routes; crashes: {ds['crashes_in_area']} in area, "
          f"{ds['crashes_matched']} matched, {ds['crashes_unmatched']} unmatched, {ds['crashes_in_window']} in 2022-2024")


if __name__ == "__main__":
    main()
