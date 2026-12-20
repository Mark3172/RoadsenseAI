// Route-planner transport. Uses the FastAPI backend when it runs and falls back
// to the identical offline rules (compare.js) when it does not, so the demo
// works with no server and no network. A 4xx answer is a real error (for
// example an unknown site) and is shown, not hidden by the fallback.
import data from "./fictional_campus.json";
import registry from "./datasets.json";
import modelComparison from "./model_comparison.json";
import modelComparisonLeeds from "./model_comparison_leeds.json";
import { compareRoutes, siteSummary, hotspotLayer, ACTIONS } from "./compare.js";

export const NETWORK = data;
export const REGISTRY = registry;

// Datasets the planner can route on. The real sample is large, so it loads
// only when picked (its own file in the build).
export const ROUTABLE = REGISTRY.datasets.filter((d) => ["fictional", "public_sample"].includes(d.kind));
const cache = { [data.dataset.id]: data };
export async function loadNetwork(id) {
  if (cache[id]) return cache[id];
  if (id === "leeds-campus-real") {
    cache[id] = (await import("./leeds_campus.json")).default;
    return cache[id];
  }
  throw new Error(`Unknown dataset ${id}`);
}

class ApiError extends Error {
  constructor(status, detail) {
    super(detail || `HTTP ${status}`);
    this.status = status;
  }
}

async function call(path, opts = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  try {
    const res = await fetch(path, {
      ...opts,
      signal: ctrl.signal,
      headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    });
    if (res.status >= 400 && res.status < 500) {
      let detail = null;
      try {
        detail = (await res.json()).detail;
      } catch { /* not json */ }
      throw new ApiError(res.status, typeof detail === "string" ? detail : null);
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

// An API that predates Safer Routes answers 405 (or a bare 404) for these
// paths. That means "endpoint missing", not a real error: use the offline rules.
const endpointMissing = (e) => e instanceof ApiError && (e.status === 405 || (e.status === 404 && (!e.message || e.message === "Not Found")));

async function withFallback(remote, local) {
  try {
    return { ...(await remote()), source: "api" };
  } catch (e) {
    if (e instanceof ApiError && !endpointMissing(e)) throw e;
    return { ...local(), source: endpointMissing(e) ? "offline-old-api" : "offline" };
  }
}

export const compareTrip = (b, net = data) =>
  withFallback(
    () => call("/api/routes/compare", { method: "POST", body: JSON.stringify({ ...b, dataset_id: net.dataset.id }) }),
    () => compareRoutes(net, b.origin, b.destination, b.depart, b.detour_minutes, b.scenario),
  );

export const getSite = (siteId, filters, scenario, net = data) => {
  const q = new URLSearchParams({
    scenario, dataset_id: net.dataset.id,
    ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v && v !== "all")),
  });
  return withFallback(
    () => call(`/api/sites/${encodeURIComponent(siteId)}?${q}`),
    () => siteSummary(net, siteId, filters, scenario),
  );
};

// The layer is computed locally: it is the same rule as the API and the real
// sample has thousands of sections, so there is no need for a round trip.
export const getLayer = async (band, scenario, net = data) => ({ ...hotspotLayer(net, band, scenario), source: "local" });

const COMPARISONS = { simulated: modelComparison, leeds: modelComparisonLeeds };
export const getModelComparison = (which = "simulated") =>
  withFallback(() => call(`/api/model/comparison?which=${which}`), () => COMPARISONS[which]);

// ──────────────────────────────────────────────────────────────── reviews
const LOCAL_KEY = "rs-route-reviews";
const readLocal = () => {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_KEY) || "[]");
  } catch {
    return [];
  }
};
const REVIEWER = { "X-RoadSense-Role": "reviewer" };

export async function saveReview({ siteId, action, reason, datasetId = data.dataset.id }) {
  if (!ACTIONS[action]) throw new Error("Choose investigate, defer or request data.");
  if (!reason.trim()) throw new Error("Add a reason.");
  try {
    const row = await call("/api/reviews", {
      method: "POST",
      headers: REVIEWER,
      body: JSON.stringify({ site_id: siteId, action, reason, dataset_id: datasetId }),
    });
    return { ...row, source: "api" };
  } catch (e) {
    if (e instanceof ApiError && !endpointMissing(e)) throw e;
    const row = {
      id: Math.random().toString(16).slice(2, 14), dataset_id: datasetId, site_id: siteId,
      action, reason: reason.trim(), reviewer: "reviewer", created: new Date().toISOString(), source: "offline",
    };
    localStorage.setItem(LOCAL_KEY, JSON.stringify([...readLocal(), row]));
    return row;
  }
}

export async function listReviews(siteId, datasetId = data.dataset.id) {
  try {
    const rows = await call(`/api/reviews?site_id=${encodeURIComponent(siteId)}`, { headers: REVIEWER });
    return rows.filter((r) => r.dataset_id === datasetId);
  } catch (e) {
    if (e instanceof ApiError && !endpointMissing(e)) throw e;
    return readLocal().filter((r) => r.site_id === siteId && r.dataset_id === datasetId);
  }
}
