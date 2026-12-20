// Offline copy of the route rules in routeplanner/core.py and routeplanner/sites.py.
// The dashboard uses the API when it is running and falls back to this file,
// so the demo works on a laptop with no network. tests/test_route_parity.py
// checks that both produce identical answers.

export const BAND_LABELS = {
  green: "1 Lower",
  yellow: "2 Moderate",
  orange: "3 Elevated",
  red: "4 Flagged",
  unknown: "? Unknown",
};
const SEVERITIES = ["slight", "serious", "fatal"];
export const ACTIONS = { investigate: "Investigate", defer: "Defer", request_data: "Request data" };

export class LookupFailure extends Error {}
export class PredictionsDisabled extends Error {}

// ──────────────────────────────────────────────────────────────── time
const minutesOf = (hhmm) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

export function timeBand(bands, clockMinutes) {
  for (const b of bands) {
    const s = minutesOf(b.start);
    const e = minutesOf(b.end);
    if (s <= e) {
      if (s <= clockMinutes && clockMinutes < e) return b.id;
    } else if (clockMinutes >= s || clockMinutes < e) return b.id;
  }
  throw new Error(`no time band covers ${clockMinutes}`);
}

// A moment on the trip's own clock (never the browser's time zone).
export function parseDeparture(iso) {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?([+-]\d{2}:\d{2}|Z)$/.exec(iso || "");
  if (!m) throw new Error("departure time must include a UTC offset, e.g. +06:30");
  const offset = m[5] === "Z" ? "+00:00" : m[5];
  const sign = offset[0] === "-" ? -1 : 1;
  const offsetMin = sign * (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6)));
  const epoch = Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4] || "00"}${offset}`);
  if (Number.isNaN(epoch)) throw new Error("invalid departure time");
  return { epoch, offset, offsetMin };
}

export function addSeconds(t, secs) {
  return { ...t, epoch: t.epoch + secs * 1000 };
}

const shifted = (t) => new Date(t.epoch + t.offsetMin * 60000);
export const clockMinutes = (t) => {
  const d = shifted(t);
  return d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60;
};
export const isWeekend = (t) => [0, 6].includes(shifted(t).getUTCDay());
export const fmtIso = (t) => shifted(t).toISOString().slice(0, 19) + t.offset;

// ──────────────────────────────────────────────────────────────── bands
export function bandTable(sites, band, uncovered = new Set()) {
  const covered = sites.filter((s) => s.covered !== false && !uncovered.has(s.id));
  covered.sort((a, b) => b.forecast[band] - a.forecast[band] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const n = covered.length;
  const red = n ? Math.max(1, Math.floor(0.1 * n)) : 0;
  const orange = Math.max(red, Math.floor(0.25 * n));
  const yellow = Math.max(orange, Math.floor(0.5 * n));
  const out = {};
  covered.forEach((s, rank) => {
    let colour = rank < red ? "red" : rank < orange ? "orange" : rank < yellow ? "yellow" : "green";
    if (!(s.forecast[band] > 0)) colour = "green"; // no reported crashes: never flagged
    out[s.id] = { band: colour, label: BAND_LABELS[colour], rank: rank + 1, of: n, expected: s.forecast[band], flagged: colour === "red" };
  });
  for (const s of sites) {
    if (!out[s.id]) out[s.id] = { band: "unknown", label: BAND_LABELS.unknown, rank: null, of: n, expected: null, flagged: false };
  }
  return out;
}

// ──────────────────────────────────────────────────────────────── network
export class Network {
  constructor(data) {
    this.data = data;
    this.dataset = data.dataset;
    this.bands = data.time_bands;
    this.siteList = data.sites;
    this.sites = Object.fromEntries(data.sites.map((s) => [s.id, s]));
    this.edges = Object.fromEntries(data.edges.map((e) => [e.id, e]));
    this.places = Object.fromEntries(data.places.map((p) => [p.id, p]));
    this.scenarios = data.scenarios || { standard: { uncovered: [], closed_routes: [] } };
  }

  edge(a, b) {
    const e = this.edges[`${a}-${b}`];
    if (e) return e;
    const r = this.edges[`${b}-${a}`];
    if (!r) throw new LookupFailure(`no road between ${a} and ${b}`);
    return { ...r, sections: [...r.sections].reverse(), section_seconds: [...r.section_seconds].reverse(), reversed: true };
  }

  candidateRoutes(origin, destination, scenario) {
    const o = this.places[origin];
    const d = this.places[destination];
    if (!o || !d) throw new LookupFailure("unknown origin or destination");
    if (!(o.supported && d.supported) || origin === destination) return [];
    const closed = new Set(scenario.closed_routes || []);
    const out = [];
    for (const r of this.data.routes) {
      if ("origin" in r) {
        // real networks: routes are listed per trip and never reversed (one-way streets)
        if (r.origin === origin && r.destination === destination && !closed.has(r.id)) out.push(r);
        continue;
      }
      const p = r.path;
      if (p[0] === o.node && p[p.length - 1] === d.node) {
        if (!closed.has(r.id)) out.push(r);
      } else if (p[0] === d.node && p[p.length - 1] === o.node) {
        if (!closed.has(r.id)) out.push({ ...r, path: [...p].reverse() });
      }
    }
    return out;
  }
}

// ──────────────────────────────────────────────────────────────── compare
export function walkRoute(net, route, depart, uncovered) {
  let t = depart;
  const sites = [];
  const seen = new Set();
  const line = [net.data.nodes[route.path[0]]];
  let distance = 0;
  let unknownM = 0;
  const cache = {};

  const stamp = (siteId, when) => {
    const site = net.sites[siteId];
    if (!site) throw new LookupFailure(`site ${siteId} missing from dataset`);
    const band = timeBand(net.bands, clockMinutes(when));
    if (!cache[band]) cache[band] = bandTable(net.siteList, band, uncovered);
    const info = cache[band][siteId];
    sites.push({
      id: siteId, name: site.name, kind: site.kind, arrive: fmtIso(when), time_band: band,
      band: info.band, band_label: info.label, flagged: info.flagged,
      covered: info.band !== "unknown", repeat: seen.has(siteId), length_m: site.length_m || 0,
    });
    seen.add(siteId);
  };

  const path = route.path;
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i];
    const b = path[i + 1];
    if (net.sites[a] && a !== path[0]) stamp(a, t);
    const e = net.edge(a, b);
    e.sections.forEach((sid, k) => {
      const geo = net.sites[sid].geometry;
      if (geo) line.push(...(e.reversed ? [...geo].reverse() : geo));
      stamp(sid, t);
      const last = sites[sites.length - 1];
      if (last.band === "unknown" && !last.repeat) unknownM += net.sites[sid].length_m;
      t = addSeconds(t, e.section_seconds[k]);
    });
    distance += e.length_m;
    if (!e.sections.some((sid) => net.sites[sid].geometry)) line.push(net.data.nodes[b]);
  }

  const flags = [];
  for (const s of sites) if (s.flagged && !flags.includes(s.id)) flags.push(s.id);
  const unknownSites = [...new Set(sites.filter((s) => !s.covered).map((s) => s.id))].sort();
  return {
    id: route.id, label: route.label, path: route.path, line,
    duration_s: Math.round((t.epoch - depart.epoch) / 1000), distance_m: distance,
    depart: fmtIso(depart), arrive: fmtIso(t), sites, flags, flag_count: flags.length,
    unknown_m: unknownM, unknown_sites: unknownSites, coverage_ok: unknownSites.length === 0,
  };
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const rankCmp = (a, b) => a.flag_count - b.flag_count || a.duration_s - b.duration_s || cmp(a.id, b.id);
const fmtMin = (m) => (Number.isInteger(Number(m)) ? String(Number(m)) : String(m));

export function explain(chosen, fastest) {
  if (chosen.id === fastest.id) return null;
  const a = new Set(fastest.flags);
  const c = new Set(chosen.flags);
  return {
    vs: fastest.id,
    extra_s: chosen.duration_s - fastest.duration_s,
    extra_m: chosen.distance_m - fastest.distance_m,
    avoided: fastest.flags.filter((s) => !c.has(s)),
    still: chosen.flags.filter((s) => a.has(s)),
    added: chosen.flags.filter((s) => !a.has(s)),
  };
}

export function sharedSites(routes) {
  const sets = routes.map((r) => new Set(r.sites.map((s) => s.id)));
  const first = routes[0];
  const order = first.sites.map((s) => s.id);
  const common = [...sets[0]].filter((id) => sets.every((s) => s.has(id)));
  common.sort((x, y) => order.indexOf(x) - order.indexOf(y));
  const n = routes.length;
  const out = common.map((sid) => {
    const s = first.sites.find((x) => x.id === sid);
    return {
      id: sid, name: s.name, kind: s.kind, routes_shown: n, of: n, label: `${n} of ${n} routes shown`,
      flagged_on: routes.filter((r) => r.flags.includes(sid)).map((r) => r.id),
    };
  });
  // stable sort: flagged first, then junctions
  return out
    .map((s, i) => [s, i])
    .sort(([a, i], [b, j]) => (a.flagged_on.length ? 0 : 1) - (b.flagged_on.length ? 0 : 1)
      || (a.kind !== "junction") - (b.kind !== "junction") || i - j)
    .map(([s]) => s);
}

export function compareRoutes(data, origin, destination, depart, detourMinutes, scenario = "standard") {
  const net = new Network(data);
  const ds = net.dataset;
  if (ds.predictions_enabled === false) throw new PredictionsDisabled(`predictions are disabled for ${ds.id}`);
  if (!net.scenarios[scenario]) throw new LookupFailure(`unknown scenario ${scenario}`);
  if (detourMinutes < 0) throw new Error("detour budget cannot be negative");
  const sc = net.scenarios[scenario];
  const uncovered = new Set(sc.uncovered || []);
  const dep = parseDeparture(depart);

  const base = {
    dataset_id: ds.id, dataset_kind: ds.kind, demo: ds.kind === "fictional", label: ds.label,
    model_version: ds.model_version, forecast_period: ds.forecast_period, scenario,
    depart: fmtIso(dep), detour_minutes: detourMinutes, weekend: isWeekend(dep),
  };

  const candidates = net.candidateRoutes(origin, destination, sc);
  if (!candidates.length) {
    const supported = net.places[origin].supported && net.places[destination].supported;
    const perTrip = data.routes.some((r) => "origin" in r);
    const message = !supported
      ? perTrip ? "This place has no data in this sample." : "This trip is outside the offline demo. Only Home to Campus is supported."
      : perTrip ? "This offline sample only has routes for its listed trips. Pick one of them."
        : "No route found for this trip. Edit the origin, destination or time.";
    return {
      ...base, status: "none", routes: [], shared_sites: [], choice: null, fastest_s: null, budget_s: null, message,
    };
  }

  const routes = candidates.map((r) => walkRoute(net, r, dep, uncovered));
  const fastest = Math.min(...routes.map((r) => r.duration_s));
  const budget = fastest + Math.round(detourMinutes * 60);
  for (const r of routes) {
    r.extra_s = r.duration_s - fastest;
    r.eligible = r.duration_s <= budget;
  }
  routes.sort((a, b) => cmp(a.id, b.id));
  const eligible = routes.filter((r) => r.eligible).sort(rankCmp);
  const fastestRoute = [...routes].sort((a, b) => a.duration_s - b.duration_s || cmp(a.id, b.id))[0];
  const out = { ...base, routes, fastest_s: fastest, budget_s: budget, fastest_route: fastestRoute.id };

  if (routes.length === 1) {
    const only = routes[0];
    return {
      ...out, status: "single", shared_sites: [],
      choice: {
        route_id: only.coverage_ok ? only.id : null,
        reason: only.coverage_ok
          ? "Only one route is available, so there is nothing to compare."
          : "Only one route is available and part of it has no data.",
        comparison: null,
      },
      message: "Only one route is available. Comparisons are omitted.",
    };
  }

  out.shared_sites = sharedSites(routes);
  const missing = eligible.filter((r) => !r.coverage_ok);
  if (missing.length) {
    const km = missing.reduce((s, r) => s + r.unknown_m, 0) / 1000;
    return {
      ...out, status: "withheld", message: null,
      choice: {
        route_id: null,
        reason: `Ranking withheld: route ${missing.map((r) => r.id).join(", ")} has ${km.toFixed(1)} km without crash data, so a fair flag count is not possible.`,
        comparison: null,
      },
    };
  }

  const best = eligible[0];
  const reason = best.id === fastestRoute.id
    ? `Route ${best.id} is the fastest and no route within +${fmtMin(detourMinutes)} min has fewer flagged sites.`
    : `Route ${best.id} has the fewest flagged sites (${best.flag_count}) within +${fmtMin(detourMinutes)} min of the fastest route.`;
  return { ...out, status: "ok", message: null, choice: { route_id: best.id, reason, comparison: explain(best, fastestRoute) } };
}

export function hotspotLayer(data, band, scenario = "standard") {
  const net = new Network(data);
  if (!net.bands.some((b) => b.id === band)) throw new LookupFailure(`unknown time band ${band}`);
  const sc = net.scenarios[scenario];
  if (!sc) throw new LookupFailure(`unknown scenario ${scenario}`);
  return { band, sites: bandTable(net.siteList, band, new Set(sc.uncovered || [])) };
}

// ──────────────────────────────────────────────────────────────── site summary
const dayType = (d) => {
  const day = new Date(`${d}T00:00:00Z`).getUTCDay();
  return day === 0 || day === 6 ? "weekend" : "weekday";
};
const count = (rows, key) => rows.reduce((acc, r) => ((acc[r[key]] = (acc[r[key]] || 0) + 1), acc), {});
const suppress = (obj, k) => Object.fromEntries(Object.entries(obj).map(([key, n]) => [key, k && n > 0 && n < k ? null : n]));

export function siteSummary(data, siteId, filters = {}, scenario = "standard") {
  const net = new Network(data);
  const site = net.sites[siteId];
  if (!site) throw new LookupFailure(`unknown site ${siteId}`);
  const sc = net.scenarios[scenario];
  if (!sc) throw new LookupFailure(`unknown scenario ${scenario}`);
  const uncovered = new Set(sc.uncovered || []);
  const ds = net.dataset;
  const k = Number(ds.min_group_size || 0);
  const keys = ["time_band", "severity", "vehicle", "weather", "day_type"];
  const f = Object.fromEntries(Object.entries(filters || {}).filter(([key, v]) => keys.includes(key) && v && v !== "all"));

  const rows = (data.history || [])
    .filter((r) => r.site_id === siteId)
    .map((r) => ({ ...r, time_band: timeBand(net.bands, minutesOf(r.time)), day_type: dayType(r.date) }));
  const sevPresent = SEVERITIES.filter((s) => rows.some((r) => r.severity === s));
  const available = {
    time_band: net.bands.map((b) => b.id),
    day_type: ["weekday", "weekend"],
    severity: sevPresent.length ? sevPresent : SEVERITIES,
    vehicle: [...new Set(rows.map((r) => r.vehicle).filter(Boolean))].sort(),
    weather: [...new Set(rows.map((r) => r.weather).filter(Boolean))].sort(),
  };
  const disabled = ["vehicle", "weather"].filter((key) => !available[key].length);
  const ignored = Object.keys(f).filter((key) => disabled.includes(key));
  const picked = rows.filter((r) => Object.entries(f).every(([key, want]) => disabled.includes(key) || r[key] === want));
  const sev = { slight: 0, serious: 0, fatal: 0, ...count(picked, "severity") };
  const weather = count(picked.map((r) => ({ w: r.weather || "not recorded" })), "w");
  const covered = site.covered !== false && !uncovered.has(siteId);

  return {
    site: {
      id: site.id, name: site.name, kind: site.kind, junction_type: site.junction_type ?? null,
      road_class: site.road_class ?? null, length_m: site.length_m ?? null,
      traffic_volume: site.traffic_volume ?? null,
      traffic_volume_note: site.traffic_volume != null ? null : "Unknown: no reliable count of vehicles passing this site",
      covered,
    },
    dataset: { id: ds.id, kind: ds.kind, label: ds.label, origin: ds.origin, licence: ds.licence, region: ds.region },
    history: {
      source: ds.origin, period: ds.history_period, filters: f, filters_available: available,
      filters_disabled: disabled, filters_ignored: ignored,
      total: k && picked.length > 0 && picked.length < k ? null : picked.length,
      by_severity: suppress(sev, k), by_time_band: suppress(count(picked, "time_band"), k),
      by_vehicle: suppress(count(picked.filter((r) => r.vehicle), "vehicle"), k), by_weather: suppress(weather, k),
      min_group_size: k, note: "Observed reports only. Counts depend on traffic volume and reporting.",
    },
    forecast: {
      model_version: ds.model_version, period: ds.forecast_period, covered,
      bands: net.bands.map((b) => ({ time_band: b.id, time_band_label: b.label, ...bandTable(net.siteList, b.id, uncovered)[siteId] })),
      note: "Model rank for review planning. It is not an individual's crash probability.",
    },
  };
}

// ──────────────────────────────────────────────────────────────── late responses
// Only the newest request may update the screen (E06): an older answer that
// arrives late is dropped instead of replacing a newer selection.
export function latestOnly() {
  let seq = 0;
  return async (promiseFactory, apply) => {
    const mine = ++seq;
    const value = await promiseFactory();
    if (mine === seq) apply(value);
    return mine === seq;
  };
}
