import React, { useMemo } from "react";
import { BAND_COLOURS, BAND_SHORT, ROUTE_COLOURS, mins } from "./format.js";

// SVG map, offline by design (no tiles). Two modes:
//  * schematic: the fictional network, big labelled junctions;
//  * real: road geometry from OpenStreetMap, zoomed to the routes on screen,
//    with only flagged or on-route junctions marked.
// Colour is always paired with text (band numbers, route letters, legend, list view).
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const LABEL_AT = { A: ["X", "Y", 0.5, -4.5], B: ["W", "B2", 0.55, -5], C: ["C2", "C3", 0.5, 5.5] };

function pointAlong(line, t) {
  const seg = line.slice(1).map((p, i) => Math.hypot(p[0] - line[i][0], p[1] - line[i][1]));
  const total = seg.reduce((a, b) => a + b, 0);
  let acc = 0;
  for (let i = 0; i < seg.length; i++) {
    if (acc + seg[i] >= t * total) return lerp(line[i], line[i + 1], seg[i] ? (t * total - acc) / seg[i] : 0);
    acc += seg[i];
  }
  return line[line.length - 1];
}

export default function RouteMap({ network, layer, result, selected, onSelectRoute, onOpenSite, openSite }) {
  const { nodes, edges, sites } = network;
  const real = network.dataset.kind !== "fictional";
  const siteById = useMemo(() => Object.fromEntries(sites.map((s) => [s.id, s])), [sites]);
  const routes = result?.routes || [];
  const flagged = new Set(routes.flatMap((r) => r.flags));
  const shared = new Set((result?.shared_sites || []).filter((s) => s.flagged_on.length).map((s) => s.id));
  const onRoute = new Set(routes.flatMap((r) => r.path));
  const onSelected = new Set(routes.find((r) => r.id === selected)?.sites.map((s) => s.id) || []);
  const info = (id) => layer?.sites?.[id] || { band: "unknown", label: "? Unknown" };
  const placeLabel = (node) => network.places.find((p) => p.node === node)?.label;

  // Real maps zoom to the routes on screen; the schematic shows everything.
  let vb = [-3, 4, 106, 92];
  if (real && routes.length) {
    const pts = routes.flatMap((r) => r.line);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const pad = 6;
    let [x0, x1, y0, y1] = [Math.min(...xs) - pad, Math.max(...xs) + pad, Math.min(...ys) - pad, Math.max(...ys) + pad];
    const w = Math.max(x1 - x0, (y1 - y0) * 1.15);
    const h = Math.max(y1 - y0, w / 1.15);
    x0 = (x0 + x1) / 2 - w / 2;
    y0 = (y0 + y1) / 2 - h / 2;
    vb = [x0, y0, w, h];
  }
  const k = real ? vb[2] / 100 : 1; // stroke and text scale
  const sw = (n) => ({ strokeWidth: n * k });

  const key = (fn) => (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      fn();
    }
  };

  const sectionLines = real
    ? sites.filter((s) => s.kind === "section" && s.geometry).map((s) => ({ id: s.id, pts: s.geometry, bg: !onSelected.has(s.id) }))
    : edges.flatMap((e) =>
        e.sections.map((sid, i) => ({
          id: sid,
          pts: [lerp(nodes[e.from], nodes[e.to], i * 0.5), lerp(nodes[e.from], nodes[e.to], i * 0.5 + 0.5)],
          bg: !(onRoute.has(e.from) && onRoute.has(e.to)),
        })),
      );

  const junctions = sites.filter((s) => s.kind === "junction" && (!real || flagged.has(s.id) || onSelected.has(s.id) || openSite === s.id));
  const ends = routes.length ? [routes[0].path[0], routes[0].path[routes[0].path.length - 1]] : [];

  return (
    <div className="rp-map" data-real={real ? "1" : "0"}>
      <span className="rp-demo-badge" data-real={real ? "1" : "0"}>{real ? "Real data · STATS19 + OpenStreetMap" : "Fictional demo"}</span>
      <svg viewBox={vb.join(" ")} role="group" aria-label={real ? `Map of ${network.dataset.region}` : "Map of the fictional Home to Campus network"}>
        {[...routes].sort((a) => (a.id === selected ? 1 : -1)).map((r) => (
          <polyline
            key={`halo-${r.id}`}
            points={r.line.map((p) => p.join(",")).join(" ")}
            className="rp-halo"
            data-on={r.id === selected ? "1" : "0"}
            data-eligible={r.eligible ? "1" : "0"}
            style={{ stroke: ROUTE_COLOURS[r.id] || "#ccc", ...(real ? sw(r.id === selected ? 2.4 : 1.6) : {}) }}
            onClick={() => onSelectRoute(r.id)}
          >
            <title>{`Route ${r.id} ${r.label}: ${mins(r.duration_s)}`}</title>
          </polyline>
        ))}

        {sectionLines.map(({ id, pts, bg }) => {
          const inf = info(id);
          const unknown = inf.band === "unknown";
          const s = siteById[id];
          const pointsAttr = pts.map((p) => p.join(",")).join(" ");
          return (
            <g key={id} className="rp-sec" data-open={openSite === id ? "1" : "0"} onClick={() => onOpenSite(id)}>
              <polyline points={pointsAttr} className="rp-sec-hit" style={real ? sw(2) : undefined} />
              <polyline
                points={pointsAttr}
                className="rp-sec-line"
                data-bg={bg ? "1" : "0"}
                strokeDasharray={unknown ? `${1.2 * k} ${0.9 * k}` : undefined}
                style={{ stroke: BAND_COLOURS[inf.band], ...(real ? sw(bg ? 0.35 : 0.7) : {}) }}
              />
              <title>{`${s.name}: ${inf.label}${unknown ? ` (${s.length_m} m without data)` : ""}`}</title>
            </g>
          );
        })}

        {routes.map((r, i) => {
          let p;
          let dy;
          const spec = LABEL_AT[r.id];
          if (!real && spec && nodes[spec[0]]) {
            p = lerp(nodes[spec[0]], nodes[spec[1]], spec[2]);
            dy = spec[3];
          } else {
            p = pointAlong(r.line, 0.35 + 0.15 * i);
            dy = -3 * k;
          }
          const w = 14 * k;
          return (
            <g key={`lbl-${r.id}`} className="rp-route-lbl" data-on={r.id === selected ? "1" : "0"} onClick={() => onSelectRoute(r.id)}>
              <rect x={p[0] - w / 2} y={p[1] + dy - 2.6 * k} width={w} height={5 * k} rx={1.4 * k} style={{ fill: ROUTE_COLOURS[r.id] }} />
              <text x={p[0]} y={p[1] + dy + 0.9 * k} textAnchor="middle" style={{ fontSize: 2.6 * k }}>{`${r.id} / ${mins(r.duration_s)}`}</text>
            </g>
          );
        })}

        {ends.map((n, i) => (
          <g key={`end-${n}`} className="rp-end">
            <rect x={nodes[n][0] - 2 * k} y={nodes[n][1] - 2 * k} width={4 * k} height={4 * k} rx={0.8 * k} />
            <text x={nodes[n][0]} y={nodes[n][1] + 6.2 * k} textAnchor="middle" style={{ fontSize: 2.5 * k }}>
              {real ? (placeLabel(n) || (i ? "END" : "START")).toUpperCase() : i ? "CAMPUS" : "HOME"}
            </text>
          </g>
        ))}

        {junctions.map((s) => {
          const p = nodes[s.node];
          const inf = info(s.id);
          const big = inf.band === "red" || flagged.has(s.id);
          const r = (real ? (big ? 1.5 : 0.7) : big ? 3.1 : 1.7) * k;
          return (
            <g
              key={s.id}
              className="rp-junction"
              data-big={big ? "1" : "0"}
              data-open={openSite === s.id ? "1" : "0"}
              tabIndex={real && !big ? -1 : 0}
              role="button"
              aria-label={`${s.name}, ${inf.label}${shared.has(s.id) ? ", on every route shown" : ""}. Open evidence.`}
              onClick={() => onOpenSite(s.id)}
              onKeyDown={key(() => onOpenSite(s.id))}
            >
              {shared.has(s.id) && <circle cx={p[0]} cy={p[1]} r={r + 2 * k} className="rp-shared-ring" style={sw(0.7)} />}
              <circle cx={p[0]} cy={p[1]} r={r} style={{ fill: BAND_COLOURS[inf.band], ...(real ? sw(0.3) : {}) }} />
              {!real && (
                <text x={p[0]} y={p[1] + (big ? 1.15 : 0.7)} textAnchor="middle" className={big ? "big" : "small"}>
                  {big ? s.id : BAND_SHORT[inf.band]}
                </text>
              )}
              {!real && !big && <text x={p[0] + 2.4} y={p[1] - 2.2} className="rp-jname">{s.id}</text>}
              {real && big && (
                <text x={p[0] + 2 * k} y={p[1] - 1.6 * k} className="rp-jname real" style={{ fontSize: 2 * k }}>{s.id}</text>
              )}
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
