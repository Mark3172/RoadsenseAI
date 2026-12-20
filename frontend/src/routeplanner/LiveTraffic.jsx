import React, { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, MapPin, KeyRound, AlertTriangle, Navigation } from "lucide-react";
import { Panel } from "../ui.jsx";
import {
  SPEED_COLOURS, YANGON, YANGON_PLACES, computeTrafficRoutes, getMapsKey, loadGoogleMaps, saveBrowserKey,
} from "./googleMaps.js";

// Live traffic for the Yangon Region on Google Maps.
// What is live: Google's traffic layer and the route times in traffic.
// What is NOT here: crash-risk flags. There are no confirmed Yangon crash
// records yet, so this view never colours anything by safety.

const REFRESH_MS = 5 * 60 * 1000;
const STORE = "rs-live-traffic-v1";
const fmtMin = (s) => `${Math.max(1, Math.round(s / 60))} min`;
const fmtKm = (m) => `${(m / 1000).toFixed(1)} km`;
const yangonClock = (d) => d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Yangon" });
const placeById = (id) => YANGON_PLACES.find((p) => p.id === id);

const loadTrip = () => {
  try {
    return { from: "uni", to: "sule", fromText: "", toText: "", ...JSON.parse(sessionStorage.getItem(STORE) || "{}") };
  } catch {
    return { from: "uni", to: "sule", fromText: "", toText: "" };
  }
};

// A trip end is a preset id, "custom" (typed address) or "pin" (clicked on the map).
function endpoint(kind, text, pin) {
  if (kind === "custom") return text.trim() ? `${text.trim()}, Yangon, Myanmar` : null;
  if (kind === "pin") return pin;
  return placeById(kind) || null;
}
const endpointLabel = (kind, text, pin) =>
  kind === "custom" ? text || "typed address" : kind === "pin" ? (pin ? `map pin ${pin.lat.toFixed(4)}, ${pin.lng.toFixed(4)}` : "map pin") : placeById(kind)?.name;

export default function LiveTraffic() {
  const [{ key, from: keyFrom }, setKeyInfo] = useState(getMapsKey);
  const [trip, setTrip] = useState(loadTrip);
  const [pins, setPins] = useState({ from: null, to: null });
  const [pickMode, setPickMode] = useState(null); // "from" | "to" | null
  const [mapsErr, setMapsErr] = useState(null);
  const [mapReady, setMapReady] = useState(false);
  const [traffic, setTraffic] = useState(true);
  const [routes, setRoutes] = useState(null);
  const [selected, setSelected] = useState("A");
  const [status, setStatus] = useState({ busy: false, err: null, at: null });

  const mapEl = useRef(null);
  const g = useRef({}); // map, trafficLayer, overlays
  const pickRef = useRef(pickMode);
  pickRef.current = pickMode;

  useEffect(() => sessionStorage.setItem(STORE, JSON.stringify(trip)), [trip]);

  // ── load Google Maps and draw the Yangon map with the live traffic layer
  useEffect(() => {
    if (!key || !mapEl.current) return undefined;
    let dead = false;
    setMapsErr(null);
    loadGoogleMaps(key)
      .then((maps) => {
        if (dead) return;
        const map = new maps.Map(mapEl.current, {
          center: YANGON, zoom: 12, mapTypeControl: false, streetViewControl: false, fullscreenControl: true,
          clickableIcons: false, gestureHandling: "greedy",
        });
        const trafficLayer = new maps.TrafficLayer();
        trafficLayer.setMap(map);
        map.addListener("click", (e) => {
          const which = pickRef.current;
          if (!which) return;
          const p = { lat: e.latLng.lat(), lng: e.latLng.lng() };
          setPins((old) => ({ ...old, [which]: p }));
          setTrip((t) => ({ ...t, [which]: "pin" }));
          setPickMode(null);
        });
        g.current = { maps, map, trafficLayer, overlays: [] };
        setMapReady(true);
      })
      .catch((e) => !dead && setMapsErr(e.message));
    return () => { dead = true; };
  }, [key]);

  useEffect(() => {
    const { trafficLayer, map } = g.current;
    if (trafficLayer) trafficLayer.setMap(traffic ? map : null);
  }, [traffic, mapReady]);

  // ── routes with live traffic
  const abortRef = useRef(null);
  const findRoutes = useCallback(async () => {
    const o = endpoint(trip.from, trip.fromText, pins.from);
    const d = endpoint(trip.to, trip.toText, pins.to);
    if (!o || !d) { setStatus({ busy: false, err: "Pick both a start and a destination.", at: null }); return; }
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setStatus((s) => ({ ...s, busy: true, err: null }));
    try {
      const rs = await computeTrafficRoutes(key, o, d, { signal: ac.signal });
      if (ac.signal.aborted) return;
      setRoutes(rs);
      setSelected((s) => (rs.some((r) => r.id === s) ? s : "A"));
      setStatus({ busy: false, err: rs.length ? null : "Google found no driving route for this trip.", at: new Date() });
    } catch (e) {
      if (e.name === "AbortError") return;
      setStatus({ busy: false, err: e.message, at: null });
    }
  }, [key, trip, pins]);

  // refresh the route times every 5 minutes while this tab is visible
  useEffect(() => {
    if (!routes || !key) return undefined;
    const t = setInterval(() => { if (document.visibilityState === "visible") findRoutes(); }, REFRESH_MS);
    return () => clearInterval(t);
  }, [routes, key, findRoutes]);

  // ── draw routes + pins
  useEffect(() => {
    const { maps, map, overlays } = g.current;
    if (!maps || !map) return;
    overlays.forEach((o) => o.setMap(null));
    g.current.overlays = [];
    const add = (o) => g.current.overlays.push(o);
    const bounds = new maps.LatLngBounds();
    (routes || []).forEach((r) => {
      const on = r.id === selected;
      r.path.forEach((p) => bounds.extend(p));
      if (!on) {
        const line = new maps.Polyline({ path: r.path, map, strokeColor: "#7CC4FF", strokeOpacity: 0.75, strokeWeight: 5, zIndex: 1, clickable: true });
        line.addListener("click", () => setSelected(r.id));
        add(line);
        return;
      }
      add(new maps.Polyline({ path: r.path, map, strokeColor: "#0B1C35", strokeOpacity: 0.9, strokeWeight: 11, zIndex: 2 }));
      const pieces = r.intervals.length ? r.intervals : [{ start: 0, end: r.path.length - 1, speed: "NORMAL" }];
      pieces.forEach((iv) => add(new maps.Polyline({
        path: r.path.slice(iv.start, iv.end + 1), map, strokeColor: SPEED_COLOURS[iv.speed] || SPEED_COLOURS.NORMAL,
        strokeOpacity: 1, strokeWeight: 7, zIndex: 3,
      })));
    });
    const ends = [
      ["A", routes?.[0]?.path[0] || endpoint(trip.from, "", pins.from)],
      ["B", routes?.[0]?.path.at(-1) || endpoint(trip.to, "", pins.to)],
    ];
    ends.forEach(([label, p]) => {
      if (!p || typeof p === "string") return;
      bounds.extend(p);
      add(new maps.Marker({ position: p, map, label: { text: label, color: "#fff", fontWeight: "700" }, title: label === "A" ? "Start" : "Destination" }));
    });
    if (!bounds.isEmpty()) map.fitBounds(bounds, 48);
  }, [routes, selected, mapReady, trip.from, trip.to, pins]);

  const best = routes?.[0];
  const sel = routes?.find((r) => r.id === selected);

  if (!key) return <KeySetup onSave={(k) => { saveBrowserKey(k); setKeyInfo(getMapsKey()); }} />;

  return (
    <div className="lt">
      <div className="lt-notice" role="note">
        <span className="lt-live"><span className="lt-dot" /> Live traffic from Google</span>
        <span>
          Road colours on the map and the times below are <b>live traffic</b> (green free, orange slow, red jam), refreshed every 5 minutes.
          They are <b>not crash risk</b>: Yangon has no confirmed crash records in RoadSense yet, so no safety flags are shown here.
        </span>
      </div>

      <Panel title="Trip in the Yangon Region" right={<span className="rp-sub">{keyFrom === "env" ? "Key from .env.local" : <>Key saved in this browser · <button className="lt-link" onClick={() => { saveBrowserKey(""); setKeyInfo(getMapsKey()); }}>remove</button></>}</span>}>
        <div className="lt-form">
          <EndPicker label="From" which="from" trip={trip} setTrip={setTrip} pin={pins.from} pickMode={pickMode} setPickMode={setPickMode} />
          <EndPicker label="To" which="to" trip={trip} setTrip={setTrip} pin={pins.to} pickMode={pickMode} setPickMode={setPickMode} />
          <div className="lt-go">
            <button className="rp-btn" onClick={findRoutes} disabled={status.busy || !mapReady}>
              <Navigation size={14} /> {status.busy ? "Checking traffic…" : routes ? "Update now" : "Find routes"}
            </button>
            <label className="lt-check"><input type="checkbox" checked={traffic} onChange={(e) => setTraffic(e.target.checked)} /> Traffic layer</label>
          </div>
        </div>
        {pickMode && <p className="lt-pick" role="status"><MapPin size={14} /> Click the map to set the {pickMode === "from" ? "start" : "destination"}.</p>}
        {status.err && <p className="lt-err" role="alert"><AlertTriangle size={14} /> {status.err}</p>}
      </Panel>

      {best && (
        <div className="rp-outcome" role="status">
          <Navigation size={16} />
          <span>
            <b>Fastest right now: route {best.id}, {fmtMin(best.traffic_s)}</b>
            {best.delay_s >= 60 ? ` (${fmtMin(best.delay_s)} slower than with no traffic)` : " (traffic is light)"}.
            {" "}{endpointLabel(trip.from, trip.fromText, pins.from)} to {endpointLabel(trip.to, trip.toText, pins.to)}.
            {status.at && <span className="rp-sub"> Updated {yangonClock(status.at)} Yangon time.</span>}
          </span>
        </div>
      )}

      <div className="lt-main">
        <div className="lt-map-wrap">
          {mapsErr ? (
            <div className="lt-map lt-map-msg" role="alert"><AlertTriangle size={18} /> {mapsErr}</div>
          ) : (
            <div className="lt-map" ref={mapEl} aria-label="Google map of the Yangon Region with live traffic" />
          )}
          <div className="lt-legend" aria-label="Traffic colours">
            <span><i style={{ background: SPEED_COLOURS.NORMAL }} /> Free flow</span>
            <span><i style={{ background: SPEED_COLOURS.SLOW }} /> Slow</span>
            <span><i style={{ background: SPEED_COLOURS.TRAFFIC_JAM }} /> Jam</span>
            <span><i style={{ background: "#7CC4FF" }} /> Other routes</span>
          </div>
        </div>

        <div className="lt-side">
          {!routes && <p className="rp-sub">Pick a start and destination, then <b>Find routes</b>. Google compares up to three routes using traffic right now.</p>}
          {routes?.map((r) => (
            <button key={r.id} className="lt-card" data-on={r.id === selected ? "1" : "0"} onClick={() => setSelected(r.id)} aria-pressed={r.id === selected}>
              <span className="lt-card-head">
                <span className="rp-letter">{r.id}</span>
                <b>{r.id === "A" ? "Fastest now" : `+${fmtMin(r.traffic_s - best.traffic_s)} vs A`}</b>
                {r.via && <span className="rp-sub">via {r.via}</span>}
              </span>
              <span className="lt-stats">
                <span><small>In traffic</small>{fmtMin(r.traffic_s)}</span>
                <span><small>No traffic</small>{fmtMin(r.free_s)}</span>
                <span><small>Distance</small>{fmtKm(r.distance_m)}</span>
              </span>
              <span className="lt-bar" aria-label={`${Math.round(r.jamShare * 100)}% jammed, ${Math.round((r.slowShare - r.jamShare) * 100)}% slow`}>
                <i style={{ width: `${(1 - r.slowShare) * 100}%`, background: SPEED_COLOURS.NORMAL }} />
                <i style={{ width: `${(r.slowShare - r.jamShare) * 100}%`, background: SPEED_COLOURS.SLOW }} />
                <i style={{ width: `${r.jamShare * 100}%`, background: SPEED_COLOURS.TRAFFIC_JAM }} />
              </span>
              <span className="rp-sub">{Math.round(r.jamShare * 100)}% jammed · {Math.round((r.slowShare - r.jamShare) * 100)}% slow</span>
            </button>
          ))}
          {sel && <p className="rp-sub">Crash-risk flags: not available for Yangon yet. The fictional demo and the Leeds real sample in <b>Route planner</b> show how they will work once Yangon records are confirmed.</p>}
          {routes && (
            <button className="rp-btn ghost" onClick={findRoutes} disabled={status.busy}><RefreshCw size={14} /> Refresh traffic</button>
          )}
        </div>
      </div>
    </div>
  );
}

function EndPicker({ label, which, trip, setTrip, pin, pickMode, setPickMode }) {
  const kind = trip[which];
  const textKey = `${which}Text`;
  return (
    <div className="lt-end">
      <label>
        <span>{label}</span>
        <select value={kind} onChange={(e) => setTrip((t) => ({ ...t, [which]: e.target.value }))}>
          {YANGON_PLACES.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          <option value="custom">Type an address…</option>
          <option value="pin" disabled={!pin}>{pin ? "Pin on the map" : "Pin on the map (click Pick on map)"}</option>
        </select>
      </label>
      {kind === "custom" && (
        <input className="lt-input" placeholder="e.g. Myaynigone, Sanchaung" value={trip[textKey]} aria-label={`${label} address`}
          onChange={(e) => setTrip((t) => ({ ...t, [textKey]: e.target.value }))} />
      )}
      <button className="lt-link" data-on={pickMode === which ? "1" : "0"} onClick={() => setPickMode(pickMode === which ? null : which)}>
        <MapPin size={12} /> {pickMode === which ? "Cancel" : "Pick on map"}
      </button>
    </div>
  );
}

function KeySetup({ onSave }) {
  const [v, setV] = useState("");
  return (
    <Panel title="Connect Google Maps (one time)">
      <div className="lt-setup">
        <p><KeyRound size={16} /> This view needs your own Google Maps API key. It stays on your computer and is never added to the code or sent to the RoadSense server.</p>
        <ol>
          <li>Open <a href="https://console.cloud.google.com/google/maps-apis/start" target="_blank" rel="noreferrer">Google Cloud console → Google Maps Platform</a> and sign in. Create a project and add a billing account. Google asks for a card, but the steps below keep you inside the free allowance.</li>
          <li>Under <b>APIs &amp; Services → Library</b>, enable <b>Maps JavaScript API</b> and <b>Routes API</b>.</li>
          <li><b>Cap spending so you are never charged:</b> under <b>APIs &amp; Services → Maps JavaScript API → Quotas</b>, set map loads per day to 300; under <b>Routes API → Quotas</b>, set requests per day to 150 (traffic-aware routes have a smaller free allowance). Then under <b>Billing → Budgets &amp; alerts</b>, create a budget of $1 with email alerts. A demo stays well inside Google's free monthly allowance.</li>
          <li>Under <b>Keys &amp; Credentials</b>, create an API key. Restrict it to <b>Websites</b>: add <code>http://localhost:5173/*</code> and <code>http://localhost:8000/*</code>, and limit it to those two APIs.</li>
          <li>Either paste it below (saved only in this browser), or put it in <code>frontend/.env.local</code> as <code>VITE_GOOGLE_MAPS_API_KEY=your-key</code> and restart <code>npm run dev</code>.</li>
        </ol>
        <form className="lt-keyform" onSubmit={(e) => { e.preventDefault(); if (v.trim()) onSave(v); }}>
          <input className="lt-input" type="password" autoComplete="off" placeholder="Paste your Google Maps API key" value={v} onChange={(e) => setV(e.target.value)} aria-label="Google Maps API key" />
          <button className="rp-btn" type="submit" disabled={!v.trim()}>Use this key</button>
        </form>
      </div>
    </Panel>
  );
}
