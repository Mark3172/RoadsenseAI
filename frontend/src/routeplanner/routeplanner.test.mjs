// node --test src/routeplanner   (run from frontend/)
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compareRoutes, latestOnly, siteSummary } from "./compare.js";
import { buildSummaryHtml } from "./exportSummary.js";

const data = JSON.parse(readFileSync(new URL("./fictional_campus.json", import.meta.url), "utf8"));
const AM = "2026-12-21T07:30:00+06:30";

test("detour budget picks A, B, C at +0, +2, +5", () => {
  assert.deepEqual([0, 2, 4, 5].map((b) => compareRoutes(data, "home", "campus", AM, b).choice.route_id), ["A", "B", "C", "C"]);
});

test("a late response never replaces a newer selection", async () => {
  const latest = latestOnly();
  const seen = [];
  const slow = latest(() => new Promise((r) => setTimeout(() => r("+2 result"), 30)), (v) => seen.push(v));
  const fast = latest(() => Promise.resolve("+5 result"), (v) => seen.push(v));
  assert.equal(await fast, true);
  assert.equal(await slow, false);
  assert.deepEqual(seen, ["+5 result"]);
});

test("export holds aggregates only: no endpoints, times or record IDs", () => {
  const summary = siteSummary(data, "Z", { time_band: "am_peak", day_type: "weekday" });
  const html = buildSummaryHtml({
    summary, routesShown: "3 of 3 routes shown",
    review: { action: "request_data", reason: "Need <traffic> counts", created: "2026-12-20T10:00:00Z" },
  });
  assert.match(html, /FICTIONAL DEMO/);
  assert.match(html, /3 of 3 routes shown/);
  assert.match(html, /Request data/);
  assert.match(html, /&lt;traffic&gt;/); // escaped
  for (const bad of ["Home", "Campus", "07:30", "07:50"]) assert.doesNotMatch(html, new RegExp(bad));
  for (const row of data.history) assert.ok(!html.includes(row.id) && !html.includes(row.date), row.id);
});

test("Google live traffic: polyline decode and route ranking by time in traffic", async () => {
  const { decodePolyline, toRoutes } = await import("./googleMaps.js");
  assert.deepEqual(decodePolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@"), [
    { lat: 38.5, lng: -120.2 }, { lat: 40.7, lng: -120.95 }, { lat: 43.252, lng: -126.453 },
  ]);
  const poly = "_p~iF~ps|U_ulLnnqC_mqNvxq`@";
  const rs = toRoutes({ routes: [
    { duration: "1680s", staticDuration: "1260s", distanceMeters: 8400, polyline: { encodedPolyline: poly },
      travelAdvisory: { speedReadingIntervals: [{ endPolylinePointIndex: 1, speed: "TRAFFIC_JAM" }, { startPolylinePointIndex: 1, endPolylinePointIndex: 2, speed: "NORMAL" }] } },
    { duration: "1500s", staticDuration: "1380s", distanceMeters: 9100, polyline: { encodedPolyline: poly } },
  ] });
  assert.deepEqual(rs.map((r) => [r.id, r.traffic_s, r.delay_s]), [["A", 1500, 120], ["B", 1680, 420]]);
  assert.ok(rs[1].jamShare > 0 && rs[1].jamShare < 1);
  assert.equal(rs[0].jamShare, 0);
});
