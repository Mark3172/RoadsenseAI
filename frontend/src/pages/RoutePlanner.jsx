import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RotateCcw, Map as MapIcon, List, Route, AlertTriangle, Info } from "lucide-react";
import { Panel } from "../ui.jsx";
import { NETWORK, compareTrip, getLayer } from "../routeplanner/api.js";
import { latestOnly, timeBand } from "../routeplanner/compare.js";
import RouteMap, { Legend } from "../routeplanner/RouteMap.jsx";
import SiteDrawer from "../routeplanner/SiteDrawer.jsx";
import ModelEvidence, { DataSources } from "../routeplanner/ModelEvidence.jsx";
import { BAND_COLOURS, ROUTE_COLOURS, clock, km, listSites, mins, plusMin } from "../routeplanner/format.js";
import "../routeplanner/routeplanner.css";

// Safer Route Planner (RoadSense competition scope, checklist R01-R05, U01-U07).
// Trip endpoints stay in this browser session only (sessionStorage) and are
// never written to exports or logs.
const STORE_KEY = "rs-route-planner-v1";
const TZ = NETWORK.dataset.timezone || "+06:30";
export const FIXED_EXAMPLE = {
  origin: "home", destination: "campus", date: "2026-12-21", time: "07:30", detour: 5,
  scenario: "standard", selected: null, lastChoice: null, site: null, band: null,
  tab: "plan", view: "map", reviewer: false, showAll: false,
};
const loadState = () => {
  try {
    return { ...FIXED_EXAMPLE, ...JSON.parse(sessionStorage.getItem(STORE_KEY) || "{}") };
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

function Outcome({ result, selected }) {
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
            Compared with {cmp.vs} leaving at the same {clock(result.depart)}: {Math.round(cmp.extra_s / 60)} extra minutes,{" "}
            {(cmp.extra_m / 1000).toFixed(1)} extra km, {cmp.avoided.length ? `avoids ${listSites(cmp.avoided)}` : "avoids no flagged site"}
            {cmp.added.length ? `, passes ${listSites(cmp.added)} instead` : ""}.
            {cmp.still.length ? ` ${listSites(cmp.still)} ${cmp.still.length === 1 ? "is" : "are"} still on the route.` : ""}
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

function Timeline({ route, showAll, onShowAll, onOpenSite, openSite }) {
  if (!route) return null;
  const items = route.sites.filter((s) => showAll || s.kind === "junction" || s.flagged || !s.covered);
  return (
    <Panel title={`Route ${route.id} timeline, leaving ${clock(route.depart)}`}
      right={<label className="rp-check small"><input type="checkbox" checked={showAll} onChange={(e) => onShowAll(e.target.checked)} /> All sections</label>}>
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
  const junctions = network.sites.filter((s) => s.kind === "junction");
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
        <caption>Junction hotspot bands</caption>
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

  const depart = `${st.date}T${st.time}:00${TZ}`;
  const autoBand = useMemo(() => {
    const [h, m] = st.time.split(":").map(Number);
    return timeBand(NETWORK.time_bands, h * 60 + m);
  }, [st.time]);
  const band = st.band || autoBand;

  useEffect(() => {
    setError(null);
    latestCompare.current(
      () => compareTrip({ origin: st.origin, destination: st.destination, depart, detour_minutes: st.detour, scenario: st.scenario })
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
  }, [st.origin, st.destination, depart, st.detour, st.scenario, set]);

  useEffect(() => {
    latestLayer.current(() => getLayer(band, st.scenario).catch(() => null), setLayer);
  }, [band, st.scenario]);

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
          <p className="rp-sub">Compare routes before a trip: fewest flagged sites within the extra time you accept. Flags mark places for review, not your personal crash risk.</p>
        </div>
        <span className="rp-demo-badge static">Fictional demo</span>
      </div>

      <div className="sw-seg rp-tabs" role="tablist" aria-label="Route planner sections">
        {[["plan", "Route planner"], ["evidence", "Model evidence"], ["sources", "Data sources"]].map(([id, label]) => (
          <button key={id} role="tab" aria-selected={st.tab === id} data-on={st.tab === id ? "1" : "0"} onClick={() => set({ tab: id })}>{label}</button>
        ))}
      </div>

      {st.tab === "evidence" && <Panel title="Can the model beat a historical ranking?"><ModelEvidence /></Panel>}
      {st.tab === "sources" && <Panel title="Data sources (kept separate)"><DataSources /></Panel>}

      {st.tab === "plan" && (
        <>
          <Panel title="Trip" right={<button className="rp-btn ghost" onClick={reset}><RotateCcw size={14} /> Reset to example</button>}>
            <div className="rp-trip">
              <label>
                <span>From</span>
                <select ref={originRef} value={st.origin} onChange={(e) => set({ origin: e.target.value })}>
                  {NETWORK.places.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              </label>
              <label>
                <span>To</span>
                <select value={st.destination} onChange={(e) => set({ destination: e.target.value })}>
                  {NETWORK.places.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              </label>
              <label>
                <span>Date</span>
                <input type="date" value={st.date} onChange={(e) => e.target.value && set({ date: e.target.value })} />
              </label>
              <label>
                <span>Leave at (Yangon time)</span>
                <input type="time" value={st.time} onChange={(e) => e.target.value && set({ time: e.target.value })} />
              </label>
              <label>
                <span>Demo scenario</span>
                <select value={st.scenario} onChange={(e) => set({ scenario: e.target.value })}>
                  {Object.entries(NETWORK.scenarios).map(([id, s]) => <option key={id} value={id}>{s.label}</option>)}
                </select>
              </label>
              <DetourControl value={st.detour} onChange={(detour) => set({ detour })} />
            </div>
            <p className="rp-note">
              Offline demo: only the fictional Home to Campus trip is supported. Your trip stays in this browser tab and is never exported.
              {result?.weekend && " Weekend trip: the demo forecasts are the same for every day."}
              {result?.source === "offline" && " Computed offline (API not running)."}
            </p>
          </Panel>

          {error && <div className="rp-outcome" data-kind="none"><AlertTriangle size={16} /><div><b>Could not compare routes.</b> {error}</div></div>}
          <Outcome result={result} selected={st.selected} />
          {result?.status === "none" && (
            <button className="rp-btn" onClick={() => originRef.current?.focus()}>Edit trip</button>
          )}

          {result?.routes?.length > 0 && (
            <div className="rp-main">
              <Panel
                title="Map"
                right={
                  <div className="sw-seg" role="group" aria-label="Map or text list">
                    <button data-on={st.view === "map" ? "1" : "0"} aria-pressed={st.view === "map"} onClick={() => set({ view: "map" })}><MapIcon size={13} /> Map</button>
                    <button data-on={st.view === "list" ? "1" : "0"} aria-pressed={st.view === "list"} onClick={() => set({ view: "list" })}><List size={13} /> Text list</button>
                  </div>
                }
              >
                {st.view === "map" ? (
                  <RouteMap network={NETWORK} layer={layer} result={result} selected={st.selected}
                    onSelectRoute={(id) => set({ selected: id })} onOpenSite={openSite} openSite={st.site} />
                ) : (
                  <TextList result={result} layer={layer} network={NETWORK} />
                )}
                <Legend band={band} bands={NETWORK.time_bands} onBand={(b) => set({ band: b === autoBand ? null : b })} />
              </Panel>

              <div className="rp-side">
                <RouteCards result={result} selected={st.selected} onSelect={(id) => set({ selected: id })} onOpenSite={openSite} />
                {result.shared_sites?.filter((s) => s.flagged_on.length).map((s) => (
                  <button key={s.id} className="rp-shared" onClick={() => openSite(s.id)}>
                    <span className="rp-letter z">{s.id}</span>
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
            <Timeline route={selectedRoute} showAll={st.showAll} onShowAll={(showAll) => set({ showAll })} onOpenSite={openSite} openSite={st.site} />
          )}

          {st.site && (
            <SiteDrawer
              key={st.site}
              siteId={st.site}
              network={NETWORK}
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
