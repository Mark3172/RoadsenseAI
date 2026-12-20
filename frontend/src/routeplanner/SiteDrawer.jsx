import React, { useEffect, useRef, useState } from "react";
import { X, Download, Printer, ShieldCheck } from "lucide-react";
import { getSite, saveReview, listReviews } from "./api.js";
import { ACTIONS, latestOnly } from "./compare.js";
import { buildSummaryHtml, downloadSummary } from "./exportSummary.js";
import { BAND_COLOURS, listSites } from "./format.js";

const FILTER_LABELS = {
  time_band: "Time of day",
  day_type: "Day",
  severity: "Severity",
  vehicle: "Vehicle",
  weather: "Weather",
};

// Junction evidence card (U05), history drawer (U03) and reviewer decision (U06).
// Shows aggregates only: no trip endpoints, no individual crash records.
export default function SiteDrawer({ siteId, network, scenario, shared, routeIds = [], defaultFilters, reviewer, onReviewer, onClose }) {
  const [filters, setFilters] = useState(defaultFilters);
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState(null);
  const [reviews, setReviews] = useState([]);
  const [action, setAction] = useState("investigate");
  const [reason, setReason] = useState("");
  const [saveMsg, setSaveMsg] = useState(null);
  const heading = useRef(null);
  const latest = useRef(latestOnly());
  const bands = network.time_bands;

  useEffect(() => {
    // Return focus to whatever opened the drawer when it closes (keyboard users).
    const opener = document.activeElement;
    return () => opener?.focus?.();
  }, []);

  useEffect(() => {
    setFilters(defaultFilters);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteId]);

  const loadedId = summary?.site?.id;
  useEffect(() => {
    if (loadedId) heading.current?.focus();
  }, [loadedId]);

  useEffect(() => {
    setError(null);
    latest.current(
      () => getSite(siteId, filters, scenario, network).catch((e) => ({ error: e.message })),
      (s) => (s.error ? setError(s.error) : setSummary(s)),
    );
  }, [siteId, filters, scenario, network]);

  useEffect(() => {
    if (!reviewer) return;
    listReviews(siteId, network.dataset.id).then(setReviews).catch(() => setReviews([]));
  }, [siteId, reviewer]);

  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (error) {
    return (
      <aside className="rp-drawer" aria-label="Site evidence">
        <header><h2 tabIndex={-1} ref={heading}>Site lookup failed</h2><button className="rp-icon" onClick={onClose} aria-label="Close"><X size={16} /></button></header>
        <p className="rp-warn">{error}</p>
      </aside>
    );
  }
  if (!summary) return <aside className="rp-drawer" aria-busy="true"><p className="rp-sub">Loading evidence…</p></aside>;

  const { site, history, forecast, dataset } = summary;
  const sh = shared?.find((s) => s.id === siteId);
  const nowBand = forecast.bands.find((b) => b.time_band === (filters.time_band || defaultFilters.time_band)) || forecast.bands[0];
  const bandLabel = (id) => bands.find((b) => b.id === id)?.label || id;
  const routesShownText = sh ? `${sh.label}` : null;
  const lastReview = reviews[reviews.length - 1];
  const sevTotal = history.total;

  const save = async () => {
    setSaveMsg(null);
    try {
      const row = await saveReview({ siteId, action, reason, datasetId: network.dataset.id });
      setReviews((r) => [...r, row]);
      setReason("");
      setSaveMsg(row.source === "offline" ? "Saved on this computer (server offline)." : "Saved.");
    } catch (e) {
      setSaveMsg(e.message);
    }
  };
  const exportArgs = { summary, routesShown: routesShownText, review: lastReview };
  const printSummary = () => {
    const w = window.open("", "_blank");
    if (!w) return downloadSummary(exportArgs);
    w.document.write(buildSummaryHtml(exportArgs));
    w.document.close();
    w.focus();
    w.print();
  };

  return (
    <aside className="rp-drawer" aria-label={`${site.name} evidence`}>
      <header>
        <div className="rp-site-badge" style={{ background: BAND_COLOURS[nowBand.band] }}>{site.kind === "junction" ? site.id : "§"}</div>
        <div className="rp-grow">
          <h2 tabIndex={-1} ref={heading}>{site.name}</h2>
          <div className="rp-sub">
            {sh ? `Shared by ${listSites(routeIds)}` : site.kind === "junction" ? "Junction" : "Road section"}
            {dataset.kind === "fictional" ? <span className="rp-demo-inline">Fictional review card</span> : <span className="rp-demo-inline real">Real STATS19 records</span>}
          </div>
        </div>
        <button className="rp-btn ghost" onClick={onClose}>Back to map</button>
      </header>

      <div className="rp-kpis">
        <div><b>{sh ? `${sh.routes_shown} of ${sh.of}` : "–"}</b><span>{sh ? "Routes shown" : "Not on every route"}</span></div>
        <div><b>{sevTotal === null ? "<" + history.min_group_size : sevTotal}</b><span>Prior reports (filtered)</span></div>
        <div><b>{nowBand.band === "unknown" ? "Unknown" : nowBand.label}</b><span>Model rank band, {bandLabel(nowBand.time_band).toLowerCase()}</span></div>
      </div>
      {sh && <p className="rp-note">"{sh.label}" counts only the alternatives on screen. Other legal routes may avoid this site.</p>}

      <section className="rp-sec-block">
        <h3>Evidence</h3>
        <dl className="rp-dl">
          <dt>Record window</dt>
          <dd>{history.period?.start} to {history.period?.end}{filters.day_type ? `, ${filters.day_type}s` : ""}{filters.time_band ? `, ${bandLabel(filters.time_band).toLowerCase()}` : ""}</dd>
          <dt>Observed history</dt>
          <dd>
            {Object.entries(history.by_severity).filter(([, n]) => n !== 0).map(([k, n]) => `${n === null ? "a few" : n} ${k} injury`).join(", ") || "No reports"}
            {" "}crashes
          </dd>
          <dt>Missing evidence</dt>
          <dd>{site.traffic_volume_note || `Traffic volume ${site.traffic_volume}`}{!site.covered && ". No reporting coverage for this site."}</dd>
          <dt>Source</dt>
          <dd>{history.source} · {dataset.licence}</dd>
        </dl>
      </section>

      <section className="rp-sec-block">
        <h3>History filters</h3>
        <div className="rp-filters">
          {Object.keys(FILTER_LABELS).map((k) => {
            const opts = history.filters_available[k] || [];
            const disabled = history.filters_disabled.includes(k);
            return (
              <label key={k}>
                <span>{FILTER_LABELS[k]}{disabled && " (not recorded)"}</span>
                <select
                  value={disabled ? "all" : filters[k] || "all"}
                  disabled={disabled}
                  onChange={(e) => setFilters((f) => ({ ...f, [k]: e.target.value === "all" ? undefined : e.target.value }))}
                >
                  <option value="all">All</option>
                  {opts.map((o) => <option key={o} value={o}>{k === "time_band" ? bandLabel(o) : o}</option>)}
                </select>
              </label>
            );
          })}
        </div>
        <div className="rp-hist">
          {Object.entries(history.by_severity).map(([k, n]) => (
            <div key={k} className="row"><span>{k}</span><i style={{ width: `${Math.min(100, (n || 0) * 14)}%` }} /><b>{n === null ? "suppressed" : n}</b></div>
          ))}
        </div>
        <p className="rp-note">{history.note} Forecasts are listed separately below and are not changed by these filters.</p>
      </section>

      <section className="rp-sec-block">
        <h3>Model forecast <span className="rp-sub">(separate from history)</span></h3>
        <table className="rp-table">
          <thead><tr><th>Time band</th><th>Band</th><th>Rank</th><th>Expected / quarter</th></tr></thead>
          <tbody>
            {forecast.bands.map((b) => (
              <tr key={b.time_band}>
                <td>{b.time_band_label}</td>
                <td><i className="rp-dot" style={{ background: BAND_COLOURS[b.band] }} />{b.label}</td>
                <td>{b.rank ? `${b.rank} of ${b.of}` : "–"}</td>
                <td>{b.expected ?? "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="rp-note">{forecast.model_version}, period {forecast.period}. {forecast.note}</p>
      </section>

      <section className="rp-sec-block">
        <h3><ShieldCheck size={14} /> Reviewer decision</h3>
        <label className="rp-check">
          <input type="checkbox" checked={reviewer} onChange={(e) => onReviewer(e.target.checked)} /> I am a township reviewer (demo role)
        </label>
        {reviewer ? (
          <>
            <div className="rp-actions" role="radiogroup" aria-label="Decision">
              {Object.entries(ACTIONS).map(([k, label]) => (
                <label key={k} data-on={action === k ? "1" : "0"}>
                  <input type="radio" name="rp-action" value={k} checked={action === k} onChange={() => setAction(k)} /> {label}
                </label>
              ))}
            </div>
            <textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason, e.g. request traffic counts before comparing with a quieter junction" aria-label="Reason" />
            <div className="rp-row">
              <button className="rp-btn" onClick={save} disabled={!reason.trim()}>Save decision</button>
              {saveMsg && <span className="rp-sub" role="status">{saveMsg}</span>}
            </div>
            {reviews.length > 0 && (
              <ul className="rp-reviews">
                {reviews.slice(-4).reverse().map((r) => <li key={r.id}><b>{ACTIONS[r.action]}</b> {r.reason} <span className="rp-sub">{r.created.slice(0, 16).replace("T", " ")}</span></li>)}
              </ul>
            )}
          </>
        ) : (
          <p className="rp-note">Only reviewers can record a decision.</p>
        )}
        <div className="rp-row">
          <button className="rp-btn ghost" onClick={() => downloadSummary(exportArgs)}><Download size={14} /> Export one-page summary</button>
          <button className="rp-btn ghost" onClick={printSummary}><Printer size={14} /> Print</button>
        </div>
        <p className="rp-note">The summary holds aggregates, source, period and demo status only. Trip endpoints and individual records are never included.</p>
      </section>
    </aside>
  );
}
