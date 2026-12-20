"""Route comparison rules for the RoadSense safer-route planner.

Pure functions only: no web framework, no network, no clock. The FastAPI
router (backend/routes_api.py), the tests and the offline dashboard copy
(frontend/src/routeplanner/compare.js) all follow the same rules:

* eligible  = duration <= fastest duration + detour budget
* rank      = distinct flagged sites, then travel time, then route ID
* flags     = sites in the top tenth of forecast counts for the time band
              at the moment the car reaches them (fixed network-wide bands)
* withhold  = no recommendation if any eligible route has unscored road
* shared    = site IDs present on every displayed route ("3 of 3 routes shown")

A flag marks a location for review. It is not a personal crash probability.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Iterable

BAND_ORDER = ["green", "yellow", "orange", "red"]
BAND_LABELS = {
    "green": "1 Lower",
    "yellow": "2 Moderate",
    "orange": "3 Elevated",
    "red": "4 Flagged",
    "unknown": "? Unknown",
}


class LookupError_(KeyError):
    """Unknown dataset, place, site or scenario."""


class PredictionsDisabled(RuntimeError):
    """The dataset exists but must not produce predictions (e.g. Yangon pilot)."""


# ──────────────────────────────────────────────────────────────── time bands
def _minutes(hhmm: str) -> int:
    h, m = hhmm.split(":")
    return int(h) * 60 + int(m)


def time_band(bands: list[dict], when: datetime) -> str:
    """Band whose [start, end) window contains the local clock time."""
    t = when.hour * 60 + when.minute + when.second / 60
    for b in bands:
        s, e = _minutes(b["start"]), _minutes(b["end"])
        if s <= e:
            if s <= t < e:
                return b["id"]
        elif t >= s or t < e:  # wraps midnight
            return b["id"]
    raise ValueError(f"no time band covers {when.time()}")


def parse_departure(value: str) -> datetime:
    """ISO 8601 local time with offset, e.g. 2026-12-21T07:30:00+06:30."""
    dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        raise ValueError("departure time must include a UTC offset, e.g. +06:30")
    return dt


# ──────────────────────────────────────────────────────────────── hotspot bands
def band_table(sites: Iterable[dict], band: str, uncovered: set[str] = frozenset()) -> dict[str, dict]:
    """Rank every covered site by forecast for one time band.

    Bands are fixed for the whole network (they never change with zoom):
    top 10% red, next 15% orange, next 25% yellow, lower half green.
    Ties are broken by site ID. Uncovered sites are 'unknown' and excluded
    from the denominator.
    """
    sites = list(sites)
    covered = [s for s in sites if s.get("covered", True) and s["id"] not in uncovered]
    covered.sort(key=lambda s: (-float(s["forecast"][band]), s["id"]))
    n = len(covered)
    red = max(1, math.floor(0.10 * n)) if n else 0
    orange = max(red, math.floor(0.25 * n))
    yellow = max(orange, math.floor(0.50 * n))
    out: dict[str, dict] = {}
    for rank, s in enumerate(covered):
        colour = "red" if rank < red else "orange" if rank < orange else "yellow" if rank < yellow else "green"
        if float(s["forecast"][band]) <= 0:
            colour = "green"  # a site with no reported crashes is never flagged, whatever its rank
        out[s["id"]] = {
            "band": colour,
            "label": BAND_LABELS[colour],
            "rank": rank + 1,
            "of": n,
            "expected": float(s["forecast"][band]),
            "flagged": colour == "red",
        }
    for s in sites:
        if s["id"] not in out:
            out[s["id"]] = {"band": "unknown", "label": BAND_LABELS["unknown"], "rank": None,
                            "of": n, "expected": None, "flagged": False}
    return out


# ──────────────────────────────────────────────────────────────── network
@dataclass
class Network:
    data: dict

    def __post_init__(self) -> None:
        d = self.data
        self.dataset = d["dataset"]
        self.bands = d["time_bands"]
        self.sites = {s["id"]: s for s in d["sites"]}
        self.edges = {e["id"]: e for e in d["edges"]}
        self.places = {p["id"]: p for p in d["places"]}
        self.scenarios = d.get("scenarios", {"standard": {"uncovered": [], "closed_routes": []}})

    def edge(self, a: str, b: str) -> dict:
        e = self.edges.get(f"{a}-{b}")
        if e is not None:
            return e
        e = self.edges.get(f"{b}-{a}")
        if e is None:
            raise LookupError_(f"no road between {a} and {b}")
        # Travelling the edge backwards: reverse its sections.
        return {**e, "sections": list(reversed(e["sections"])),
                "section_seconds": list(reversed(e["section_seconds"])), "reversed": True}

    def candidate_routes(self, origin: str, destination: str, scenario: dict) -> list[dict]:
        """Fixed alternatives for the offline demo. A routing engine replaces this for real networks."""
        o, d = self.places.get(origin), self.places.get(destination)
        if o is None or d is None:
            raise LookupError_("unknown origin or destination")
        if not (o["supported"] and d["supported"]) or origin == destination:
            return []
        closed = set(scenario.get("closed_routes", []))
        out = []
        for r in self.data["routes"]:
            if "origin" in r:  # real networks: routes are listed per trip and never reversed (one-way streets)
                if r["origin"] == origin and r["destination"] == destination and r["id"] not in closed:
                    out.append(r)
                continue
            path = r["path"]
            if path[0] == o["node"] and path[-1] == d["node"]:
                if r["id"] not in closed:
                    out.append(r)
            elif path[0] == d["node"] and path[-1] == o["node"]:
                if r["id"] not in closed:
                    out.append({**r, "path": list(reversed(path))})
        return out


# ──────────────────────────────────────────────────────────────── compare
def _fmt_clock(dt: datetime) -> str:
    return dt.isoformat(timespec="seconds")


def walk_route(net: Network, route: dict, depart: datetime, uncovered: set[str]) -> dict:
    """Travel a route, stamping each site with its arrival time and time band."""
    t = depart
    sites: list[dict] = []
    seen: set[str] = set()
    line = [net.data["nodes"][route["path"][0]]]
    distance = 0
    unknown_m = 0
    band_cache: dict[str, dict] = {}

    def stamp(site_id: str, when: datetime) -> None:
        site = net.sites.get(site_id)
        if site is None:
            raise LookupError_(f"site {site_id} missing from dataset")
        band = time_band(net.bands, when)
        if band not in band_cache:
            band_cache[band] = band_table(net.sites.values(), band, uncovered)
        info = band_cache[band][site_id]
        sites.append({
            "id": site_id, "name": site["name"], "kind": site["kind"],
            "arrive": _fmt_clock(when), "time_band": band,
            "band": info["band"], "band_label": info["label"], "flagged": info["flagged"],
            "covered": info["band"] != "unknown", "repeat": site_id in seen,
            "length_m": site.get("length_m", 0),
        })
        seen.add(site_id)

    for a, b in zip(route["path"], route["path"][1:]):
        if a in net.sites and a != route["path"][0]:
            stamp(a, t)
        e = net.edge(a, b)
        for sid, secs in zip(e["sections"], e["section_seconds"]):
            geo = net.sites[sid].get("geometry")
            if geo:
                line.extend(list(reversed(geo)) if e.get("reversed") else geo)
            stamp(sid, t)
            if sites[-1]["band"] == "unknown" and not sites[-1]["repeat"]:
                unknown_m += net.sites[sid]["length_m"]
            t += timedelta(seconds=secs)
        distance += e["length_m"]
        if not any(net.sites[sid].get("geometry") for sid in e["sections"]):
            line.append(net.data["nodes"][b])

    flags: list[str] = []
    for s in sites:
        if s["flagged"] and s["id"] not in flags:
            flags.append(s["id"])
    unknown_sites = sorted({s["id"] for s in sites if not s["covered"]})
    duration = int((t - depart).total_seconds())
    return {
        "id": route["id"], "label": route["label"], "path": route["path"], "line": line,
        "duration_s": duration, "distance_m": distance, "depart": _fmt_clock(depart),
        "arrive": _fmt_clock(t), "sites": sites, "flags": flags, "flag_count": len(flags),
        "unknown_m": unknown_m, "unknown_sites": unknown_sites,
        "coverage_ok": not unknown_sites,
    }


def rank_key(r: dict) -> tuple:
    return (r["flag_count"], r["duration_s"], r["id"])


def compare_routes(
    data: dict,
    origin: str,
    destination: str,
    depart: str,
    detour_minutes: float,
    scenario: str = "standard",
) -> dict:
    """POST /routes/compare, minus the transport."""
    net = Network(data)
    ds = net.dataset
    if not ds.get("predictions_enabled", True):
        raise PredictionsDisabled(f"predictions are disabled for {ds['id']}")
    if scenario not in net.scenarios:
        raise LookupError_(f"unknown scenario {scenario}")
    if detour_minutes < 0:
        raise ValueError("detour budget cannot be negative")
    sc = net.scenarios[scenario]
    uncovered = set(sc.get("uncovered", []))
    dep = parse_departure(depart)

    base = {
        "dataset_id": ds["id"], "dataset_kind": ds["kind"], "demo": ds["kind"] == "fictional",
        "label": ds.get("label"), "model_version": ds.get("model_version"),
        "forecast_period": ds.get("forecast_period"), "scenario": scenario,
        "depart": _fmt_clock(dep), "detour_minutes": detour_minutes,
        "weekend": dep.weekday() >= 5,
    }

    candidates = net.candidate_routes(origin, destination, sc)
    if not candidates:
        supported = net.places[origin]["supported"] and net.places[destination]["supported"]
        per_trip = any("origin" in r for r in net.data["routes"])
        if not supported:
            message = ("This place has no data in this sample." if per_trip else
                       "This trip is outside the offline demo. Only Home to Campus is supported.")
        elif per_trip:
            message = "This offline sample only has routes for its listed trips. Pick one of them."
        else:
            message = "No route found for this trip. Edit the origin, destination or time."
        return {**base, "status": "none", "routes": [], "shared_sites": [], "choice": None,
                "fastest_s": None, "budget_s": None, "message": message}

    routes = [walk_route(net, r, dep, uncovered) for r in candidates]
    fastest = min(r["duration_s"] for r in routes)
    budget = fastest + round(detour_minutes * 60)
    for r in routes:
        r["extra_s"] = r["duration_s"] - fastest
        r["eligible"] = r["duration_s"] <= budget
    routes.sort(key=lambda r: r["id"])
    eligible = sorted([r for r in routes if r["eligible"]], key=rank_key)
    fastest_route = min(routes, key=lambda r: (r["duration_s"], r["id"]))

    out = {**base, "routes": routes, "fastest_s": fastest, "budget_s": budget,
           "fastest_route": fastest_route["id"]}

    if len(routes) == 1:
        only = routes[0]
        out.update(status="single", shared_sites=[], choice={
            "route_id": only["id"] if only["coverage_ok"] else None,
            "reason": ("Only one route is available, so there is nothing to compare."
                       if only["coverage_ok"] else
                       "Only one route is available and part of it has no data."),
            "comparison": None,
        }, message="Only one route is available. Comparisons are omitted.")
        return out

    out["shared_sites"] = shared_sites(routes)

    missing = [r["id"] for r in eligible if not r["coverage_ok"]]
    if missing:
        km = sum(r["unknown_m"] for r in eligible if not r["coverage_ok"]) / 1000
        out.update(status="withheld", choice={
            "route_id": None,
            "reason": (f"Ranking withheld: route {', '.join(missing)} has {km:.1f} km without "
                       "crash data, so a fair flag count is not possible."),
            "comparison": None,
        }, message=None)
        return out

    best = eligible[0]
    if best["id"] == fastest_route["id"]:
        reason = (f"Route {best['id']} is the fastest and no route within +{_fmt_min(detour_minutes)} min "
                  f"has fewer flagged sites.")
    else:
        reason = (f"Route {best['id']} has the fewest flagged sites ({best['flag_count']}) "
                  f"within +{_fmt_min(detour_minutes)} min of the fastest route.")
    out.update(status="ok", message=None, choice={
        "route_id": best["id"], "reason": reason,
        "comparison": explain(best, fastest_route),
    })
    return out


def _fmt_min(m: float) -> str:
    return str(int(m)) if float(m).is_integer() else f"{m:g}"


def explain(chosen: dict, fastest: dict) -> dict | None:
    """What changes against the fastest route with the same departure (R03)."""
    if chosen["id"] == fastest["id"]:
        return None
    a, c = set(fastest["flags"]), set(chosen["flags"])
    return {
        "vs": fastest["id"],
        "extra_s": chosen["duration_s"] - fastest["duration_s"],
        "extra_m": chosen["distance_m"] - fastest["distance_m"],
        "avoided": [s for s in fastest["flags"] if s not in c],
        "still": [s for s in chosen["flags"] if s in a],
        "added": [s for s in chosen["flags"] if s not in a],
    }


def shared_sites(routes: list[dict]) -> list[dict]:
    """Site IDs on every displayed route, over budget or not (R04)."""
    sets = [{s["id"] for s in r["sites"]} for r in routes]
    common = set.intersection(*sets) if sets else set()
    n = len(routes)
    first = routes[0]
    order = [s["id"] for s in first["sites"]]
    out = []
    for sid in sorted(common, key=order.index):
        on_first = next(s for s in first["sites"] if s["id"] == sid)
        flagged_on = [r["id"] for r in routes if sid in r["flags"]]
        out.append({
            "id": sid, "name": on_first["name"], "kind": on_first["kind"],
            "routes_shown": n, "of": n, "label": f"{n} of {n} routes shown",
            "flagged_on": flagged_on,
        })
    # Flagged junctions first: they are what a reviewer opens.
    out.sort(key=lambda s: (not s["flagged_on"], s["kind"] != "junction"))
    return out


# ──────────────────────────────────────────────────────────────── layer
def hotspot_layer(data: dict, band: str, scenario: str = "standard") -> dict:
    net = Network(data)
    if band not in {b["id"] for b in net.bands}:
        raise LookupError_(f"unknown time band {band}")
    sc = net.scenarios.get(scenario)
    if sc is None:
        raise LookupError_(f"unknown scenario {scenario}")
    return {"band": band, "sites": band_table(net.sites.values(), band, set(sc.get("uncovered", [])))}


__all__ = [
    "BAND_LABELS", "LookupError_", "PredictionsDisabled", "Network", "band_table",
    "compare_routes", "explain", "hotspot_layer", "parse_departure", "shared_sites", "time_band",
    "walk_route",
]

