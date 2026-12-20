import React, { useMemo, useState } from "react";
import { Search, Clapperboard, Timer, ScanSearch, Siren } from "lucide-react";
import MetricCard from "../components/MetricCard.jsx";
import { VIDEOS } from "../data.js";
import VideoPanel from "../components/VideoPanel.jsx";

const LEVELS = ["ALL", "CRITICAL", "WARNING", "CAUTION", "SAFE"];

export default function Videos({ videos, onOpen }) {
  const all = Array.isArray(videos) && videos.length ? videos : VIDEOS;
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState("ALL");
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter((v) =>
      (level === "ALL" || String(v.overall_risk).toUpperCase() === level) &&
      (!q || `${v.title} ${v.location} ${v.weather}`.toLowerCase().includes(q)));
  }, [all, query, level]);

  const totals = useMemo(() => {
    const secs = all.reduce((s, v) => s + (Number(v.duration_s) || 0), 0);
    return {
      footage: secs >= 60 ? `${Math.floor(secs / 60)}m ${Math.round(secs % 60)}s` : `${Math.round(secs)}s`,
      detections: all.reduce((s, v) => s + (Number(v.total_detections) || 0), 0),
      critical: all.filter((v) => String(v.overall_risk).toUpperCase() === "CRITICAL").length,
    };
  }, [all]);

  return (
    <>
      <h1 className="sw-h1">Videos</h1>
      <p className="sw-sub">
        Every analysed clip ({all.length}), with the detector, lane coverage and tracking it was processed with.
        Open one in Live Detection or Incident Replay.
      </p>
      <div className="sw-kpis">
        <MetricCard label="Clips" value={all.length} Icon={Clapperboard} />
        <MetricCard label="Footage" value={totals.footage} Icon={Timer} accent="var(--violet)" />
        <MetricCard label="Detections" value={totals.detections.toLocaleString()} Icon={ScanSearch} accent="var(--safe)" />
        <MetricCard label="Critical clips" value={totals.critical} Icon={Siren} accent="var(--critical)" />
      </div>
      <div className="sw-libbar">
        <label className="sw-search">
          <Search size={14} aria-hidden="true" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search clips" aria-label="Search clips" />
        </label>
        <div className="sw-seg" role="group" aria-label="Filter by risk">
          {LEVELS.map((l) => (
            <button key={l} data-on={level === l ? "1" : "0"} onClick={() => setLevel(l)}>
              {l === "ALL" ? "All" : l.charAt(0) + l.slice(1).toLowerCase()}
            </button>
          ))}
        </div>
      </div>
      {shown.length === 0 && <div className="sw-empty--panel">No clips match this filter.</div>}
      <div className="sw-grid">
        {shown.map((video) => <VideoPanel key={video.id} video={video} onOpen={onOpen} />)}
      </div>
    </>
  );
}
