import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RotateCcw, Map as MapIcon, List, Route, AlertTriangle, Info } from "lucide-react";
import { Panel } from "../ui.jsx";
import { NETWORK, ROUTABLE, compareTrip, getLayer, loadNetwork } from "../routeplanner/api.js";
import { latestOnly, timeBand } from "../routeplanner/compare.js";
import RouteMap, { Legend } from "../routeplanner/RouteMap.jsx";
import SiteDrawer from "../routeplanner/SiteDrawer.jsx";
import ModelEvidence, { DataSources } from "../routeplanner/ModelEvidence.jsx";
const YangonTraffic = React.lazy(() => import("../routeplanner/YangonTraffic.jsx"));
import { BAND_COLOURS, ROUTE_COLOURS, clock, km, listSites, mins, plusMin } from "../routeplanner/format.js";
import "../routeplanner/routeplanner.css";

// Safer Route Planner (RoadSense competition scope, checklist R01-R05, U01-U07).
// Trip endpoints stay in this browser session only (sessionStorage) and are
// never written to exports or logs.
const STORE_KEY = "rs-route-planner-v1";
export const FIXED_EXAMPLE = {
  dataset: NETWORK.dataset.id, origin: "home", destination: "campus", date: "2026-12-21", time: "07:30", detour: 5,
  scenario: "standard", selected: null, lastChoice: null, site: null, band: null,
  tab: "live", view: "map", reviewer: false, showAll: false,
};
const loadState = () => {
  try {
    const saved = { ...FIXED_EXAMPLE, ...JSON.parse(sessionStorage.getItem(STORE_KEY) || "{}") };
    // the crash-risk planner tab was removed from the page; send old sessions to the Yangon map
    return saved.tab === "plan" ? { ...saved, tab: "live", site: null } : saved;
  } catch {
    return FIXED_EXAMPLE;
  }
};

function DetourControl({ value, onChange }) {
  return (
    <div className="rp-detour">
      <label htmlFor="rp-detour">Maximum extra time</label>
      <div className="rp-row">
        <input id="rp-detour" type="range" min="0" max="10" step="1" value={value}
          onChange={(e) => onChange(Number(e.target.value))} aria-valuetext={`plus ${value} minutes`} />
        <output htmlFor="rp-detour" className="rp-detour-val">+{value} min</output>
      </div>
      <div className="sw-seg" role="group" aria-label="Quick detour budgets">
        {[0, 2, 4, 5].map((m) => (
          <button key={m} data-on={value === m ? "1" : "0"} aria-pressed={value === m} onClick={() => onChange(m)}>+{m} min</button>
        ))}
      </div>
    </div>
  );
}

function Outcome({ result, selected, nameOf = (id) => id }) {
  if (!result) return null;
  const c = result.choice;
  if (result.status === "none") {
    return <div className="rp-outcome" data-kind="none"><AlertTriangle size={16} /> <div><b>{result.message}</b></div></div>;
  }
  if (result.status === "withheld") {
    return (
      <div className="rp-outcome" data-kind="withheld">
        <AlertTriangle size={16} />
        <div><b>No recommendation.</b> {c.reason} Grey dashes on the map show the unscored road.</div>
      </div>
    );
  }
  if (result.status === "single") {
    return <div className="rp-outcome" data-kind="single"><Info size={16} /><div><b>{result.message}</b> {c.reason}</div></div>;
  }
  const best = result.routes.find((r) => r.id === c.route_id);
  const cmp = c.comparison;
  const fastest = result.routes.find((r) => r.id === result.fastest_route);
  return (
    <div className="rp-outcome" data-kind="ok">
      <Route size={16} />
      <div>
        <b>At +{result.detour_minutes} min, take route {best.id} ({best.label.toLowerCase()}): {best.flag_count} flagged {best.flag_count === 1 ? "site" : "sites"}.</b>{" "}
        {cmp ? (
          <>
            Compared with {cmp.vs} leaving at the same {clock(result.depart)}:{" "}
            {cmp.extra_s < 90 ? `${cmp.extra_s} extra seconds` : `${Math.round(cmp.extra_s / 60)} extra minutes`},{" "}
            {(cmp.extra_m / 1000).toFixed(1)} extra km, {cmp.avoided.length ? `avoids ${listSites(cmp.avoided.map(nameOf))}` : "avoids no flagged site"}
            {cmp.added.length ? `, passes ${listSites(cmp.added.map(nameOf))} instead` : ""}.
            {cmp.still.length ? ` ${listSites(cmp.still.map(nameOf))} ${cmp.still.length === 1 ? "is" : "are"} still on the route.` : ""}
          </>
        ) : (
          <>Route {fastest.id} is already the fastest. {c.reason}</>
        )}
        {selected && selected !== best.id && <span className="rp-sub"> You are viewing route {selected}.</span>}
      </div>
    </div>
  );
}

function RouteCards({ result, selected, onSelect, onOpenSite }) {
  if (!result?.routes?.length) return null;
  return (
    <div className="rp-cards" role="list">
      {result.routes.map((r) => {
        const rec = result.choice?.route_id === r.id;
        return (
          <article
            key={r.id} role="listitem" className="rp-card" data-on={selected === r.id ? "1" : "0"}
            data-eligible={r.eligible ? "1" : "0"} style={{ "--route": ROUTE_COLOURS[r.id] }}
          >
            <button className="rp-card-select" onClick={() => onSelect(r.id)} aria-pressed={selected === r.id}
              aria-label={`Show route ${r.id} on the map`}>
              <span className="rp-letter">{r.id}</span>
              <span className="rp-grow">
                <b>{r.label}</b>
                <span className="rp-sub">
                  {rec ? "Recommended" : r.eligible ? "Within budget" : `Over budget (${plusMin(r.extra_s)})`}
                </span>
              </span>
              {rec && <span className="rp-pill gold">Best within limit</span>}
            </button>
            <dl className="rp-card-facts">
              <div><dt>Time</dt><dd>{mins(r.duration_s)}</dd></div>
              <div><dt>Distance</dt><dd>{km(r.distance_m)}</dd></div>
              <div><dt>Arrive</dt><dd>{clock(r.arrive)}</dd></div>
              <div><dt>Extra</dt><dd>{plusMin(r.extra_s)}</dd></div>
            </dl>
            <div className="rp-flags">
              <span className="rp-sub">{r.flag_count} flagged:</span>
              {r.flags.length ? r.flags.map((f) => (
                <button key={f} className="rp-chip" onClick={() => onOpenSite(f)} aria-label={`Open flagged site ${f}`}>{f}</button>
              )) : <span className="rp-sub">none</span>}
            </div>
            <div className="rp-coverage" data-ok={r.coverage_ok ? "1" : "0"}>
              {r.coverage_ok ? "All road on this route has crash data" : `${km(r.unknown_m)} without crash data (grey)`}
            </div>
          </article>
        );
      })}
    </div>
  );
}

function Timeline({ route, real, showAll, onShowAll, onOpenSite, openSite }) {
  if (!route) return null;
  // Real roads have dozens of minor junctions: by default list only sites with a ranking above the lowest band.
  const items = route.sites.filter((s) => showAll || s.flagged || !s.covered || (real ? s.band !== "green" : s.kind === "junction"));
  return (
    <Panel title={`Route ${route.id} timeline, leaving ${clock(route.depart)}`}
      right={<label className="rp-check small"><input type="checkbox" checked={showAll} onChange={(e) => onShowAll(e.target.checked)} /> {real ? "All junctions and sections" : "All sections"}</label>}>
      <ol className="rp-timeline">
        {items.map((s, i) => (
          <li key={`${s.id}-${i}`} data-flag={s.flagged ? "1" : "0"} data-open={openSite === s.id ? "1" : "0"}>
            <button onClick={() => onOpenSite(s.id)}>
              <time>{clock(s.arrive)}</time>
              <i className="rp-dot" style={{ background: BAND_COLOURS[s.band] }} />
              <span className="rp-grow">{s.name}{s.repeat ? " (again)" : ""}</span>
              <span className="rp-band-txt">{s.band_label}</span>
            </button>
          </li>
        ))}
        <li className="end"><span><time>{clock(route.arrive)}</time> Arrive at destination</span></li>
      </ol>
    </Panel>
  );
}

function TextList({ result, layer, network }) {
  const onRoutes = new Set((result?.routes || []).flatMap((r) => r.path));
  const junctions = network.sites.filter((s) => s.kind === "junction" && (network.dataset.kind === "fictional" || onRoutes.has(s.id)));
  return (
    <div className="rp-textlist rp-scroll">
      <table className="rp-table">
        <caption>Routes (text equivalent of the map)</caption>
        <thead><tr><th>Route</th><th>Time</th><th>Distance</th><th>Arrive</th><th>Flagged sites</th><th>Without data</th><th>Status</th></tr></thead>
        <tbody>
          {(result?.routes || []).map((r) => (
            <tr key={r.id}>
              <td>{r.id} {r.label}</td><td>{mins(r.duration_s)}</td><td>{km(r.distance_m)}</td><td>{clock(r.arrive)}</td>
              <td>{r.flags.join(", ") || "none"}</td><td>{r.unknown_m ? km(r.unknown_m) : "0"}</td>
              <td>{result.choice?.route_id === r.id ? "Recommended" : r.eligible ? "Within budget" : "Over budget"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <table className="rp-table">
        <caption>Junction hotspot bands{network.dataset.kind !== "fictional" ? " (junctions on the routes shown)" : ""}</caption>
        <thead><tr><th>Junction</th><th>Band</th><th>On routes</th></tr></thead>
        <tbody>
          {junctions.map((j) => (
            <tr key={j.id}>
              <td>{j.name}</td><td>{layer?.sites?.[j.id]?.label || "–"}</td>
              <td>{(result?.routes || []).filter((r) => r.path.includes(j.id)).map((r) => r.id).join(", ") || "none"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function RoutePlanner() {
  const [st, setSt] = useState(loadState);
  const [network, setNetwork] = useState(NETWORK);
  const [result, setResult] = useState(null);
  const [layer, setLayer] = useState(null);
  const [error, setError] = useState(null);
  const latestCompare = useRef(latestOnly());
  const latestLayer = useRef(latestOnly());
  const originRef = useRef(null);
  const set = useCallback((patch) => setSt((s) => ({ ...s, ...(typeof patch === "function" ? patch(s) : patch) })), []);

  useEffect(() => {
    sessionStorage.setItem(STORE_KEY, JSON.stringify(st));
  }, [st]);

  useEffect(() => {
    if (network.dataset.id === st.dataset) return;
    let live = true;
    loadNetwork(st.dataset)
      .then((n) => live && setNetwork(n))
      .catch((e) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [st.dataset, network.dataset.id]);

  const ready = network.dataset.id === st.dataset;
  const real = network.dataset.kind !== "fictional";
  const TZ = network.dataset.timezone || "+06:30";
  const depart = `${st.date}T${st.time}:00${TZ}`;
  const autoBand = useMemo(() => {
    const [h, m] = st.time.split(":").map(Number);
    return timeBand(network.time_bands, h * 60 + m);
  }, [st.time, network]);
  const trips = useMemo(() => {
    const seen = new Map();
    for (const r of network.routes) if (r.origin && !seen.has(`${r.origin}>${r.destination}`)) seen.set(`${r.origin}>${r.destination}`, r);
    const label = (id) => network.places.find((p) => p.id === id)?.label || id;
    return [...seen.values()].map((r) => ({ key: `${r.origin}>${r.destination}`, origin: r.origin, destination: r.destination, label: `${label(r.origin)} to ${label(r.destination)}` }));
  }, [network]);

  const switchDataset = async (id) => {
    setResult(null);
    setLayer(null);
    const n = await loadNetwork(id);
    const t = n.dataset.default_trip;
    set({
      dataset: id, selected: null, lastChoice: null, site: null, band: null, scenario: "standard",
      ...(t ? { origin: t.origin, destination: t.destination, date: t.date, time: t.time, detour: t.detour }
        : { origin: FIXED_EXAMPLE.origin, destination: FIXED_EXAMPLE.destination, date: FIXED_EXAMPLE.date, time: FIXED_EXAMPLE.time, detour: FIXED_EXAMPLE.detour }),
    });
  };
  const band = st.band || autoBand;

  useEffect(() => {
    if (!ready) return;
    setError(null);
    latestCompare.current(
      () => compareTrip({ origin: st.origin, destination: st.destination, depart, detour_minutes: st.detour, scenario: st.scenario }, network)
        .catch((e) => ({ error: e.message })),
      (res) => {
        if (res.error) {
          setError(res.error);
          setResult(null);
          return;
        }
        setResult(res);
        set((s) => {
          const ids = res.routes.map((r) => r.id);
          const choice = res.choice?.route_id ?? null;
          let selected = s.selected;
          if (choice && choice !== s.lastChoice) selected = choice; // follow a new recommendation
          if (!ids.includes(selected)) selected = choice || ids[0] || null;
          return { selected, lastChoice: choice };
        });
      },
    );
  }, [st.origin, st.destination, depart, st.detour, st.scenario, set, ready, network]);

  useEffect(() => {
    if (!ready) return;
    latestLayer.current(() => getLayer(band, st.scenario, network).catch(() => null), setLayer);
  }, [band, st.scenario, ready, network]);

  const selectedRoute = result?.routes?.find((r) => r.id === st.selected) || null;
  const openSite = (id) => set({ site: id });
  const siteArrival = selectedRoute?.sites.find((s) => s.id === st.site);
  const weekday = !result?.weekend;
  const reset = () => {
    sessionStorage.removeItem(STORE_KEY);
    setSt({ ...FIXED_EXAMPLE, reviewer: st.reviewer });
  };

  return (
    <div className="rp" data-drawer={st.site ? "1" : "0"}>
      <div className="rp-head">
        <div>
          <h1 className="sw-h1">Safer Route Planner</h1>
          <p className="rp-sub">{st.tab === "live"
            ? "Where Yangon roads are usually busy or free at the hour you pick, and the quickest route. Free map, estimated traffic (not live)."
            : "Compare routes before a trip: fewest flagged sites within the extra time you accept. Flags mark places for review, not your personal crash risk."}</p>
        </div>
        {st.tab === "live"
          ? <span className="rp-demo-badge static" data-real="1">Estimated · free map</span>
          : <span className="rp-demo-badge static" data-real={real ? "1" : "0"}>{real ? "Real public data" : "Fictional demo"}</span>}
      </div>

      <div className="sw-seg rp-tabs" role="tablist" aria-label="Route planner sections">
        {[["live", "Yangon traffic (estimated)"], ["evidence", "Model evidence"], ["sources", "Data sources"]].map(([id, label]) => (
          <button key={id} role="tab" aria-selected={st.tab === id} data-on={st.tab === id ? "1" : "0"} onClick={() => set({ tab: id })}>{label}</button>
        ))}
      </div>

      {st.tab === "live" && (
        <React.Suspense fallback={<p className="rp-sub" role="status">Loading the Yangon map…</p>}><YangonTraffic /></React.Suspense>
      )}
      {st.tab === "evidence" && <Panel title="Can the model beat a historical ranking?"><ModelEvidence /></Panel>}
      {st.tab === "sources" && <Panel title="Data sources (kept separate)"><DataSources /></Panel>}

      {st.tab === "plan" && (
        <>
          <Panel title="Trip" right={<button className="rp-btn ghost" onClick={reset}><RotateCcw size={14} /> Reset to example</button>}>
            <div className="rp-dataset">
              <label>
                <span>Data</span>
                <select value={st.dataset} onChange={(e) => switchDataset(e.target.value)}>
                  {ROUTABLE.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
                </select>
              </label>
              {real && trips.length > 0 && (
                <label>
                  <span>Sample trip</span>
                  <select
                    value={`${st.origin}>${st.destination}`}
                    onChange={(e) => {
                      const t = trips.find((x) => x.key === e.target.value);
                      if (t) set({ origin: t.origin, destination: t.destination });
                    }}
                  >
                    {!trips.some((t) => t.key === `${st.origin}>${st.destination}`) && <option value="">Choose a trip</option>}
                    {trips.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
                  </select>
                </label>
              )}
            </div>
            {!ready && <p className="rp-sub" role="status">Loading {ROUTABLE.find((d) => d.id === st.dataset)?.label}…</p>}
            <div className="rp-trip">
              <label>
                <span>From</span>
                <select ref={originRef} value={st.origin} onChange={(e) => set({ origin: e.target.value })}>
                  {network.places.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              </label>
              <label>
                <span>To</span>
                <select value={st.destination} onChange={(e) => set({ destination: e.target.value })}>
                  {network.places.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              </label>
              <label>
                <span>Date</span>
                <input type="date" value={st.date} onChange={(e) => e.target.value && set({ date: e.target.value })} />
              </label>
              <label>
                <span>Leave at ({real ? "UK time" : "Yangon time"})</span>
                <input type="time" value={st.time} onChange={(e) => e.target.value && set({ time: e.target.value })} />
              </label>
              {Object.keys(network.scenarios).length > 1 && (
                <label>
                  <span>Demo scenario</span>
                  <select value={st.scenario} onChange={(e) => set({ scenario: e.target.value })}>
                    {Object.entries(network.scenarios).map(([id, s]) => <option key={id} value={id}>{s.label}</option>)}
                  </select>
                </label>
              )}
              <DetourControl value={st.detour} onChange={(detour) => set({ detour })} />
            </div>
            <p className="rp-note">
              {real
                ? `${network.dataset.crashes_in_window} reported injury collisions (STATS19, ${network.dataset.history_period.start.slice(0, 4)}-${network.dataset.history_period.end.slice(0, 4)}) matched to ${network.sites.length.toLocaleString()} road sections and junctions. ${network.dataset.drive_times} Flags are the top tenth by past reported crashes in the same time band (historical baseline), not a personal risk. `
                : "Offline demo: only the fictional Home to Campus trip is supported. "}
              Your trip stays in this browser tab and is never exported.
              {result?.weekend && " Weekend trip: the demo forecasts are the same for every day."}
              {result?.source === "offline" && " Computed offline (API not running)."}
              {result?.source === "offline-old-api" && " Computed offline: the running API is an older version. Restart it to use the server."}
            </p>
          </Panel>

          {error && <div className="rp-outcome" data-kind="none"><AlertTriangle size={16} /><div><b>Could not compare routes.</b> {error}</div></div>}
          <Outcome result={result} selected={st.selected}
            nameOf={real ? (id) => network.sites.find((x) => x.id === id)?.name || id : undefined} />
          {result?.status === "none" && (
            <button className="rp-btn" onClick={() => originRef.current?.focus()}>Edit trip</button>
          )}

          {ready && result?.routes?.length > 0 && (
            <div className="rp-main">
              <Panel
                title="Map"
                right={
                  <div className="sw-seg" role="group" aria-label="Map or text list">
                    <button data-on={st.view !== "list" ? "1" : "0"} aria-pressed={st.view !== "list"} onClick={() => set({ view: "map" })}><MapIcon size={13} /> Map</button>
                    <button data-on={st.view === "list" ? "1" : "0"} aria-pressed={st.view === "list"} onClick={() => set({ view: "list" })}><List size={13} /> Text list</button>
                  </div>
                }
              >
                {st.view !== "list" ? (
                  <RouteMap network={network} layer={layer} result={result} selected={st.selected}
                    onSelectRoute={(id) => set({ selected: id })} onOpenSite={openSite} openSite={st.site} />
                ) : (
                  <TextList result={result} layer={layer} network={network} />
                )}
                <Legend band={band} bands={network.time_bands} onBand={(b) => set({ band: b === autoBand ? null : b })} />
              </Panel>

              <div className="rp-side">
                <RouteCards result={result} selected={st.selected} onSelect={(id) => set({ selected: id })} onOpenSite={openSite} />
                {result.shared_sites?.filter((s) => s.flagged_on.length).map((s) => (
                  <button key={s.id} className="rp-shared" onClick={() => openSite(s.id)}>
                    <span className="rp-letter z">{real ? "4" : s.id}</span>
                    <span className="rp-grow">
                      <b>{s.name}: {s.label}</b>
                      <span className="rp-sub">Every option on screen passes here. Other legal routes may not. Open evidence</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {result?.routes?.length > 0 && (
            <Timeline route={selectedRoute} real={real} showAll={st.showAll} onShowAll={(showAll) => set({ showAll })} onOpenSite={openSite} openSite={st.site} />
          )}

          {st.site && (
            <SiteDrawer
              key={st.site}
              siteId={st.site}
              network={network}
              scenario={st.scenario}
              shared={result?.shared_sites}
              routeIds={(result?.routes || []).map((r) => r.id)}
              defaultFilters={{ time_band: siteArrival?.time_band || autoBand, day_type: weekday ? "weekday" : "weekend" }}
              reviewer={st.reviewer}
              onReviewer={(reviewer) => set({ reviewer })}
              onClose={() => set({ site: null })}
            />
          )}
        </>
      )}
    </div>
  );
}
