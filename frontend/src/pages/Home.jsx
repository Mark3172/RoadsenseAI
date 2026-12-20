import React, { Suspense, lazy, useMemo } from "react";
import {
  RadioTower, History, Clapperboard, BarChart3, SlidersHorizontal, UploadCloud, Route, Play, RotateCcw,
  ScanEye, Layers, Crosshair, Ruler, BrainCircuit, BellRing, MousePointer2,
} from "lucide-react";

const Scene3D = lazy(() => import("../components/Scene3D.jsx"));

const FEATURES = [
  { id: "command", icon: RadioTower, title: "Live hazard detection", body: "Driver-assist view with traced lane lines, your lane, and every tracked vehicle, pedestrian and pothole with its ID, distance and time to collision." },
  { id: "analyze", icon: UploadCloud, title: "Analyze your own video", body: "Drop in any dashcam clip. The pipeline detects, tracks and reasons over it, then opens it in Live Detection and Incident Replay." },
  { id: "replay", icon: History, title: "Incident replay", body: "Step through the exact frames, detections, risk levels and rule decisions behind every alert." },
  { id: "routes", icon: Route, title: "Safer routes", body: "Yangon map showing which roads are usually busy or free at the hour you pick, with the quickest route between two places." },
  { id: "analytics", icon: BarChart3, title: "Safety analytics", body: "Risk mix, hazards per clip and the pipeline each clip was processed with." },
  { id: "videos", icon: Clapperboard, title: "Detection archive", body: "Every analysed clip, searchable and filterable by risk, ready to open in Live or Replay." },
  { id: "simulator", icon: SlidersHorizontal, title: "What-if simulator", body: "Change risk thresholds and see how alerts and actions would change." },
  { id: "alerts", icon: BellRing, title: "Alert center", body: "Every warning and critical alert from all clips in one list, to review, assign and close." },
];

const STEPS = [
  { icon: ScanEye, title: "Detect", body: "YOLO26 road users + dedicated pothole model" },
  { icon: Layers, title: "Segment", body: "YOLOPv2 pixel road and lane lines" },
  { icon: Crosshair, title: "Track", body: "ByteTrack IDs + Kalman smoothing" },
  { icon: Ruler, title: "Measure", body: "Lane-calibrated distance and TTC" },
  { icon: BrainCircuit, title: "Reason", body: "SWI-Prolog safety rules" },
  { icon: BellRing, title: "Alert", body: "Voice, dashboard and incident log" },
];

function useStats(videos) {
  return useMemo(() => {
    const list = Array.isArray(videos) ? videos : [];
    const sum = (f) => list.reduce((s, v) => s + (Number(f(v)) || 0), 0);
    const lanes = list.map((v) => v?.lane_analysis?.ego_lane_coverage).filter((x) => Number.isFinite(+x));
    return [
      { label: "Clips analysed", value: list.length },
      { label: "Detections", value: sum((v) => v.total_detections) },
      { label: "Pothole boxes (all frames)", value: sum((v) => v.object_counts?.pothole) },
      list.some((v) => Number.isFinite(+v.critical_encounters))
        ? { label: "Critical encounters", value: sum((v) => v.critical_encounters) }
        : { label: "Critical frame rows", value: sum((v) => v.risk_counts?.CRITICAL) },
      { label: "Lane tracked", value: lanes.length ? `${Math.round((lanes.reduce((a, b) => a + +b, 0) / lanes.length) * 100)}%` : "—" },
    ];
  }, [videos]);
}

export default function Home({ videos, onNavigate }) {
  const stats = useStats(videos);
  return (
    <div className="rs-home">
      <section className="rs-hero">
        <div className="rs-hero-copy">
          <span className="rs-kicker"><i /> RoadSense AI · dashcam road safety</span>
          <h1>See road hazards <em>before</em> they become accidents</h1>
          <p>
            RoadSense reads ordinary dashcam video: it traces your lane, tracks every vehicle, pedestrian
            and pothole, measures distance and time to collision, and explains each alert with clear
            safety rules.
          </p>
          <div className="cta-row">
            <button className="cta cta--primary" onClick={() => onNavigate("command")}>
              <Play size={16} aria-hidden="true" /> Launch Live Detection
            </button>
            <button className="cta cta--secondary" onClick={() => onNavigate("analyze")}>
              <UploadCloud size={16} aria-hidden="true" /> Analyze a video
            </button>
            <button className="cta cta--ghost" onClick={() => onNavigate("replay")}>
              <RotateCcw size={16} aria-hidden="true" /> Incident Replay
            </button>
          </div>
        </div>
        <div className="rs-hero-stage">
          <Suspense fallback={<div className="rs-scene3d rs-scene3d--loading" />}>
            <Scene3D />
          </Suspense>
          <div className="rs-stage-hud rs-stage-hud--tl"><b>3D</b> driver-assist view</div>
          <div className="rs-stage-hud rs-stage-hud--bl">
            <span><i style={{ background: "#34D399" }} />Safe</span>
            <span><i style={{ background: "#FFB020" }} />Warning</span>
            <span><i style={{ background: "#FF4D4F" }} />Critical / pothole</span>
            <span><i style={{ background: "#38BDF8" }} />Your lane</span>
          </div>
          <div className="rs-stage-hud rs-stage-hud--br"><MousePointer2 size={12} /> Drag to look around</div>
        </div>
      </section>

      <section className="rs-statstrip" aria-label="Results from your clips">
        {stats.map((s) => (
          <div key={s.label}>
            <b>{typeof s.value === "number" ? s.value.toLocaleString() : s.value}</b>
            <span>{s.label}</span>
          </div>
        ))}
      </section>

      <section className="rs-steps" aria-label="How it works">
        <h2 className="rs-section-title">How it works</h2>
        <ol>
          {STEPS.map(({ icon: Icon, title, body }, i) => (
            <li key={title}>
              <span className="n">{String(i + 1).padStart(2, "0")}</span>
              <Icon size={18} aria-hidden="true" />
              <b>{title}</b>
              <small>{body}</small>
            </li>
          ))}
        </ol>
      </section>

      <h2 className="rs-section-title">Explore</h2>
      <section className="home-feature-grid rs-feature-grid" aria-label="Features">
        {FEATURES.map(({ id, icon: Icon, title, body }) => (
          <button className="home-feature" key={id} onClick={() => onNavigate(id)}>
            <div className="ic"><Icon size={19} aria-hidden="true" /></div>
            <h3>{title}</h3>
            <p>{body}</p>
            <span className="rs-feature-go">Open →</span>
          </button>
        ))}
      </section>
    </div>
  );
}
