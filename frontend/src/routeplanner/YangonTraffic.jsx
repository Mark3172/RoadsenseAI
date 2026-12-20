import React, { useEffect, useMemo, useRef, useState } from "react";
import { MapPin, Navigation, Clock, AlertTriangle } from "lucide-react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Panel } from "../ui.jsx";
import data from "./yangon_roads.json";
import { BAND_COLOURS, BAND_LABELS, estimate, nearestNode, routes as findRoutes } from "./yangonTraffic.js";

// Estimated traffic for central Yangon on a free OpenStreetMap map.
// No API key, no live data: road colours and times come from the RoadSense
// estimate (road type x hour x weekday), see yangonTraffic.js.

const STORE = "rs-yangon-traffic-v1";
const fmtMin = (s) => `${Math.max(1, Math.round(s / 60))} min`;
const fmtKm = (m) => `${(m / 1000).toFixed(1)} km`;
const fmtHour = (h) => `${String(h).padStart(2, "0")}:00`;
const OTHER_ROUTE = "#7CC4FF";

// Current hour and weekday in Yangon (UTC+06:30), whatever the computer's time zone.
function yangonNow() {
  const d = new Date(Date.now() + 6.5 * 3600 * 1000);
  const day = d.getUTCDay();
  return { hour: d.getUTCHours(), weekend: day === 0 || day === 6 };
}

const load = () => {
  const now = yangonNow();
  const base = { from: "uni", to: "sule", hour: now.hour, weekend: now.weekend };
  try { return { ...base, ...JSON.parse(sessionStorage.getItem(STORE) || "{}") }; } catch { return base; }
};

export default function YangonTraffic() {
  const [st, setSt] = useState(load);
  const set = (p) => setSt((s) => ({ ...s, ...p }));
  const [pins, setPins] = useState({ from: null, to: null });
  const [pick, setPick] = useState(null);
  const [selected, setSelected] = useState("A");
  const pickRef = useRef(pick);
  pickRef.current = pick;
  useEffect(() => sessionStorage.setItem(STORE, JSON.stringify(st)), [st]);

  const est = useMemo(() => estimate(data, st.hour, st.weekend), [st.hour, st.weekend]);
  const share = useMemo(() => {
    const tot = { free: 0, slow: 0, busy: 0 };
    let all = 0;
    data.edges.forEach((e, i) => { tot[est[i].band] += e.len; all += e.len; });
    return Object.fromEntries(Object.entries(tot).map(([k, v]) => [k, v / all]));
  }, [est]);

  const nodeOf = (which) => {
    const k = st[which];
    if (k === "pin") return pins[which] ? nearestNode(data, pins[which].lat, pins[which].lng) : null;
    return data.places.find((p) => p.id === k)?.node ?? null;
  };
  const a = nodeOf("from");
  const b = nodeOf("to");
  const result = useMemo(() => (a == null || b == null || a === b ? null : findRoutes(data, a, b, st.hour, st.weekend)), [a, b, st.hour, st.weekend]);
  useEffect(() => { if (result && !result.some((r) => r.id === selected)) setSelected("A"); }, [result, selected]);

  // ── map
  const el = useRef(null);
  const m = useRef(null);
  useEffect(() => {
    const map = L.map(el.current, { center: [16.82, 96.15], zoom: 13, preferCanvas: true, zoomSnap: 0.5 });
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors · traffic colours are RoadSense estimates',
      className: "yt-tiles",
    }).addTo(map);
    const renderer = L.canvas({ padding: 0.3 });
    const roads = data.edges.map((e) => L.polyline(e.pts, { renderer, weight: e.cls === "primary" || e.cls === "trunk" ? 3.5 : 2.2, opacity: 0.9, interactive: false }).addTo(map));
    const routeLayer = L.layerGroup().addTo(map);
    map.on("click", (ev) => {
      const which = pickRef.current;
      if (!which) return;
      setPins((p) => ({ ...p, [which]: { lat: ev.latlng.lat, lng: ev.latlng.lng } }));
      setSt((s) => ({ ...s, [which]: "pin" }));
      setPick(null);
    });
    m.current = { map, roads, routeLayer, renderer, fitted: null };
    return () => { map.remove(); m.current = null; };
  }, []);

  useEffect(() => {
    m.current?.roads.forEach((line, i) => line.setStyle({ color: BAND_COLOURS[est[i].band] }));
  }, [est]);

  useEffect(() => {
    const g = m.current;
    if (!g) return;
    g.routeLayer.clearLayers();
    const ends = [a, b].map((n) => (n == null ? null : data.nodes[n]));
    (result || []).filter((r) => r.id !== selected).forEach((r) => {
      L.polyline(r.path, { color: OTHER_ROUTE, weight: 6, opacity: 0.85 }).on("click", () => setSelected(r.id)).addTo(g.routeLayer);
    });
    const sel = result?.find((r) => r.id === selected);
    if (sel) {
      L.polyline(sel.path, { color: "#0B1C35", weight: 12, opacity: 0.9, interactive: false }).addTo(g.routeLayer);
      sel.pieces.forEach((p) => L.polyline(p.pts, { color: BAND_COLOURS[p.band], weight: 7, opacity: 1, interactive: false }).addTo(g.routeLayer));
    }
    ends.forEach((p, i) => p && L.circleMarker(p, { radius: 9, color: "#fff", weight: 2, fillColor: i ? "#EF4444" : "#0EA5E9", fillOpacity: 1 })
      .bindTooltip(i ? "Destination" : "Start").addTo(g.routeLayer));
    const key = `${a}-${b}`;
    if (result?.length && g.fitted !== key) {
      g.map.fitBounds(L.latLngBounds(result.flatMap((r) => r.path)), { padding: [40, 40] });
      g.fitted = key;
    }
  }, [result, selected, a, b]);

  const best = result?.[0];
  const nameOf = (which) => (st[which] === "pin" ? "your map pin" : data.places.find((p) => p.id === st[which])?.name);

  return (
    <div className="lt">
      <div className="lt-notice" role="note">
        <span className="lt-live" data-est="1"><Clock size={12} /> Estimated, not live</span>
        <span>
          Road colours and times are a <b>RoadSense estimate</b> from road type, hour and weekday (main roads slow most at about 8 AM and 5 PM, downtown is slower in the day).
          They are not measured traffic and <b>not crash risk</b>: there are no confirmed Yangon crash records yet. Free map, no key needed.
        </span>
      </div>

      <Panel title="Trip in central Yangon">
        <div className="lt-form">
          <End label="From" which="from" st={st} set={set} pin={pins.from} pick={pick} setPick={setPick} />
          <End label="To" which="to" st={st} set={set} pin={pins.to} pick={pick} setPick={setPick} />
          <div className="lt-time">
            <label>
              <span>Leave at (Yangon time): <b>{fmtHour(st.hour)}</b></span>
              <input type="range" min="0" max="23" step="1" value={st.hour} onChange={(e) => set({ hour: Number(e.target.value) })} aria-label="Hour of departure" />
            </label>
            <div className="sw-seg" role="group" aria-label="Day type">
              <button data-on={!st.weekend ? "1" : "0"} aria-pressed={!st.weekend} onClick={() => set({ weekend: false })}>Weekday</button>
              <button data-on={st.weekend ? "1" : "0"} aria-pressed={st.weekend} onClick={() => set({ weekend: true })}>Weekend</button>
              <button onClick={() => set(yangonNow())}>Now</button>
            </div>
          </div>
        </div>
        {pick && <p className="lt-pick" role="status"><MapPin size={14} /> Click the map to set the {pick === "from" ? "start" : "destination"}.</p>}
        {a != null && a === b && <p className="lt-err" role="alert"><AlertTriangle size={14} /> Start and destination are the same place.</p>}
      </Panel>

      {best && (
        <div className="rp-outcome" role="status">
          <Navigation size={16} />
          <span>
            <b>Quickest at {fmtHour(st.hour)} on a {st.weekend ? "weekend" : "weekday"}: route A, about {fmtMin(best.seconds)}</b>
            {best.delay_s >= 60 ? ` (about ${fmtMin(best.delay_s)} slower than with empty roads)` : " (roads mostly free)"}.
            {" "}{nameOf("from")} to {nameOf("to")}. Estimate, not live traffic.
          </span>
        </div>
      )}

      <div className="lt-main">
        <div className="lt-map-wrap">
          <div className="lt-map" ref={el} aria-label="Map of central Yangon with estimated traffic on main roads" />
          <div className="lt-legend" aria-label="Estimated traffic colours">
            {["free", "slow", "busy"].map((k) => <span key={k}><i style={{ background: BAND_COLOURS[k] }} /> {BAND_LABELS[k]} {Math.round(share[k] * 100)}%</span>)}
            <span><i style={{ background: OTHER_ROUTE }} /> Other routes</span>
          </div>
        </div>

        <div className="lt-side">
          {!result && <p className="rp-sub">Pick a start and destination. Routes update as you move the time slider.</p>}
          {result?.length === 0 && <p className="lt-err">No route found between these points on the main-road map.</p>}
          {result?.map((r) => (
            <button key={r.id} className="lt-card" data-on={r.id === selected ? "1" : "0"} onClick={() => setSelected(r.id)} aria-pressed={r.id === selected}>
              <span className="lt-card-head">
                <span className="rp-letter">{r.id}</span>
                <b>{r.id === "A" ? "Quickest" : `+${fmtMin(r.seconds - best.seconds)} vs A`}</b>
              </span>
              {r.via && <span className="rp-sub lt-via">via {r.via}</span>}
              <span className="lt-stats">
                <span><small>Estimated</small>{fmtMin(r.seconds)}</span>
                <span><small>Empty roads</small>{fmtMin(r.free_s)}</span>
                <span><small>Distance</small>{fmtKm(r.distance_m)}</span>
              </span>
              <span className="lt-bar" aria-label={`${Math.round(r.share.busy * 100)}% busy, ${Math.round(r.share.slow * 100)}% slow`}>
                <i style={{ width: `${r.share.free * 100}%`, background: BAND_COLOURS.free }} />
                <i style={{ width: `${r.share.slow * 100}%`, background: BAND_COLOURS.slow }} />
                <i style={{ width: `${r.share.busy * 100}%`, background: BAND_COLOURS.busy }} />
              </span>
              <span className="rp-sub">{Math.round(r.share.busy * 100)}% busy · {Math.round(r.share.slow * 100)}% slow</span>
            </button>
          ))}
          <p className="rp-sub">Roads: {data.dataset.roads}. Main roads only. Crash-risk flags for Yangon: not available until records are confirmed; see the Route planner tab for how they work.</p>
        </div>
      </div>
    </div>
  );
}

function End({ label, which, st, set, pin, pick, setPick }) {
  return (
    <div className="lt-end">
      <label>
        <span>{label}</span>
        <select value={st[which]} onChange={(e) => set({ [which]: e.target.value })}>
          {data.places.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          <option value="pin" disabled={!pin}>{pin ? "Pin on the map" : "Pin on the map (use Pick on map)"}</option>
        </select>
      </label>
      <button className="lt-link" data-on={pick === which ? "1" : "0"} onClick={() => setPick(pick === which ? null : which)}>
        <MapPin size={12} /> {pick === which ? "Cancel" : "Pick on map"}
      </button>
    </div>
  );
}
