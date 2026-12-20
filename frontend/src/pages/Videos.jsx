import React, { useMemo, useState } from "react";
import { Search } from "lucide-react";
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

  return (
    <>
      <h1 className="sw-h1">Videos</h1>
      <p className="sw-sub">
        Every analysed clip ({all.length}), with the detector, lane coverage and tracking it was processed with.
        Open one in Live Detection or Incident Replay.
      </p>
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
