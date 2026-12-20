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

test("Yangon estimated traffic: rush hour is slower than night, routes stay connected", async () => {
  const { routes, estimate, factor } = await import("./yangonTraffic.js");
  const data = JSON.parse(readFileSync(new URL("./yangon_roads.json", import.meta.url)));
  const m = data.model;
  assert.ok(factor(m, "primary", 17, false) < factor(m, "primary", 17, true));
  assert.ok(factor(m, "primary", 17, false) < factor(m, "tertiary", 17, false));
  assert.equal(factor(m, "primary", 3, false), 1);
  const place = (id) => data.places.find((p) => p.id === id).node;
  const peak = routes(data, place("uni"), place("sule"), 17, false);
  const night = routes(data, place("uni"), place("sule"), 2, false);
  assert.ok(peak.length >= 1 && night.length >= 1);
  assert.ok(peak[0].seconds > night[0].seconds * 1.3, `${peak[0].seconds} vs ${night[0].seconds}`);
  assert.ok(peak[0].distance_m > 4000 && peak[0].distance_m < 12000, String(peak[0].distance_m));
  assert.deepEqual(peak.map((r) => r.id), ["A", "B", "C"].slice(0, peak.length));
  assert.ok(estimate(data, 17, false).some((e) => e.band === "busy"));
  for (const r of peak) {
    const total = Object.values(r.share).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(total - 1) < 1e-9 && Object.values(r.share).every(Number.isFinite), JSON.stringify(r.share));
  }
  // every place can reach every other place
  for (const a of data.places) for (const b of data.places) if (a !== b) assert.ok(routes(data, a.node, b.node, 8, false).length, `${a.id}->${b.id}`);
});
