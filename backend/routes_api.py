"""Safer-route planner API (RoadSense route planner, P0 competition scope).

    GET  /api/routes/datasets          data sources kept apart (fictional / benchmark / local)
    GET  /api/routes/network           fictional road network for the map (no crash records)
    GET  /api/routes/layer?band=       fixed hotspot bands for one time band
    POST /api/routes/compare           compare alternatives within a detour budget
    GET  /api/sites/{id}               aggregate history + forecast, kept separate
    POST /api/reviews                  reviewer decision (investigate / defer / request data)
    GET  /api/reviews?site_id=         saved decisions (reviewers only)
    GET  /api/model/comparison         model vs historical baseline evidence table

Privacy: trip endpoints are used for the response and never stored or
logged. Exports and site summaries carry aggregates only.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Header, HTTPException, Query, Response
from pydantic import BaseModel, Field

from routeplanner import core, datasets
from routeplanner.sites import ACTIONS, ReviewStore, site_summary

ROOT = Path(__file__).resolve().parent.parent
REVIEWS = ReviewStore(Path(os.environ.get("ROADSENSE_REVIEWS", ROOT / "output" / "route_reviews.jsonl")))

router = APIRouter()


def _data(dataset_id: str) -> dict:
    try:
        return datasets.network(dataset_id)
    except core.LookupError_ as exc:
        raise HTTPException(404, str(exc).strip("'")) from exc
    except core.PredictionsDisabled as exc:
        raise HTTPException(409, str(exc)) from exc


@router.get("/api/routes/datasets")
def list_datasets() -> dict:
    return datasets.registry()


@router.get("/api/routes/network")
def get_network(dataset_id: str = datasets.DEFAULT_DATASET) -> dict:
    d = _data(dataset_id)
    return {k: v for k, v in d.items() if k != "history"}


@router.get("/api/routes/layer")
def get_layer(band: str, dataset_id: str = datasets.DEFAULT_DATASET, scenario: str = "standard") -> dict:
    try:
        return core.hotspot_layer(_data(dataset_id), band, scenario)
    except core.LookupError_ as exc:
        raise HTTPException(404, str(exc).strip("'")) from exc


class CompareBody(BaseModel):
    origin: str
    destination: str
    depart: str = Field(..., description="Local departure time with UTC offset, e.g. 2026-12-21T07:30:00+06:30")
    detour_minutes: float = Field(5, ge=0, le=60)
    dataset_id: str = datasets.DEFAULT_DATASET
    scenario: str = "standard"


@router.post("/api/routes/compare")
def compare(body: CompareBody, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    data = _data(body.dataset_id)
    try:
        return core.compare_routes(data, body.origin, body.destination, body.depart,
                                   body.detour_minutes, body.scenario)
    except core.LookupError_ as exc:
        raise HTTPException(404, str(exc).strip("'")) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/api/sites/{site_id}")
def get_site(
    site_id: str,
    dataset_id: str = datasets.DEFAULT_DATASET,
    scenario: str = "standard",
    time_band: Optional[str] = None,
    day_type: Optional[str] = None,
    severity: Optional[str] = None,
    vehicle: Optional[str] = None,
    weather: Optional[str] = None,
) -> dict:
    filters = {"time_band": time_band, "day_type": day_type, "severity": severity,
               "vehicle": vehicle, "weather": weather}
    try:
        return site_summary(_data(dataset_id), site_id, filters, scenario)
    except core.LookupError_ as exc:
        raise HTTPException(404, str(exc).strip("'")) from exc


def _require_reviewer(role: Optional[str], token: Optional[str]) -> None:
    # Demo-grade role check. Set ROADSENSE_REVIEWER_TOKEN to require a shared token.
    if (role or "").lower() != "reviewer":
        raise HTTPException(403, "Only reviewers can save or read decisions.")
    expected = os.environ.get("ROADSENSE_REVIEWER_TOKEN")
    if expected and token != expected:
        raise HTTPException(403, "Reviewer token missing or wrong.")


class ReviewBody(BaseModel):
    site_id: str
    action: str
    reason: str
    dataset_id: str = datasets.DEFAULT_DATASET
    reviewer: Optional[str] = None


@router.post("/api/reviews")
def post_review(
    body: ReviewBody,
    x_roadsense_role: Optional[str] = Header(None),
    x_reviewer_token: Optional[str] = Header(None),
) -> dict:
    _require_reviewer(x_roadsense_role, x_reviewer_token)
    if body.action not in ACTIONS:
        raise HTTPException(422, f"Unknown action. Use one of: {', '.join(ACTIONS)}.")
    try:
        return REVIEWS.add(_data(body.dataset_id), body.site_id, body.action, body.reason, body.reviewer)
    except core.LookupError_ as exc:
        raise HTTPException(404, str(exc).strip("'")) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/api/reviews")
def get_reviews(
    site_id: Optional[str] = Query(None),
    x_roadsense_role: Optional[str] = Header(None),
    x_reviewer_token: Optional[str] = Header(None),
) -> list[dict]:
    _require_reviewer(x_roadsense_role, x_reviewer_token)
    return REVIEWS.list(site_id)


@router.get("/api/model/comparison")
def model_comparison(which: str = "simulated") -> dict:
    try:
        res = datasets.model_comparison(which)
    except core.LookupError_ as exc:
        raise HTTPException(404, str(exc).strip("'")) from exc
    if res is None:
        raise HTTPException(404, "No comparison yet. Run: python -m routeplanner.model.benchmark")
    return res
