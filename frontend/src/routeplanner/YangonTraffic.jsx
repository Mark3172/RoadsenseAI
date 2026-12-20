import React, { useEffect, useMemo, useRef, useState } from "react";
import { MapPin, Navigation, Clock, AlertTriangle } from "lucide-react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Panel } from "../ui.jsx";
import data from "./yangon_roads.json";
import { BANDS, BAND_COLOURS, BAND_LABELS, estimate, nearestNode, routes as findRoutes } from "./yangonTraffic.js";

// Estimated traffic for central Yangon on a free OpenStreetMap map.
// No API key, no live data: road colours and times come from the RoadSense
// estimate (road type x hour x weekday), see yangonTraffic.js.

const STORE = "rs-yangon-traffic-v1";
const fmtMin = (s) => `${Math.max(1, Math.round(s / 60))} min`;
const fmtKm = (m) => `${(m / 1000).toFixed(1)} km`;
const fmtHour = (h) => `${String(h).padStart(2, "0")}:00`;
const OTHER_ROUTE = "#9AA8B8";
const ROUTE_BLUE = "#1A73E8";

// Free basemaps, no key: OpenStreetMap for streets, Esri World Imagery for satellite.
const OSM = ["https://tile.openstreetmap.org/{z}/{x}/{y}.png", '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'];
const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services";
const BASEMAPS = {
  street: { label: "Street", layers: [OSM] },
  satellite: {
    label: "Satellite",
    layers: [
      [`${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`, "Imagery &copy; Esri, Maxar, Earthstar Geographics"],
      [`${ESRI}/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`, "Labels &copy; Esri"],
    ],
  },
  dark: { label: "Dark", layers: [OSM] }, // OpenStreetMap tiles, darkened in CSS
};
const MAIN = new Set(["motorway", "trunk", "primary", "secondary"]);
// line width like a traffic map: thicker for big roads and when zoomed in
const roadWeight = (cls, z) => (MAIN.has(cls) ? (cls === "secondary" ? 0.8 : 1) : 0.6) * Math.max(1.5, Math.min(7, (z - 10.5) * 1.3));

const pinIcon = (end) => L.divIcon({
  className: "yt-pin",
  html: end
    ? '<svg width="30" height="42" viewBox="0 0 30 42"><path d="M15 41C15 41 28 25 28 14.5A13 13 0 0 0 2 14.5C2 25 15 41 15 41Z" fill="#EA4335" stroke="#A52714" stroke-width="1.5"/><circle cx="15" cy="14.5" r="5" fill="#7A1B10"/></svg>'
    : '<svg width="22" height="22" viewBox="0 0 22 22"><circle cx="11" cy="11" r="9" fill="#fff" stroke="#5F6368" stroke-width="1.5"/><circle cx="11" cy="11" r="5" fill="#1A73E8"/></svg>',
  iconSize: end ? [30, 42] : [22, 22],
  iconAnchor: end ? [15, 41] : [11, 11],
});

// Current hour and weekday in Yangon (UTC+06:30), whatever the computer's time zone.
function yangonNow() {
  const d = new Date(Date.now() + 6.5 * 3600 * 1000);
  const day = d.getUTCDay();
  return { hour: d.getUTCHours(), weekend: day === 0 || day === 6 };
}

const load = () => {
  const now = yangonNow();
  const base = { from: "uni", to: "sule", hour: now.hour, weekend: now.weekend, basemap: "street" };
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
    const tot = { free: 0, slow: 0, busy: 0, heavy: 0 };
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
    const base = L.layerGroup().addTo(map);
    const renderer = L.canvas({ padding: 0.3 });
    const roads = data.edges.map((e) => L.polyline(e.pts, { renderer, opacity: 0.95, lineCap: "round", interactive: false }));
    const roadLayer = L.layerGroup().addTo(map);
    const routeLayer = L.layerGroup().addTo(map);
    const restyle = () => {
      const z = map.getZoom();
      roads.forEach((line, i) => {
        const e = data.edges[i];
        const show = MAIN.has(e.cls) || z >= 14.5;
        if (show && !roadLayer.hasLayer(line)) roadLayer.addLayer(line);
        if (!show && roadLayer.hasLayer(line)) roadLayer.removeLayer(line);
        line.setStyle({ weight: roadWeight(e.cls, z) });
      });
    };
    map.on("zoomend", restyle);
    restyle();
    map.on("click", (ev) => {
      const which = pickRef.current;
      if (!which) return;
      setPins((p) => ({ ...p, [which]: { lat: ev.latlng.lat, lng: ev.latlng.lng } }));
      setSt((s) => ({ ...s, [which]: "pin" }));
      setPick(null);
    });
    map.attributionControl.addAttribution("Road data: OpenStreetMap via Overture · traffic colours are RoadSense estimates");
    m.current = { map, roads, routeLayer, base, renderer, fitted: null };
    return () => {
      // stop Leaflet's pending canvas redraw before the map goes away, or it
      // draws on a removed canvas ("Cannot read properties of undefined")
      map.off();
      map.stop();
      routeLayer.clearLayers();
      roadLayer.clearLayers();
      if (renderer._redrawRequest) L.Util.cancelAnimFrame(renderer._redrawRequest);
      renderer._redrawRequest = null;
      map.remove();
      m.current = null;
    };
  }, []);

  useEffect(() => {
    m.current?.roads.forEach((line, i) => line.setStyle({ color: BAND_COLOURS[est[i].band] }));
  }, [est]);

  useEffect(() => {
    const g = m.current;
    if (!g) return;
    g.base.clearLayers();
    (BASEMAPS[st.basemap] || BASEMAPS.street).layers.forEach(([url, attribution]) =>
      L.tileLayer(url, { maxZoom: 19, attribution, detectRetina: false }).addTo(g.base));
    el.current.dataset.basemap = st.basemap;
  }, [st.basemap]);

  useEffect(() => {
    const g = m.current;
    if (!g) return;
    g.routeLayer.clearLayers();
    const ends = [a, b].map((n) => (n == null ? null : data.nodes[n]));
    (result || []).filter((r) => r.id !== selected).forEach((r) => {
      L.polyline(r.path, { color: "#5F6B7A", weight: 9, opacity: 0.9 }).on("click", () => setSelected(r.id)).addTo(g.routeLayer);
      L.polyline(r.path, { color: OTHER_ROUTE, weight: 6, opacity: 1 }).on("click", () => setSelected(r.id)).addTo(g.routeLayer);
    });
    const sel = result?.find((r) => r.id === selected);
    if (sel) {
      // blue route with its traffic shown inside, like a navigation app
      L.polyline(sel.path, { color: "#0B57D0", weight: 13, opacity: 1, interactive: false }).addTo(g.routeLayer);
      L.polyline(sel.path, { color: ROUTE_BLUE, weight: 10, opacity: 1, interactive: false }).addTo(g.routeLayer);
      sel.pieces.forEach((p) => p.band !== "free" && L.polyline(p.pts, { color: BAND_COLOURS[p.band], weight: 4, opacity: 1, interactive: false }).addTo(g.routeLayer));
    }
    ends.forEach((p, i) => p && L.marker(p, { icon: pinIcon(i === 1), keyboard: false })
      .bindTooltip(i ? "Destination" : "Start", { direction: "top", offset: [0, i ? -36 : -10] }).addTo(g.routeLayer));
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
          <div className="lt-basemap sw-seg" role="group" aria-label="Map style">
            {Object.entries(BASEMAPS).map(([id, b]) => (
              <button key={id} data-on={st.basemap === id ? "1" : "0"} aria-pressed={st.basemap === id} onClick={() => set({ basemap: id })}>{b.label}</button>
            ))}
          </div>
          <div className="lt-legend" aria-label="Estimated traffic colours">
            {BANDS.map((k) => <span key={k}><i style={{ background: BAND_COLOURS[k] }} /> {BAND_LABELS[k]} {Math.round(share[k] * 100)}%</span>)}
            <span><i style={{ background: ROUTE_BLUE }} /> Your route</span>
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
              <span className="lt-bar" aria-label={`${Math.round((r.share.busy + r.share.heavy) * 100)}% busy, ${Math.round(r.share.slow * 100)}% slow`}>
                <i style={{ width: `${r.share.free * 100}%`, background: BAND_COLOURS.free }} />
                <i style={{ width: `${r.share.slow * 100}%`, background: BAND_COLOURS.slow }} />
                <i style={{ width: `${r.share.busy * 100}%`, background: BAND_COLOURS.busy }} />
                <i style={{ width: `${r.share.heavy * 100}%`, background: BAND_COLOURS.heavy }} />
              </span>
              <span className="rp-sub">{Math.round((r.share.busy + r.share.heavy) * 100)}% busy or heavy · {Math.round(r.share.slow * 100)}% slow</span>
            </button>
          ))}
          <p className="rp-sub">Roads: {data.dataset.roads}. Main roads only. Crash-risk flags for Yangon: not available until records are confirmed.</p>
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
