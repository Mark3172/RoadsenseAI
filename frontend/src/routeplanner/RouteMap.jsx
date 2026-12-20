import React from "react";
import { BAND_COLOURS, BAND_SHORT, ROUTE_COLOURS, mins } from "./format.js";

// Schematic SVG map of the fictional network. Offline by design: no tiles.
// Colour is always paired with text (band numbers, route letters, legend).
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const LABEL_AT = { A: ["X", "Y", 0.5, -4.5], B: ["W", "B2", 0.55, -5], C: ["C2", "C3", 0.5, 5.5] };

export default function RouteMap({ network, layer, result, selected, onSelectRoute, onOpenSite, openSite }) {
  const { nodes, edges, sites } = network;
  const siteById = Object.fromEntries(sites.map((s) => [s.id, s]));
  const routes = result?.routes || [];
  const flagged = new Set(routes.flatMap((r) => r.flags));
  const shared = new Set((result?.shared_sites || []).filter((s) => s.flagged_on.length).map((s) => s.id));
  const onRoute = new Set(routes.flatMap((r) => r.path));
  const info = (id) => layer?.sites?.[id] || { band: "unknown", label: "? Unknown" };

  const key = (fn) => (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      fn();
    }
  };

  return (
    <div className="rp-map">
      <span className="rp-demo-badge">Fictional demo</span>
      <svg viewBox="-3 4 106 92" role="group" aria-label="Map of the fictional Home to Campus network">
        {/* route halos, unselected first */}
        {[...routes].sort((a) => (a.id === selected ? 1 : -1)).map((r) => (
          <polyline
            key={`halo-${r.id}`}
            points={r.line.map((p) => p.join(",")).join(" ")}
            className="rp-halo"
            data-on={r.id === selected ? "1" : "0"}
            data-eligible={r.eligible ? "1" : "0"}
            style={{ stroke: ROUTE_COLOURS[r.id] || "#ccc" }}
            onClick={() => onSelectRoute(r.id)}
          >
            <title>{`Route ${r.id} ${r.label}: ${mins(r.duration_s)}`}</title>
          </polyline>
        ))}

        {/* road sections coloured by fixed hotspot band */}
        {edges.map((e) =>
          e.sections.map((sid, i) => {
            const a = lerp(nodes[e.from], nodes[e.to], i * 0.5);
            const b = lerp(nodes[e.from], nodes[e.to], i * 0.5 + 0.5);
            const inf = info(sid);
            const unknown = inf.band === "unknown";
            return (
              <g key={sid} className="rp-sec" data-open={openSite === sid ? "1" : "0"} onClick={() => onOpenSite(sid)}>
                <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} className="rp-sec-hit" />
                <line
                  x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]}
                  className="rp-sec-line"
                  data-bg={onRoute.has(e.from) && onRoute.has(e.to) ? "0" : "1"}
                  strokeDasharray={unknown ? "1.2 0.9" : undefined}
                  style={{ stroke: BAND_COLOURS[inf.band] }}
                />
                <title>{`${siteById[sid].name}: ${inf.label}${unknown ? ` (${siteById[sid].length_m} m without data)` : ""}`}</title>
              </g>
            );
          }),
        )}

        {/* route letters */}
        {routes.map((r) => {
          const spec = LABEL_AT[r.id];
          if (!spec || !nodes[spec[0]]) return null;
          const p = lerp(nodes[spec[0]], nodes[spec[1]], spec[2]);
          return (
            <g key={`lbl-${r.id}`} className="rp-route-lbl" data-on={r.id === selected ? "1" : "0"} onClick={() => onSelectRoute(r.id)}>
              <rect x={p[0] - 7} y={p[1] + spec[3] - 2.6} width="14" height="5" rx="1.4" style={{ fill: ROUTE_COLOURS[r.id] }} />
              <text x={p[0]} y={p[1] + spec[3] + 0.9} textAnchor="middle">{`${r.id} / ${mins(r.duration_s)}`}</text>
            </g>
          );
        })}

        {/* endpoints */}
        {[["H", "HOME"], ["CAMP", "CAMPUS"]].map(([n, label]) => (
          <g key={n} className="rp-end">
            <rect x={nodes[n][0] - 2} y={nodes[n][1] - 2} width="4" height="4" rx="0.8" />
            <text x={nodes[n][0]} y={nodes[n][1] + 6.2} textAnchor="middle">{label}</text>
          </g>
        ))}

        {/* junctions */}
        {sites.filter((s) => s.kind === "junction").map((s) => {
          const p = nodes[s.node];
          const inf = info(s.id);
          const big = inf.band === "red" || flagged.has(s.id);
          const r = big ? 3.1 : 1.7;
          return (
            <g
              key={s.id}
              className="rp-junction"
              data-big={big ? "1" : "0"}
              data-open={openSite === s.id ? "1" : "0"}
              tabIndex={0}
              role="button"
              aria-label={`${s.name}, ${inf.label}${shared.has(s.id) ? ", on every route shown" : ""}. Open evidence.`}
              onClick={() => onOpenSite(s.id)}
              onKeyDown={key(() => onOpenSite(s.id))}
            >
              {shared.has(s.id) && <circle cx={p[0]} cy={p[1]} r={r + 2} className="rp-shared-ring" />}
              <circle cx={p[0]} cy={p[1]} r={r} style={{ fill: BAND_COLOURS[inf.band] }} />
              <text x={p[0]} y={p[1] + (big ? 1.15 : 0.7)} textAnchor="middle" className={big ? "big" : "small"}>
                {big ? s.id : BAND_SHORT[inf.band]}
              </text>
              {!big && <text x={p[0] + 2.4} y={p[1] - 2.2} className="rp-jname">{s.id}</text>}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function Legend({ band, bands, onBand }) {
  return (
    <div className="rp-legend">
      <div className="rp-legend-keys" aria-label="Hotspot legend">
        {["green", "yellow", "orange", "red", "unknown"].map((b) => (
          <span key={b}>
            <i style={{ background: BAND_COLOURS[b] }} data-unknown={b === "unknown" ? "1" : "0"} />
            {{ green: "1 Lower half", yellow: "2 Next 25%", orange: "3 Next 15%", red: "4 Top 10% (flagged)", unknown: "? Unknown (no data)" }[b]}
          </span>
        ))}
      </div>
      <div className="rp-legend-bands">
        <span className="rp-sub">Forecast band shown:</span>
        <div className="sw-seg" role="group" aria-label="Time band for the hotspot layer">
          {bands.map((b) => (
            <button key={b.id} data-on={band === b.id ? "1" : "0"} aria-pressed={band === b.id} onClick={() => onBand(b.id)}>
              {b.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
