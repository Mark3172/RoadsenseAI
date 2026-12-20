// Route-planner transport. Uses the FastAPI backend when it runs and falls back
// to the identical offline rules (compare.js) when it does not, so the demo
// works with no server and no network. A 4xx answer is a real error (for
// example an unknown site) and is shown, not hidden by the fallback.
import data from "./fictional_campus.json";
import registry from "./datasets.json";
import modelComparison from "./model_comparison.json";
import { compareRoutes, siteSummary, hotspotLayer, ACTIONS } from "./compare.js";

export const NETWORK = data;
export const REGISTRY = registry;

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

async function withFallback(remote, local) {
  try {
    return { ...(await remote()), source: "api" };
  } catch (e) {
    if (e instanceof ApiError) throw e;
    return { ...local(), source: "offline" };
  }
}

export const compareTrip = (b) =>
  withFallback(
    () => call("/api/routes/compare", { method: "POST", body: JSON.stringify(b) }),
    () => compareRoutes(data, b.origin, b.destination, b.depart, b.detour_minutes, b.scenario),
  );

export const getSite = (siteId, filters, scenario) => {
  const q = new URLSearchParams({ scenario, ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v && v !== "all")) });
  return withFallback(
    () => call(`/api/sites/${encodeURIComponent(siteId)}?${q}`),
    () => siteSummary(data, siteId, filters, scenario),
  );
};

export const getLayer = (band, scenario) =>
  withFallback(
    () => call(`/api/routes/layer?band=${band}&scenario=${scenario}`),
    () => hotspotLayer(data, band, scenario),
  );

export const getModelComparison = () =>
  withFallback(() => call("/api/model/comparison"), () => modelComparison);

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

export async function saveReview({ siteId, action, reason }) {
  if (!ACTIONS[action]) throw new Error("Choose investigate, defer or request data.");
  if (!reason.trim()) throw new Error("Add a reason.");
  try {
    const row = await call("/api/reviews", {
      method: "POST",
      headers: REVIEWER,
      body: JSON.stringify({ site_id: siteId, action, reason, dataset_id: data.dataset.id }),
    });
    return { ...row, source: "api" };
  } catch (e) {
    if (e instanceof ApiError) throw e;
    const row = {
      id: Math.random().toString(16).slice(2, 14), dataset_id: data.dataset.id, site_id: siteId,
      action, reason: reason.trim(), reviewer: "reviewer", created: new Date().toISOString(), source: "offline",
    };
    localStorage.setItem(LOCAL_KEY, JSON.stringify([...readLocal(), row]));
    return row;
  }
}

export async function listReviews(siteId) {
  try {
    return await call(`/api/reviews?site_id=${encodeURIComponent(siteId)}`, { headers: REVIEWER });
  } catch (e) {
    if (e instanceof ApiError) throw e;
    return readLocal().filter((r) => r.site_id === siteId);
  }
}
