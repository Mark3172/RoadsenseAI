import React, { useEffect, useState } from "react";
import { Film, ScanLine, ShieldAlert, Timer, Gauge } from "lucide-react";
import { getAnalytics } from "../api.js";
import { Panel, Kpi, ScoreGauge, HBars, levelColor, levelHue } from "../ui.jsx";
import { prettyModel } from "../lib/pipeline.js";

const W = 620, H = 210, PAD = { l: 34, r: 12, t: 16, b: 28 };

function LineChart({ labels, values, color = "var(--gold)" }) {
  labels = Array.isArray(labels) ? labels : [];
  values = Array.isArray(values) ? values.map((v) => Number.isFinite(+v) ? +v : 0) : [];
  if (!values.length) return <div className="sw-empty--panel">No daily safety data available.</div>;
  const max = Math.max(...values, 1) * 1.12;
  const min = Math.min(...values, 0);
  const x = (i) => PAD.l + (i / Math.max(1, values.length - 1)) * (W - PAD.l - PAD.r);
  const y = (v) => H - PAD.b - ((v - min) / (max - min)) * (H - PAD.t - PAD.b);
  const pts = values.map((v, i) => `${x(i)},${y(v)}`).join(" ");
  const area = `${PAD.l},${H - PAD.b} ${pts} ${x(values.length - 1)},${H - PAD.b}`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="sw-chart">
      {[0.25, 0.5, 0.75, 1].map((t) => (
        <g key={t}>
          <line x1={PAD.l} x2={W - PAD.r} y1={y(min + (max - min) * t)} y2={y(min + (max - min) * t)} stroke="rgba(148,163,184,0.12)" strokeDasharray="3 4" />
        </g>
      ))}
      <polygon points={area} fill={color} opacity="0.12" />
      <polyline points={pts} fill="none" stroke={color} strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round" />
      {values.map((v, i) => (
        <g key={i}>
          <circle cx={x(i)} cy={y(v)} r="3.4" fill={color} stroke="var(--bg)" strokeWidth="1.5" />
          <text x={x(i)} y={H - 8} textAnchor="middle" fontSize="10" fill="var(--muted)">{labels[i]}</text>
        </g>
      ))}
    </svg>
  );
}

function StackedRows({ labels, series }) {
  labels = Array.isArray(labels) ? labels : [];
  series = Array.isArray(series) ? series.map((s) => ({ ...s, values: Array.isArray(s.values) ? s.values.map((v) => (Number.isFinite(+v) ? +v : 0)) : [] })) : [];
  if (!labels.length || !series.length) return <div className="sw-empty--panel">No hazard data available.</div>;
  const totals = labels.map((_, i) => series.reduce((sum, s) => sum + (s.values[i] || 0), 0));
  const max = Math.max(...totals, 1);
  return (
    <div className="sw-stackrows">
      <div className="sw-legend">
        {series.map((s) => <div key={s.name}><i className="sw-dot" style={{ background: s.color }} />{s.name}</div>)}
      </div>
      {labels.map((label, i) => (
        <div className="row" key={`${label}-${i}`}>
          <span className="l" title={label}>{String(label).split("—")[0]}</span>
          <span className="t">
            {series.map((s) => (s.values[i] ? (
              <i key={s.name} title={`${s.name}: ${s.values[i]}`} style={{ width: `${(s.values[i] / max) * 100}%`, background: s.color }} />
            ) : null))}
          </span>
          <b>{totals[i].toLocaleString()}</b>
        </div>
      ))}
    </div>
  );
}

function DailyStack({ daily }) {
  daily = Array.isArray(daily) ? daily : [];
  if (!daily.length) return <div className="sw-empty--panel">No daily risk data available.</div>;
  const groups = daily.length;
  const bw = 44;
  const max = Math.max(...daily.map((d) => Object.values(d.counts || {}).reduce((s, n) => s + (+n || 0), 0)), 1) * 1.1;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="sw-chart">
      {daily.map((d, i) => {
        const x = PAD.l + i * (bw + 26);
        let y = H - PAD.b;
        return (
          <g key={d.day}>
            {["SAFE", "CAUTION", "WARNING", "CRITICAL"].map((l) => {
              const h = (d.counts?.[l] || 0) / max * (H - PAD.t - PAD.b);
              y -= h;
              return <rect key={l} x={x} y={y} width={bw} height={h} fill={levelHue(l)} opacity="0.9" />;
            })}
            <text x={x + bw / 2} y={H - 8} textAnchor="middle" fontSize="9.5" fill="var(--muted)">{d.day}</text>
          </g>
        );
      })}
    </svg>
  );
}

function PipelineQuality({ videos }) {
  const rows = (Array.isArray(videos) ? videos : []).filter((v) => v?.models || v?.lane_analysis);
  if (!rows.length) return <div className="sw-empty--panel">Process a clip to see pipeline details.</div>;
  return (
    <table className="sw-quality-table">
      <thead>
        <tr><th>Clip</th><th>Detector</th><th>Ego-lane coverage</th><th>Tracking</th><th>Distance</th><th>Detections</th></tr>
      </thead>
      <tbody>
        {rows.map((v) => {
          const lane = v.lane_analysis || {};
          const cov = lane.method === "yolopv2_pixel_segmentation" ? Math.round((lane.ego_lane_coverage || 0) * 100) : null;
          return (
            <tr key={v.id}>
              <td title={v.title}>{String(v.title || v.id).split("—")[0]}</td>
              <td>{prettyModel(v.models?.common) || "—"}</td>
              <td>{cov === null ? "classic" : <><span className="sw-meter"><i style={{ width: `${cov}%` }} /></span>{cov}%</>}</td>
              <td>{v.tracking?.method === "bytetrack" ? "ByteTrack" : "grid"}</td>
              <td>{v.distance_calibration?.method === "auto_lane_ground" ? "lane-calibrated" : "width prior"}</td>
              <td>{(v.total_detections ?? 0).toLocaleString()}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export default function Analytics({ videos }) {
  const [data, setData] = useState(null);
  const videoCount = Array.isArray(videos) ? videos.length : 0;

  useEffect(() => {
    getAnalytics().then(setData);
  }, []);

  if (!data) return <div className="sw-eyebrow">Loading analytics…</div>;

  const t = data.totals || {};
  const riskCounts = t.risk_counts || {};
  const daily = Array.isArray(data.daily) ? data.daily : [];
  const locations = Array.isArray(data.locations) ? data.locations : [];
  const trend = data.hazard_trend || {};
  const kpis = [
    { label: "Clips analysed", value: t.clips ?? videoCount, Icon: Film },
    { label: "Frames", value: (t.frames || 0).toLocaleString(), Icon: Film },
    { label: "Detections", value: (t.detections || 0).toLocaleString(), Icon: ScanLine },
    { label: "Incidents saved", value: t.incidents || 0, accent: "var(--critical)", Icon: ShieldAlert },
    { label: "Lowest TTC", value: Number.isFinite(+t.min_ttc) ? (+t.min_ttc).toFixed(2) : "—", unit: "s", accent: "var(--warning)", Icon: Timer },
    { label: "Avg processing", value: t.avg_fps ?? "—", unit: "fps", Icon: Gauge },
  ];
  const ba = data.before_after || { before: {}, after: {}, reduction_pct: {} };
  const baRows = Object.entries(ba.before || {}).filter(([k, v]) => Number.isFinite(+v) && +v > 0 && Number.isFinite(+(ba.after || {})[k]));
  const riskTotal = Object.values(riskCounts).reduce((s, n) => s + (+n || 0), 0) || 1;

  return (
    <>
      <h1 className="sw-h1">Safety Analytics</h1>
      <p className="sw-sub">
        Historical performance across every processed clip: risk distribution, trends, the most
        dangerous stretches, and the modelled impact of running the detection system.
      </p>

      <div className="sw-kpis">
        {kpis.map((k) => <Kpi key={k.label} {...k} />)}
      </div>

      <Panel title="Pipeline per clip" right={<span className="sw-eyebrow">models, lanes, tracking</span>}>
        <PipelineQuality videos={videos} />
      </Panel>

      <div className="sw-2col" style={{ gridTemplateColumns: "300px minmax(0,1fr)", marginTop: 16 }}>
        <div className="sw-stack">
          <Panel title="Overall safety score">
             <ScoreGauge score={Number.isFinite(+data.safety_score) ? +data.safety_score : 0} />
            <div style={{ marginTop: 16 }}>
              <div className="sw-eyebrow" style={{ marginBottom: 8 }}>Risk distribution (all runs)</div>
              <div className="sw-riskbar">
                {["SAFE", "CAUTION", "WARNING", "CRITICAL"].map((l) => (
                  <span key={l} style={{ width: `${(riskCounts[l] || 0) / riskTotal * 100}%`, background: levelColor(l) }} />
                ))}
              </div>
              <div className="sw-legend">
                {["SAFE", "CAUTION", "WARNING", "CRITICAL"].map((l) => (
                  <div key={l}><i className="sw-dot" style={{ background: levelColor(l) }} />{l} <b>{riskCounts[l] || 0}</b></div>
                ))}
              </div>
            </div>
          </Panel>

          <Panel title="Most dangerous locations">
            <HBars
              color="var(--critical)"
               data={locations.map((l) => ({
                 label: String(l.video || l.name || "Unknown route").split("—")[0].trim(),
                 value: Number.isFinite(+l.danger) ? +l.danger : 0,
                color: levelHue(l.danger >= 60 ? "CRITICAL" : l.danger >= 35 ? "WARNING" : "CAUTION"),
              }))}
            />
             {locations.length === 0 && <div className="sw-eyebrow">No location data available.</div>}
             {locations.map((l, i) => (
               <div className="sw-row" key={`${l.name || "route"}-${i}`}>
                 <div className="grow sw-truncate">{l.video || l.name || "Unknown route"}</div>
                <div className="num" style={{ color: levelColor(l.safety_score >= 80 ? "SAFE" : l.safety_score >= 55 ? "CAUTION" : "CRITICAL") }}>
                  {l.critical} critical
                </div>
              </div>
            ))}
          </Panel>
        </div>

        <div className="sw-stack">
          <Panel title="Safety score by day" right={<span className="sw-eyebrow">rolling 7-day</span>}>
             <LineChart labels={daily.map((d) => d.day || "")} values={daily.map((d) => d.safety_score)} color="var(--safe)" />
          </Panel>

          <Panel title="Daily risk mix" right={<span className="sw-eyebrow">stacked detections</span>}>
             <DailyStack daily={daily} />
          </Panel>

          <div className="sw-stack">
            <Panel title="Hazards by clip" right={<span className="sw-eyebrow">detections per class</span>}>
              <StackedRows
                labels={trend.labels}
                series={[
                  { name: "Vehicles", color: "#94A3B8", values: trend.vehicles },
                  { name: "Pedestrians", color: levelHue("CAUTION"), values: trend.pedestrians },
                  { name: "Potholes", color: levelHue("CRITICAL"), values: trend.potholes },
                ]}
              />
            </Panel>
            <Panel title="Before vs after detection system">
              <div className="sw-ba">
                {baRows.map(([k, v]) => (
                  <div className="ba-row" key={k}>
                    <span className="l" style={{ textTransform: "capitalize" }}>{k.replace(/_/g, " ")}</span>
                    <div className="bars">
                         <span className="before" style={{ width: `${Math.min(100, (ba.after[k] / v) * 100)}%` }}>
                        <i style={{ width: "100%" }} />
                        <em>{v}{k === "response_time_s" ? "s" : "%"}</em>
                      </span>
                    </div>
                    <div className="bars after">
                       <span style={{ width: `${Math.min(100, (ba.after[k] / v) * 100)}%` }}><i />
                        <em>{ba.after[k]}{k === "response_time_s" ? "s" : "%"}</em>
                      </span>
                    </div>
                    <b className="red" style={{ color: "var(--safe)" }}>−{ba.reduction_pct[k]}%</b>
                  </div>
                ))}
              </div>
              <div className="sw-note" style={{ marginTop: 10 }}>
                Before = unassisted driving, after = with RoadSense alerts. Figures are a modelled
                projection for this benchmark, not a measured field trial.
              </div>
            </Panel>
          </div>
        </div>
      </div>
    </>
  );
}
