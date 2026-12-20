"""Model versus historical baseline (checklist M02-M07).

The question: given the same review budget (top tenth of covered sections in
each time band), does a Poisson boosted-tree forecast capture more of the
next quarter's reported injury crashes than ranking by last year's counts?

    python -m routeplanner.model.benchmark                  # simulated benchmark
    python -m routeplanner.model.benchmark --stats19 dft-road-casualty-statistics-collision-2019.csv \\
        --stats19 dft-...-2020.csv --district E08000025     # public benchmark (GB)

Writes routeplanner/data/model_comparison.json (simulated) or
output/model_comparison_<dataset>.json (STATS19). Results from one dataset
never stand in for another, and none of them are applied to Yangon.
"""

from __future__ import annotations

import argparse
import csv
import json
import math
from dataclasses import dataclass
from datetime import date, datetime, timezone
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
BANDS = ["night", "am_peak", "midday", "pm_peak"]
JUNCTIONS = ["none", "T", "crossroads", "roundabout", "other"]
ROAD_CLASSES = ["local", "collector", "arterial", "other"]
REVIEW_SHARE = 0.10
FRONT_COPY = ROOT / "frontend" / "src" / "routeplanner" / "model_comparison.json"


# ──────────────────────────────────────────────────────────────── table
@dataclass
class CrashTable:
    """Counts per (section, quarter, time band) for covered sections only."""

    meta: dict
    quarters: list[str]            # labels, oldest first
    sections: list[str]            # stable IDs
    junction: np.ndarray           # (S,) index into JUNCTIONS
    road_class: np.ndarray         # (S,) index into ROAD_CLASSES
    volume: np.ndarray             # (S,) float, NaN when unknown
    counts: np.ndarray             # (S, Q, B) int


def band_of_hour(hour: int) -> int:
    if 6 <= hour < 9:
        return BANDS.index("am_peak")
    if 9 <= hour < 16:
        return BANDS.index("midday")
    if 16 <= hour < 19:
        return BANDS.index("pm_peak")
    return BANDS.index("night")


# ──────────────────────────────────────────────────────────────── simulated data
def simulate(seed: int = 7, n_sections: int = 400, n_quarters: int = 12) -> CrashTable:
    """Seeded synthetic network. Crash rates depend on exposure, layout and a
    hidden per-site effect; observed counts are Poisson noise around them."""
    rng = np.random.default_rng(seed)
    junction = rng.choice(len(JUNCTIONS) - 1, size=n_sections, p=[0.55, 0.2, 0.15, 0.10])
    road_class = rng.choice(3, size=n_sections, p=[0.5, 0.3, 0.2])
    true_volume = np.exp(rng.normal(8.0 + 0.6 * road_class, 0.5))
    volume = true_volume.copy()
    volume[rng.random(n_sections) < 0.35] = np.nan          # traffic counts often missing
    hidden = rng.normal(0, 0.45, n_sections)
    j_eff = np.array([0.0, 0.5, 0.9, 0.3])[junction]
    band_eff = np.array([-0.6, 0.35, 0.0, 0.3])
    base = -9.6 + np.log(true_volume) + j_eff + hidden
    q_trend = rng.normal(0, 0.05, n_quarters)
    lam = np.exp(base[:, None, None] + band_eff[None, None, :] + q_trend[None, :, None])
    counts = rng.poisson(lam)
    start = date(2023, 1, 1)
    quarters = [f"{start.year + (i // 4)}-Q{i % 4 + 1}" for i in range(n_quarters)]
    meta = {
        "id": "simulated-benchmark-v1", "kind": "simulated", "label": "Simulated benchmark",
        "origin": "routeplanner/model/benchmark.py simulate(seed=%d)" % seed,
        "licence": "CC0 (generated)", "region": "None (synthetic network)",
        "coverage": {"start": "2023-01-01", "end": "2025-12-31"}, "simulated": True,
        "section_note": f"{n_sections} synthetic sections, all with known reporting coverage",
    }
    return CrashTable(meta, quarters, [f"SIM{i:04d}" for i in range(n_sections)],
                      junction, road_class, volume, counts)


# ──────────────────────────────────────────────────────────────── STATS19
def _col(row: dict, *names: str) -> str | None:
    for n in names:
        if n in row and row[n] not in ("", "-1", "NULL", None):
            return row[n]
    return None


def load_stats19(paths: list[Path], district: str, cell_m: int = 200) -> CrashTable:
    """STATS19 collision CSVs -> 200 m grid cells in one local authority district.

    Limitations (reported with the results): without a matched road network,
    a "section" is a 200 m grid cell, and a cell counts as covered when at
    least one collision was ever reported in it. Traffic volume is unknown.
    """
    rows = []
    unmatched = 0
    seen: set[str] = set()
    duplicates = 0
    for path in paths:
        with open(path, newline="", encoding="utf-8-sig") as fh:
            for r in csv.DictReader(fh):
                dist = _col(r, "local_authority_ons_district", "local_authority_district")
                if dist != district:
                    continue
                idx = _col(r, "accident_index", "collision_index")
                if idx in seen:
                    duplicates += 1
                    continue
                seen.add(idx)
                e, n = _col(r, "location_easting_osgr"), _col(r, "location_northing_osgr")
                d, t = _col(r, "date"), _col(r, "time")
                if not (e and n and d and t):
                    unmatched += 1
                    continue
                day = datetime.strptime(d, "%d/%m/%Y").date()
                cell = f"{int(float(e)) // cell_m}_{int(float(n)) // cell_m}"
                jd = _col(r, "junction_detail") or "0"
                jt = {"0": "none", "1": "roundabout", "2": "roundabout", "3": "T", "5": "other",
                      "6": "crossroads", "7": "other", "8": "other", "9": "other"}.get(jd, "other")
                rc = _col(r, "first_road_class") or "6"
                road = {"1": "arterial", "2": "arterial", "3": "arterial", "4": "collector",
                        "5": "local", "6": "local"}.get(rc, "other")
                rows.append((cell, day, int(t.split(":")[0]), jt, road))
    if not rows:
        raise SystemExit(f"No STATS19 collisions found for district {district}.")
    first = min(r[1] for r in rows)
    q0 = first.year * 4 + (first.month - 1) // 3
    qn = max(r[1].year * 4 + (r[1].month - 1) // 3 for r in rows)
    quarters = [f"{q // 4}-Q{q % 4 + 1}" for q in range(q0, qn + 1)]
    cells = sorted({r[0] for r in rows})
    ci = {c: i for i, c in enumerate(cells)}
    counts = np.zeros((len(cells), len(quarters), len(BANDS)), dtype=int)
    jcount = np.zeros((len(cells), len(JUNCTIONS)), dtype=int)
    rcount = np.zeros((len(cells), len(ROAD_CLASSES)), dtype=int)
    for cell, day, hour, jt, road in rows:
        q = day.year * 4 + (day.month - 1) // 3 - q0
        counts[ci[cell], q, band_of_hour(hour)] += 1
        jcount[ci[cell], JUNCTIONS.index(jt)] += 1
        rcount[ci[cell], ROAD_CLASSES.index(road)] += 1
    meta = {
        "id": f"stats19-{district}", "kind": "public_benchmark",
        "label": f"STATS19 public benchmark, district {district} (Great Britain)",
        "origin": "UK Department for Transport, STATS19 road safety open data",
        "licence": "Open Government Licence v3.0", "region": f"Local authority district {district}",
        "coverage": {"start": first.isoformat(), "end": max(r[1] for r in rows).isoformat()},
        "simulated": False, "duplicates_removed": duplicates, "unmatched_records": unmatched,
        "section_note": (f"{len(cells)} cells of {cell_m} m with at least one reported collision. "
                         "No road network matched; traffic volume unknown."),
    }
    return CrashTable(meta, quarters, cells, jcount.argmax(1), rcount.argmax(1),
                      np.full(len(cells), np.nan), counts)


# ──────────────────────────────────────────────────────────────── features
def features(t: CrashTable, q: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Rows for target quarter q: facts known before q starts only."""
    S, _, B = t.counts.shape
    prev1 = t.counts[:, q - 1, :]
    prev4 = t.counts[:, q - 4:q, :].sum(1)
    prev_all = t.counts[:, :q, :].sum(1) / q
    site_total4 = t.counts[:, q - 4:q, :].sum((1, 2))
    X, y, band = [], [], []
    for b in range(B):
        X.append(np.column_stack([
            prev1[:, b], prev4[:, b], prev_all[:, b], site_total4,
            np.full(S, b), t.junction, t.road_class, np.log(t.volume),
        ]))
        y.append(t.counts[:, q, b])
        band.append(np.full(S, b))
    return np.vstack(X).astype(float), np.concatenate(y), np.concatenate(band)


FEATURE_NAMES = ["prior quarter count", "prior 4 quarters count", "long-run mean per quarter",
                 "all-band count, prior 4 quarters", "time band", "junction type", "road class",
                 "log traffic volume (NaN if unknown)"]
CATEGORICAL = [4, 5, 6]


def _readable(row: np.ndarray) -> dict:
    out = {}
    for n, v in zip(FEATURE_NAMES, row):
        v = float(v)
        if math.isnan(v):
            out[n] = None
        elif n == "time band":
            out[n] = BANDS[int(v)]
        elif n == "junction type":
            out[n] = JUNCTIONS[int(v)]
        elif n == "road class":
            out[n] = ROAD_CLASSES[int(v)]
        else:
            out[n] = round(v, 3)
    return out


def _fit(X, y, params):
    from sklearn.ensemble import HistGradientBoostingRegressor

    m = HistGradientBoostingRegressor(loss="poisson", categorical_features=CATEGORICAL,
                                      random_state=0, **params)
    return m.fit(X, y)


GRID = [
    {"max_iter": 150, "learning_rate": 0.05, "max_depth": 3, "min_samples_leaf": 40},
    {"max_iter": 300, "learning_rate": 0.03, "max_depth": 4, "min_samples_leaf": 60},
    {"max_iter": 120, "learning_rate": 0.08, "max_depth": 2, "min_samples_leaf": 80},
]


def poisson_deviance(y, mu) -> float:
    mu = np.clip(mu, 1e-9, None)
    term = np.where(y > 0, y * np.log(np.where(y > 0, y, 1) / mu), 0.0)
    return float(2 * np.sum(term - (y - mu)))


def flag_top(scores: np.ndarray, band: np.ndarray, ids: np.ndarray, share: float = REVIEW_SHARE) -> np.ndarray:
    """Top tenth per time band, ties broken by site ID (M04)."""
    flagged = np.zeros(len(scores), dtype=bool)
    for b in np.unique(band):
        idx = np.where(band == b)[0]
        k = max(1, math.floor(share * len(idx)))
        order = sorted(idx, key=lambda i: (-scores[i], ids[i]))
        flagged[order[:k]] = True
    return flagged


def capture(y: np.ndarray, flagged: np.ndarray) -> dict:
    num, den = int(y[flagged].sum()), int(y.sum())
    return {"captured": num, "total": den,
            "share": None if den == 0 else round(num / den, 4),
            "defined": den > 0, "flagged_sections": int(flagged.sum())}


def evaluate(t: CrashTable, n_tests: int = 4) -> dict:
    Q = len(t.quarters)
    if Q < 7:
        raise SystemExit("Need at least 7 quarters (4 for features, 1 train, 1 tune, 1 test).")
    first_target = 4
    tests = list(range(max(first_target + 2, Q - n_tests), Q))
    ids_one = np.array(t.sections)
    rows = []
    worked = None
    for q in tests:
        train_q = list(range(first_target, q - 1))
        tune_q = q - 1
        Xtr = np.vstack([features(t, k)[0] for k in train_q])
        ytr = np.concatenate([features(t, k)[1] for k in train_q])
        Xtu, ytu, _ = features(t, tune_q)
        scored = [(poisson_deviance(ytu, _fit(Xtr, ytr, p).predict(Xtu)), i) for i, p in enumerate(GRID)]
        best = GRID[min(scored)[1]]
        Xall = np.vstack([Xtr, Xtu])
        yall = np.concatenate([ytr, ytu])
        model = _fit(Xall, yall, best)
        Xte, yte, band = features(t, q)
        ids = np.tile(ids_one, len(BANDS))
        pred = model.predict(Xte)
        baseline = Xte[:, 1]  # prior-year (4 quarter) count in the same band
        m = capture(yte, flag_top(pred, band, ids))
        b = capture(yte, flag_top(baseline, band, ids))
        rows.append({
            "test_quarter": t.quarters[q], "final_holdout": q == Q - 1,
            "train_quarters": [t.quarters[train_q[0]], t.quarters[train_q[-1]]],
            "tune_quarter": t.quarters[tune_q], "params": best,
            "model": m, "baseline": b,
            "model_better": (m["defined"] and b["defined"] and m["share"] > b["share"]),
        })
        if q == Q - 1:
            i = int(np.argmax(pred))
            worked = {
                "section": str(ids[i]), "time_band": BANDS[int(band[i])], "quarter": t.quarters[q],
                "features": _readable(Xte[i]),
                "model_expected": round(float(pred[i]), 3),
                "baseline_prior_year_count": int(baseline[i]),
                "observed_in_test_quarter": int(yte[i]),
            }
    defined = [r for r in rows if r["model"]["defined"] and r["baseline"]["defined"]]
    wins = sum(r["model_better"] for r in defined)
    final = rows[-1]
    consistent = bool(defined) and wins == len(defined)
    decision = {
        "use_model": consistent,
        "rule": "Use the model only if it captures a larger share than the prior-year ranking in every "
                "test quarter with a defined metric, including the final held-out quarter.",
        "wins": wins, "quarters_compared": len(defined),
        "summary": (f"Model beat the historical ranking in {wins} of {len(defined)} test quarters. "
                    + ("Use the model ranking for flags." if consistent else
                       "Keep the historical map; report this result.")),
    }
    return {
        "dataset": t.meta, "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "question": ("With the same review budget (top 10% of covered sections in each time band), "
                     "does the model capture more next-quarter reported injury crashes than "
                     "ranking by the prior year's count?"),
        "target": "Reported injury crashes per section and time band in the next quarter",
        "model": "Gradient-boosted trees (scikit-learn HistGradientBoostingRegressor, Poisson loss)",
        "features": FEATURE_NAMES,
        "baseline": "Prior-year (previous 4 quarters) count, same section and time band",
        "metric": "Test crashes on flagged sections / test crashes on all covered sections",
        "review_share": REVIEW_SHARE, "sections": len(t.sections), "time_bands": BANDS,
        "rows": rows, "final_holdout": final, "decision": decision, "worked_example": worked,
        "caveats": [
            "Predicted counts rank places for review. They are not anyone's personal crash probability.",
            "Counts depend on traffic volume and on which crashes get reported.",
            "Results from this dataset are not applied to any other region, including Yangon.",
        ],
    }


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--stats19", action="append", type=Path, help="STATS19 collision CSV (repeatable)")
    ap.add_argument("--district", help="Local authority district code, e.g. E08000025")
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--out", type=Path)
    a = ap.parse_args(argv)
    if a.stats19:
        if not a.district:
            ap.error("--district is required with --stats19")
        table = load_stats19(a.stats19, a.district)
        out = a.out or ROOT / "output" / f"model_comparison_{table.meta['id']}.json"
    else:
        table = simulate(a.seed)
        out = a.out or ROOT / "routeplanner" / "data" / "model_comparison.json"
    res = evaluate(table)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(res, indent=1) + "\n", encoding="utf-8")
    if not a.stats19 and not a.out:  # offline copy for the dashboard
        FRONT_COPY.write_text(out.read_text(encoding="utf-8"), encoding="utf-8")
    for r in res["rows"]:
        print(f"{r['test_quarter']}: model {r['model']['captured']}/{r['model']['total']}"
              f"  baseline {r['baseline']['captured']}/{r['baseline']['total']}"
              f"{'  (final hold-out)' if r['final_holdout'] else ''}")
    print(res["decision"]["summary"])
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
