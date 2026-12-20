// Estimated traffic for central Yangon (no live data, no API key).
// Speed = free-flow speed for the road type x an hourly slow-down, scaled by how
// much that road type feels rush hour, softer at weekends, slower downtown in
// the day. The numbers live in yangon_roads.json "model" (built by
// routeplanner/build_yangon_traffic.py) and are explained in docs/ROUTE-PLANNER.md.

const R = 6371000;
const rad = Math.PI / 180;
export const dist = (a, b) => {
  const dLat = (b[0] - a[0]) * rad, dLng = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

/** Speed multiplier (1 = free flow) for a road type at an hour. */
export function factor(model, cls, hour, weekend, mid) {
  const base = model.weekday_main[hour];
  let s = model.sensitivity[cls] ?? 0.5;
  if (weekend) s *= model.weekend_sensitivity;
  let f = 1 - (1 - base) * s;
  const d = model.downtown;
  if (mid && hour >= d.from_h && hour <= d.to_h && dist(mid, [d.lat, d.lng]) <= d.radius_m) f *= d.factor;
  return Math.max(0.2, Math.min(1, f));
}

export const band = (model, f) =>
  f >= model.bands.free ? "free" : f >= model.bands.slow ? "slow" : f >= (model.bands.heavy ?? 0.4) ? "busy" : "heavy";
// the familiar traffic-map palette: green, orange, red, dark red
export const BAND_COLOURS = { free: "#34C759", slow: "#FF9F0A", busy: "#E5322D", heavy: "#8B1A1A" };
export const BAND_LABELS = { free: "Free flow", slow: "Slow", busy: "Busy", heavy: "Heavy" };
export const BANDS = ["free", "slow", "busy", "heavy"];

// Stable pseudo-random number in [-1, 1] for an edge and hour, so traffic is
// patchy like real streets but the same every time you look at that hour.
function jitter(i, hour) {
  let x = (i + 1) * 374761393 + (hour + 1) * 668265263;
  x = (x ^ (x >>> 13)) * 1274126177;
  x ^= x >>> 16;
  return ((x >>> 0) / 4294967295) * 2 - 1;
}

function nodeDegree(data) {
  if (data._deg) return data._deg;
  const deg = new Uint8Array(data.nodes.length);
  data.edges.forEach((e) => { deg[e.a]++; deg[e.b]++; });
  Object.defineProperty(data, "_deg", { value: deg });
  return deg;
}

/** Per-edge estimate for one hour: { f, band, seconds }. */
export function estimate(data, hour, weekend) {
  const m = data.model;
  const v = m.variation || { spread: 0, busy_junction: 1 };
  const deg = nodeDegree(data);
  return data.edges.map((e, i) => {
    const mid = e.pts[Math.floor(e.pts.length / 2)];
    let f = factor(m, e.cls, hour, weekend, mid);
    if (f < 1) {
      // patchy, like real traffic: up to +/- spread around the estimate, and
      // queues near big junctions (4+ roads meeting) at busy times
      f *= 1 + v.spread * jitter(i, hour);
      if (Math.max(deg[e.a], deg[e.b]) >= 4) f *= v.busy_junction;
      f = Math.max(0.2, Math.min(1, f));
    }
    const free = Math.min(m.free_speed_kmh[e.cls] ?? 25, e.max || 999);
    return { f, band: band(m, f), seconds: e.len / ((free * f) / 3.6) };
  });
}

function adjacency(data) {
  if (data._adj) return data._adj;
  const adj = data.nodes.map(() => []);
  data.edges.forEach((e, i) => {
    adj[e.a].push([i, e.b]);
    if (!e.oneway) adj[e.b].push([i, e.a]);
  });
  Object.defineProperty(data, "_adj", { value: adj });
  return adj;
}

// Dijkstra with a small binary heap. cost(i) = seconds of edge i (+ junction delay).
function shortest(data, from, to, cost) {
  const n = data.nodes.length;
  const best = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const via = new Int32Array(n).fill(-1);
  const heap = [[0, from]];
  best[from] = 0;
  const adj = adjacency(data);
  const push = (x) => {
    heap.push(x);
    let i = heap.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= x[0]) break; heap[i] = heap[p]; i = p; }
    heap[i] = x;
  };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        const v = (k) => (k === i ? last[0] : heap[k][0]);
        if (l < heap.length && heap[l][0] < v(m)) m = l;
        if (r < heap.length && heap[r][0] < v(m)) m = r;
        if (m === i) break;
        heap[i] = heap[m]; i = m;
      }
      heap[i] = last;
    }
    return top;
  };
  while (heap.length) {
    const [d, u] = pop();
    if (d > best[u]) continue;
    if (u === to) break;
    for (const [ei, v] of adj[u]) {
      const nd = d + cost(ei);
      if (nd < best[v]) { best[v] = nd; prev[v] = u; via[v] = ei; push([nd, v]); }
    }
  }
  if (!Number.isFinite(best[to])) return null;
  const edges = [];
  const nodes = [to];
  for (let v = to; v !== from; v = prev[v]) { edges.push(via[v]); nodes.push(prev[v]); }
  return { edges: edges.reverse(), nodes: nodes.reverse() };
}

/** Up to 3 different routes, ranked by estimated time at that hour. */
export function routes(data, fromNode, toNode, hour, weekend) {
  const est = estimate(data, hour, weekend);
  const jd = data.model.junction_delay_s;
  const pen = new Float64Array(data.edges.length).fill(1);
  const found = [];
  for (let k = 0; k < 6 && found.length < 3; k++) {
    const p = shortest(data, fromNode, toNode, (i) => est[i].seconds * pen[i] + jd);
    if (!p) break;
    p.edges.forEach((i) => (pen[i] *= 1.6));
    const key = p.edges.join(",");
    if (found.some((f) => f.key === key)) continue;
    const len = p.edges.reduce((s, i) => s + data.edges[i].len, 0);
    const similar = found.some((f) => {
      const shared = p.edges.filter((i) => f.set.has(i)).reduce((s, i) => s + data.edges[i].len, 0);
      return shared / len > 0.7;
    });
    if (similar) continue;
    found.push({ ...p, key, set: new Set(p.edges) });
  }
  const out = found.map((p) => describe(data, est, p, jd));
  out.sort((a, b) => a.seconds - b.seconds);
  const fastest = out[0]?.seconds;
  return out
    .filter((r) => r.seconds <= fastest * 1.5)
    .map((r, i) => ({ ...r, id: String.fromCharCode(65 + i) }));
}

function describe(data, est, p, jd) {
  let seconds = 0, freeSeconds = 0, length = 0;
  const byBand = { free: 0, slow: 0, busy: 0, heavy: 0 };
  const names = new Map();
  const pieces = [];
  let cur = p.nodes[0];
  p.edges.forEach((i) => {
    const e = data.edges[i];
    const fwd = e.a === cur;
    cur = fwd ? e.b : e.a;
    const pts = fwd ? e.pts : [...e.pts].reverse();
    seconds += est[i].seconds + jd;
    freeSeconds += est[i].seconds * est[i].f + jd;
    length += e.len;
    byBand[est[i].band] += e.len;
    if (e.name) names.set(e.name, (names.get(e.name) || 0) + e.len);
    pieces.push({ pts, band: est[i].band });
  });
  const via = [...names.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([n]) => n).join(" and ");
  return {
    seconds: Math.round(seconds), free_s: Math.round(freeSeconds), delay_s: Math.round(seconds - freeSeconds),
    distance_m: length, via, pieces, share: Object.fromEntries(Object.entries(byBand).map(([k, v]) => [k, length ? v / length : 0])),
    path: pieces.flatMap((x, i) => (i ? x.pts.slice(1) : x.pts)),
  };
}

export function nearestNode(data, lat, lng) {
  let best = -1, bd = Infinity;
  const c = Math.cos(lat * rad);
  data.nodes.forEach(([a, b], i) => {
    const d = (a - lat) ** 2 + ((b - lng) * c) ** 2;
    if (d < bd) { bd = d; best = i; }
  });
  return best;
}
