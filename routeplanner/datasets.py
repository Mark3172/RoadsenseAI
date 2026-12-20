"""Dataset registry (M01). Keeps fictional, benchmark and local data apart."""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

from .core import LookupError_, PredictionsDisabled

DATA_DIR = Path(__file__).resolve().parent / "data"
DEFAULT_DATASET = "fictional-campus-v1"


@lru_cache(maxsize=1)
def registry() -> dict:
    return json.loads((DATA_DIR / "datasets.json").read_text(encoding="utf-8"))


def describe(dataset_id: str) -> dict:
    for d in registry()["datasets"]:
        if d["id"] == dataset_id:
            return d
    raise LookupError_(f"unknown dataset {dataset_id}")


@lru_cache(maxsize=8)
def _load(path: str) -> dict:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def network(dataset_id: str = DEFAULT_DATASET) -> dict:
    """Road network + forecasts + history for a routable dataset."""
    meta = describe(dataset_id)
    if meta["kind"] == "authorised_local" and not meta["predictions_enabled"]:
        raise PredictionsDisabled(
            f"{meta['label']}: {meta['status']}. Local predictions stay disabled until coverage is checked.")
    if meta["kind"] not in ("fictional", "public_sample") or not meta.get("file"):
        raise PredictionsDisabled(f"{meta['label']} is an evaluation dataset, not a route network.")
    return _load(str(DATA_DIR / meta["file"]))


COMPARISONS = {"simulated": "model_comparison.json", "leeds": "model_comparison_leeds.json"}


def model_comparison(which: str = "simulated") -> dict | None:
    if which not in COMPARISONS:
        raise LookupError_(f"unknown comparison {which}")
    p = DATA_DIR / COMPARISONS[which]
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None
