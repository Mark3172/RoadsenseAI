"""HTTP layer for the safer-route planner (E03-E05)."""
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

try:
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from backend import routes_api
    from routeplanner.sites import ReviewStore
except Exception as exc:  # pragma: no cover - fastapi/httpx not installed
    routes_api = None
    SKIP = str(exc)

BODY = {"origin": "home", "destination": "campus", "depart": "2026-12-21T07:30:00+06:30", "detour_minutes": 5}
REVIEWER = {"X-RoadSense-Role": "reviewer"}


@unittest.skipIf(routes_api is None, "fastapi test client not available")
class RouteApiTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        routes_api.REVIEWS = ReviewStore(Path(self.tmp.name) / "reviews.jsonl")
        app = FastAPI()
        app.include_router(routes_api.router)
        self.c = TestClient(app)

    def tearDown(self):
        self.tmp.cleanup()

    def test_compare(self):
        r = self.c.post("/api/routes/compare", json=BODY)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.headers["cache-control"], "no-store")
        j = r.json()
        self.assertEqual(j["choice"]["route_id"], "C")
        self.assertEqual(j["shared_sites"][0]["label"], "3 of 3 routes shown")
        for key in ("routes", "shared_sites", "choice", "fastest_s", "budget_s"):
            self.assertIn(key, j)
        self.assertIn("line", j["routes"][0])

    def test_compare_does_not_echo_trip_endpoints(self):
        j = self.c.post("/api/routes/compare", json=BODY).json()
        self.assertNotIn("origin", j)
        self.assertNotIn("destination", j)

    def test_bad_inputs(self):
        self.assertEqual(self.c.post("/api/routes/compare", json={**BODY, "origin": "mars"}).status_code, 404)
        self.assertEqual(self.c.post("/api/routes/compare", json={**BODY, "dataset_id": "nope"}).status_code, 404)
        self.assertEqual(self.c.post("/api/routes/compare", json={**BODY, "depart": "07:30"}).status_code, 422)
        self.assertEqual(self.c.post("/api/routes/compare", json={**BODY, "detour_minutes": -1}).status_code, 422)

    def test_yangon_predictions_disabled(self):
        r = self.c.post("/api/routes/compare", json={**BODY, "dataset_id": "yangon-pilot"})
        self.assertEqual(r.status_code, 409)
        self.assertEqual(self.c.post("/api/routes/compare", json={**BODY, "dataset_id": "stats19-benchmark"}).status_code, 409)

    def test_site_lookup(self):
        j = self.c.get("/api/sites/Z", params={"time_band": "am_peak", "day_type": "weekday"}).json()
        self.assertEqual(j["history"]["by_severity"]["serious"], 2)
        self.assertIn("forecast", j)
        self.assertEqual(self.c.get("/api/sites/NOPE").status_code, 404)

    def test_reviews_need_reviewer_role(self):
        body = {"site_id": "Z", "action": "investigate", "reason": "Shared by all routes"}
        self.assertEqual(self.c.post("/api/reviews", json=body).status_code, 403)
        r = self.c.post("/api/reviews", json=body, headers=REVIEWER)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(self.c.get("/api/reviews", params={"site_id": "Z"}, headers=REVIEWER).json()[0]["action"], "investigate")
        self.assertEqual(self.c.get("/api/reviews").status_code, 403)

    def test_reviews_reject_bad_action_and_site(self):
        self.assertEqual(self.c.post("/api/reviews", json={"site_id": "Z", "action": "close", "reason": "x"}, headers=REVIEWER).status_code, 422)
        self.assertEqual(self.c.post("/api/reviews", json={"site_id": "Q", "action": "defer", "reason": "x"}, headers=REVIEWER).status_code, 404)

    def test_reviewer_token(self):
        os.environ["ROADSENSE_REVIEWER_TOKEN"] = "s3cret"
        try:
            body = {"site_id": "Z", "action": "defer", "reason": "later"}
            self.assertEqual(self.c.post("/api/reviews", json=body, headers=REVIEWER).status_code, 403)
            ok = self.c.post("/api/reviews", json=body, headers={**REVIEWER, "X-Reviewer-Token": "s3cret"})
            self.assertEqual(ok.status_code, 200)
        finally:
            del os.environ["ROADSENSE_REVIEWER_TOKEN"]

    def test_datasets_and_model(self):
        ids = [d["id"] for d in self.c.get("/api/routes/datasets").json()["datasets"]]
        self.assertEqual(ids, ["fictional-campus-v1", "leeds-campus-real", "simulated-benchmark-v1", "stats19-benchmark", "yangon-pilot"])
        self.assertTrue(self.c.get("/api/model/comparison").json()["dataset"]["simulated"])
        self.assertFalse(self.c.get("/api/model/comparison", params={"which": "leeds"}).json()["dataset"]["simulated"])
        self.assertEqual(self.c.get("/api/model/comparison", params={"which": "x"}).status_code, 404)

    def test_real_sample_compare(self):
        body = {"origin": "hyde-park", "destination": "lgi", "depart": "2025-03-03T17:30:00+00:00",
                "detour_minutes": 2, "dataset_id": "leeds-campus-real"}
        j = self.c.post("/api/routes/compare", json=body).json()
        self.assertEqual(j["dataset_kind"], "public_sample")
        self.assertGreaterEqual(len(j["routes"]), 2)

    def test_network_has_no_crash_records(self):
        self.assertNotIn("history", self.c.get("/api/routes/network").json())

    def test_layer(self):
        self.assertEqual(self.c.get("/api/routes/layer", params={"band": "am_peak"}).json()["sites"]["Z"]["band"], "red")
        self.assertEqual(self.c.get("/api/routes/layer", params={"band": "x"}).status_code, 404)


if __name__ == "__main__":
    unittest.main()
