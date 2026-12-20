import React from "react";
import { fmtTtc } from "../ui.jsx";
import { groupAlerts, LEVEL_WORD } from "../lib/alerts.js";

// Compact list of hazard alerts. Each item accepts:
//   { level, label, object, distance_m, ttc_s, t, video_title?, video? }
// Repeats of the same message on the same clip are merged into one row.
export default function AlertFeed({ alerts = [], empty = "No recent alerts — all clear.", limit = 8 }) {
  const list = groupAlerts(alerts).slice(0, limit);
  return (
    <div className="sw-livealerts">
      {list.length === 0 && <div className="sw-eyebrow" style={{ padding: "6px 0" }}>{empty}</div>}
      {list.map((a, i) => {
        const dist = a.distance_m != null ? ` (${(+a.distance_m).toFixed(1)} m)` : "";
        const clip = String(a.clip || "").split("—")[0].trim();
        return (
          <div className="sw-alertrow" data-lvl={a.level} key={a.key || i}>
            <i className="dot" data-lvl={a.level} aria-hidden="true" />
            <div className="body">
              <div className="t" title={`${a.message}${dist}`}>{a.message}{dist}</div>
              <div className="d">
                <span className="sev" data-lvl={a.level}>{LEVEL_WORD[a.level] || a.level}</span>
                {a.t && <span className="time">{a.t}</span>}
                {clip && <span className="clip" title={clip}>{clip}</span>}
                {a.ttc_s != null && <span className="ttc">TTC {fmtTtc(a.ttc_s)}</span>}
              </div>
            </div>
            {a.count > 1 && <b className="count" title={`${a.count} alerts`}>×{a.count}</b>}
          </div>
        );
      })}
    </div>
  );
}
