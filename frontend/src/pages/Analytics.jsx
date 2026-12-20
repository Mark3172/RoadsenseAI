import React, { useEffect, useState } from "react";
import { Film, ScanLine, ShieldAlert, Timer, Gauge } from "lucide-react";
import { getAnalytics } from "../api.js";
import { Panel, Kpi, ScoreGauge, levelColor, levelHue } from "../ui.jsx";
import { prettyModel } from "../lib/pipeline.js";

const BA_LABELS = { incident_rate: "Incident rate", response_time_s: "Reaction time", collision_risk: "Collision risk" };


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

function PipelineQuality({ videos }) {
  const rows = (Array.isArray(videos) ? videos : []).filter((v) => v?.models || v?.lane_analysis);
  if (!rows.length) return <div className="sw-empty--panel">Process a clip to see pipeline details.</div>;
  return (
    <div className="sw-tablewrap"><table className="sw-quality-table">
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
    </table></div>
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
  const clips = Array.isArray(videos) ? videos : [];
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

          <Panel title="Most dangerous clips" right={<span className="sw-eyebrow">danger score</span>}>
            {locations.length === 0 && <div className="sw-eyebrow">No clips analysed yet.</div>}
            <div className="sw-danger">
              {locations.map((l, i) => {
                const level = l.danger >= 40 ? "CRITICAL" : l.danger >= 15 ? "WARNING" : l.danger >= 5 ? "CAUTION" : "SAFE";
                return (
                  <div className="row" key={`${l.video || l.name}-${i}`}>
                    <div className="top">
                      <span className="name" title={l.video || l.name}>{String(l.video || l.name || "Unknown clip").split("—")[0].trim()}</span>
                      <b style={{ color: levelColor(level) }}>{Number(l.danger || 0).toFixed(0)}</b>
                    </div>
                    <span className="track"><i style={{ width: `${Math.min(100, Math.max(2, l.danger || 0))}%`, background: levelHue(level) }} /></span>
                    <small>{(l.critical || 0).toLocaleString()} critical frames · {l.incidents || 0} incidents</small>
                  </div>
                );
              })}
            </div>
          </Panel>
        </div>

        <div className="sw-stack">
          <Panel title="Risk mix by clip" right={<span className="sw-eyebrow">frames per risk level</span>}>
            <StackedRows
              labels={clips.map((v) => String(v.title || v.id).split("—")[0].trim())}
              series={["SAFE", "CAUTION", "WARNING", "CRITICAL"].map((l) => ({
                name: l.charAt(0) + l.slice(1).toLowerCase(),
                color: levelHue(l),
                values: clips.map((v) => (v.risk_counts || {})[l] || 0),
              }))}
            />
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
                <div className="ba-head"><span /><span>Without</span><span>With RoadSense</span><span /></div>
                {baRows.map(([k, v]) => {
                  const unit = k === "response_time_s" ? " s" : "%";
                  const after = +ba.after[k];
                  return (
                    <div className="ba-row" key={k}>
                      <span className="l">{BA_LABELS[k] || k.replace(/_/g, " ")}</span>
                      <span className="bar before"><i style={{ width: "100%" }} /><em>{v}{unit}</em></span>
                      <span className="bar after"><i style={{ width: `${Math.max(4, Math.min(100, (after / v) * 100))}%` }} /><em>{after}{unit}</em></span>
                      <b>−{ba.reduction_pct[k]}%</b>
                    </div>
                  );
                })}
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
