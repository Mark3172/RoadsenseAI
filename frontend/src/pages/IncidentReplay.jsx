import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Play, Pause, StepBack, StepForward, Download, FileText, Video as VideoIcon,
  ScanLine, Activity, Layers, Crosshair,
} from "lucide-react";
import { getVideoFrames, getVideoLanes } from "../api.js";
import RoadLayer, { LaneGauge, laneSampleAt } from "../components/RoadLayer.jsx";
import ObjectOverlay from "../components/ObjectOverlay.jsx";
import InvestigatePanel from "../components/InvestigatePanel.jsx";
import { VIDEOS } from "../data.js";
import { Panel, Tag, levelColor, fmtTtc } from "../ui.jsx";
import { useSettingsCtx } from "../App.jsx";
import { alertMessage } from "../lib/alerts.js";

const mmss = (s) => {
  if (!Number.isFinite(s) || s < 0) return "00:00";
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
};

// Event time in seconds. Older catalogs only carry `pct`/`_t`.
const eventTime = (e, duration) =>
  Number.isFinite(+e?.time_s) ? +e.time_s
    : Number.isFinite(+e?._t) ? +e._t
      : duration ? (e.pct / 100) * duration : 0;

// One row per track for the frame nearest `t` (frame numbers come from the CSV).
function rowsAt(frames, t, fps) {
  if (!frames.length) return { rows: [], frame: null };
  const target = Math.max(1, Math.round(t * fps));
  let best = null, bd = Infinity;
  for (const f of frames) {
    const fr = Number.isFinite(+f.frame) ? +f.frame : Math.round(f.t * fps);
    const d = Math.abs(fr - target);
    if (d < bd) { bd = d; best = fr; }
  }
  // Nothing detected within ~0.25 s: show nothing rather than a stale box.
  if (bd > Math.max(2, fps * 0.25)) return { rows: [], frame: null };
  const seen = new Map();
  for (const f of frames) {
    const fr = Number.isFinite(+f.frame) ? +f.frame : Math.round(f.t * fps);
    if (fr !== best) continue;
    const key = f.track_id || `${f.object}:${Math.round(f.x)}:${Math.round(f.y)}`;
    if (!seen.has(key) || f.conf > seen.get(key).conf) seen.set(key, f);
  }
  return { rows: [...seen.values()], frame: best };
}

function buildReport(video, ev, engine) {
  const lines = [
    "SAFEWAY AI — INCIDENT REPORT",
    "══════════════════════════════════",
    `Generated : ${new Date().toLocaleString()}`,
    `Engine    : ${engine}`,
    "",
    "CLIP",
    `  Video    : ${video.title}`,
    `  Location : ${video.location}`,
    `  Weather  : ${video.weather}`,
    "",
    "EVENT",
    `  Time     : ${ev.t}`,
    `  Severity : ${ev.level}`,
    `  Detection: ${ev.object} (${Math.round(ev.confidence * 100)}% confidence)`,
    `  Distance : ${ev.distance_m} m`,
    `  TTC      : ${fmtTtc(ev.ttc_s)}`,
    `  Decision : ${ev.action}`,
    "",
    "PROLOG REASONING",
    `  Rule     : ${ev.label}`,
    "  The observation was asserted into the Prolog knowledge base and the",
    "  first matching rule (highest priority) fired to produce the decision.",
    "",
    "ACTION",
    "  " + (ev.level === "CRITICAL" ? "Brake / avoid immediately." : ev.level === "WARNING" ? "Slow down and prepare to avoid." : "Remain cautious."),
    "",
    "Save the incident frames before closing the app.",
  ];
  return lines.join("\n");
}

export default function IncidentReplay({ videos, initialVideoId }) {
  const all = Array.isArray(videos) && videos.length ? videos : VIDEOS;
  const [videoId, setVideoId] = useState(
    all.some((v) => v.id === initialVideoId) ? initialVideoId : all[0]?.id,
  );
  const selected = all.find((v) => v.id === videoId) || all[0];
  const video = selected ? { ...selected, events: Array.isArray(selected.events) ? selected.events : [] } : null;

  const [active, setActive] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(video?.events?.[0]?.pct ?? 0);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [src, setSrc] = useState("");
  const [videoError, setVideoError] = useState(false);
  const [usingProcessed, setUsingProcessed] = useState(false);
  const [markStyle, setMarkStyle] = useState("adas");
  const [showLanes, setShowLanes] = useState(true);
  const [lanes, setLanes] = useState(null);
  const [stageRatio, setStageRatio] = useState(null);
  const [frames, setFrames] = useState([]);
  const [report, setReport] = useState(null);
  const [investigate, setInvestigate] = useState(false);
  const [settings] = useSettingsCtx();
  const videoRef = useRef(null);
  const fps = Number(video?.source_fps) > 0 ? Number(video.source_fps) : 30;
  const FRAME_S = 1 / fps;

  useEffect(() => {
    if (!all.some((v) => v.id === videoId)) setVideoId(all[0]?.id);
  }, [all, videoId]);

  useEffect(() => {
    let current = true;
    setActive(0);
    setProgress(video?.events?.[0]?.pct ?? 0);
    setPlaying(false);
    setDuration(0);
    setCurrentTime(0);
    setReport(null);
    setInvestigate(false);
    setVideoError(false);
    setUsingProcessed(!video?.raw);
    setSrc(video?.raw ? `/raw/${video.raw}` : video?.file ? `/videos/${video.file}` : "");
    if (!video?.id) return () => { current = false; };
    setFrames([]);
    setLanes(null);
    setStageRatio(null);
    getVideoFrames(video.id).then((d) => { if (current) setFrames(Array.isArray(d?.frames) ? d.frames : []); });
    getVideoLanes(video).then((d) => { if (current) setLanes(d && Array.isArray(d.frames) ? d : null); });
    return () => { current = false; };
  }, [video?.id]);

  // Follow the presented frame every animation frame; timeupdate fires only
  // ~4 times a second, which made boxes trail the footage.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const el = videoRef.current;
      if (el && el.duration) {
        setCurrentTime(el.currentTime);
        setDuration(el.duration);
        setProgress((el.currentTime / el.duration) * 100);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [video?.id, src]);

  const ev = video?.events?.[active];

  // The active event is the latest one at or before the playhead.
  const syncFromVideo = () => {
    const el = videoRef.current;
    if (!el || !el.duration) return;
    let best = 0;
    video.events.forEach((e, i) => { if (eventTime(e, el.duration) <= el.currentTime + 0.05) best = i; });
    setActive(best);
  };

  const seekTo = (i) => {
    const el = videoRef.current;
    const e = video?.events?.[i];
    if (!el || !e) return;
    setActive(i);
    el.pause();
    el.currentTime = eventTime(e, el.duration || video.duration_s || 0);
    setPlaying(false);
  };

  const live = useMemo(() => rowsAt(frames, currentTime, fps), [frames, currentTime, fps]);
  const laneSample = useMemo(
    () => (lanes && !usingProcessed ? laneSampleAt(lanes, currentTime * fps) : null),
    [lanes, currentTime, fps, usingProcessed],
  );
  // HUD shows what is on screen now; the event panel keeps the flagged event.
  const worst = useMemo(() => {
    const prio = { SAFE: 0, CAUTION: 1, WARNING: 2, CRITICAL: 3 };
    return live.rows.reduce((a, r) => (!a || (prio[r.risk] ?? 0) > (prio[a.risk] ?? 0) ? r : a), null);
  }, [live.rows]);
  const eventPct = (e) => {
    const d = duration || video?.duration_s;
    return d ? Math.min(100, (eventTime(e, d) / d) * 100) : e.pct;
  };

  const togglePlay = () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) el.play().catch(() => {});
    else el.pause();
  };

  const stepFrame = (dir) => {
    const el = videoRef.current;
    if (!el || !el.duration) return;
    el.currentTime = Math.min(el.duration, Math.max(0, el.currentTime + dir * FRAME_S));
    setPlaying(false);
  };

  const nearFrames = useMemo(() => {
    const t = currentTime;
    return frames
      .filter((f) => Math.abs(f.t - t) < 1.2)
      .sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))
      .slice(0, 6);
  }, [frames, currentTime]);


  const generate = () => {
    const text = buildReport(video, ev, `${video?.models?.common || "YOLO"} + best.pt + ${video?.models?.segmentation ? "YOLOPv2 + " : ""}SWI-Prolog`);
    setReport(text);
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `safeway-incident-${video.id}-${ev.t.replace(":", "")}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const copy = async () => {
    try { await navigator.clipboard.writeText(report); } catch { window.prompt("Copy report:", report); }
  };

  if (!video) return <div className="sw-empty--panel">No videos available for incident replay.</div>;

  return (
    <>
      <h1 className="sw-h1">Incident Replay &amp; Investigation</h1>
      <p className="sw-sub">
        Step through each detected incident frame by frame, see what was detected and which safety
        rule fired, and download a report.
      </p>

      <div className="sw-cc-head" style={{ marginBottom: 18 }}>
        <label className="sw-select">
          <span>Clip</span>
          <select value={video.id} onChange={(e) => setVideoId(e.target.value)}>
            {all.map((v) => <option key={v.id} value={v.id}>{v.title}</option>)}
          </select>
        </label>
        <Tag level={video.overall_risk} />
      </div>

      <div className="sw-2col" style={{ gridTemplateColumns: "minmax(0,1fr) 360px" }}>
        <div className="sw-stack">
          <Panel
            title="Playback"
            pad={false}
            right={
              <div className="sw-seg">
                <button data-on={markStyle === "adas" ? "1" : "0"} onClick={() => setMarkStyle("adas")}><Crosshair size={12} /> Driver-assist</button>
                <button data-on={markStyle === "boxes" ? "1" : "0"} onClick={() => setMarkStyle("boxes")}><ScanLine size={12} /> Boxes</button>
                {lanes && !usingProcessed && (
                  <button data-on={showLanes ? "1" : "0"} onClick={() => setShowLanes((v) => !v)}><Layers size={12} /> Lanes</button>
                )}
              </div>
            }
          >
            <div className="sw-stage" style={stageRatio ? { aspectRatio: String(stageRatio) } : undefined}>
              {src && !videoError ? (
                <video
                  ref={videoRef}
                  src={src}
                  muted playsInline loop
                  onLoadedMetadata={(e) => {
                    const v = e.currentTarget;
                    setDuration(v.duration);
                    // Match the stage to the clip so % box coordinates line up.
                    if (v.videoWidth && v.videoHeight) setStageRatio(v.videoWidth / v.videoHeight);
                  }}
                  onTimeUpdate={syncFromVideo}
                  onPlay={() => setPlaying(true)}
                  onPause={() => setPlaying(false)}
                   onError={() => {
                     if (src.startsWith("/raw/") && video.file) {
                       setUsingProcessed(true);
                       setSrc(`/videos/${video.file}`);
                     }
                     else setVideoError(true);
                   }}
                 />
               ) : <div className="sw-empty">Processed video unavailable for this clip.</div>}
              {/* The annotated clip already has overlays burned in. */}
              {!usingProcessed && showLanes && laneSample && <RoadLayer sample={laneSample} show={{ road: true, lines: true, ego: true }} />}
              {!usingProcessed && laneSample && <LaneGauge sample={laneSample} />}
              {!usingProcessed && <ObjectOverlay rows={live.rows} style={markStyle} />}
              <div className="sw-hud">
                <div className="who" style={{ color: levelColor(worst?.risk || "SAFE") }}>
                  {worst ? `${worst.risk} — ${String(worst.action || "").toUpperCase()}` : "NO OBJECTS THIS FRAME"}
                </div>
                <div className="who" style={{ color: "var(--muted)" }}>
                  {worst ? `${worst.object} · ${worst.distance_m ?? "—"} m · TTC ${fmtTtc(worst.ttc_s)} · ${Math.round((+worst.conf || 0) * 100)}%` : `${video.events.length} flagged events in this clip`}
                </div>
                <div className="time">{live.frame != null ? `f${live.frame} · ` : ""}{mmss(currentTime)} / {duration ? mmss(duration) : video.duration}</div>
              </div>
            </div>

            <div className="sw-ribbon">
              <div className="sw-track">
                <div className="sw-rail" />
                <div className="sw-fill" style={{ width: `${progress}%` }} />
                {video.events.map((e, i) => (
                  <button
                    key={i}
                    className="sw-tick"
                    data-on={i === active ? "1" : "0"}
                    onClick={() => seekTo(i)}
                    style={{ left: `${eventPct(e)}%`, background: levelColor(e.level) }}
                    aria-label={`${e.t} ${e.level}: ${e.label}`}
                  />
                ))}
              </div>
              <div className="sw-scrub">
                <button className="play" onClick={togglePlay} aria-label={playing ? "Pause" : "Play"}>
                  {playing ? <Pause size={15} /> : <Play size={15} />}
                </button>
                <button className="step" onClick={() => stepFrame(-1)} aria-label="Previous frame"><StepBack size={14} /></button>
                <button className="step" onClick={() => stepFrame(1)} aria-label="Next frame"><StepForward size={14} /></button>
                <span style={{ marginLeft: "auto" }}>
                  {video.events.length} flagged events · {live.rows.length} objects this frame
                </span>
              </div>
            </div>
          </Panel>

          {investigate && ev && (
            <Panel title="Investigate this alert" right={<button className="sw-linkbtn" onClick={() => setInvestigate(false)}>Close</button>}>
              <InvestigatePanel
                video={video}
                event={ev}
                lanes={lanes}
                src={src}
                onSeek={(t) => { const el = videoRef.current; if (el) { el.pause(); el.currentTime = t; } }}
              />
            </Panel>
          )}

          <Panel title="Frame-by-frame inspector" right={<span className="sw-eyebrow">{nearFrames.length} frames near cursor</span>}>
            {nearFrames.length === 0 && <div className="sw-eyebrow" style={{ padding: "6px 0" }}>Pause and scrub the timeline to inspect frames.</div>}
            <div className="sw-framegrid">
              {nearFrames.map((f, i) => (
                <button key={i} className="sw-framecard" onClick={() => { videoRef.current.currentTime = f.t; setCurrentTime(f.t); }}>
                  <b style={{ color: levelColor(f.risk) }}>{f.risk}</b>
                  <span className="obj" style={{ textTransform: "capitalize" }}>{f.object}</span>
                  <span className="meta">{mmss(f.t)} · {f.distance_m} m</span>
                   <small>{Number.isFinite(+f.conf) ? Math.round(f.conf * 100) : "—"}% · {f.source || "detector"}</small>
                </button>
              ))}
            </div>
          </Panel>
        </div>

        <div className="sw-stack">
          <Panel title="Event timeline" right={<span className="sw-eyebrow">{video.events.length} events</span>}>
            {video.events.map((e, i) => (
              <button key={i} className="sw-event" data-on={i === active ? "1" : "0"} onClick={() => seekTo(i)}>
                <div className="sw-chip" style={{ background: levelColor(e.level) }}>{e.t}</div>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="t sw-truncate">{alertMessage(e)}</div>
                  <div className="d sw-truncate">{e.object} · {e.distance_m} m · TTC {fmtTtc(e.ttc_s)}</div>
                </div>
              </button>
            ))}
          </Panel>

          <Panel title="Investigation detail" right={<Tag level={ev?.level} />}>
            <div className="sw-detail">
              <div className="row"><span>Detection</span><b style={{ textTransform: "capitalize" }}>{ev?.object}</b></div>
              <div className="row"><span>Severity</span><b style={{ color: levelColor(ev?.level) }}>{ev?.level}</b></div>
              <div className="row"><span>Distance</span><b>{ev?.distance_m} m</b></div>
              <div className="row"><span>TTC</span><b>{fmtTtc(ev?.ttc_s)}</b></div>
              <div className="row"><span>Confidence</span><b>{Math.round(ev?.confidence * 100)}%</b></div>
              <div className="row"><span>Decision</span><b className="sw-truncate">{ev?.action}</b></div>
            </div>
            <div className="sw-reportnote">
              <Activity size={14} style={{ color: "var(--gold)" }} />
              <span>
                {ev?.engine === "prolog" ? "Decided by SWI-Prolog" : ev?.engine === "python_fallback" ? "Decided by the Python fallback rules" : "Engine not recorded for this run"}
                {ev?.rule_id ? <> · rule <b>{ev.rule_id}</b>{ev.rule_priority != null ? ` (priority ${ev.rule_priority})` : ""}</> : null}
              </span>
            </div>
            {Number.isFinite(+ev?.frame) && (
              <button className="sw-reportbtn primary" onClick={() => { seekTo(active); setInvestigate(true); }}>
                <Crosshair size={15} /> Compare frames and investigate
              </button>
            )}
            <button className="sw-reportbtn" onClick={generate} disabled={!ev}><FileText size={15} /> Generate incident report</button>
            {report && (
              <div className="sw-report">
                <div className="sw-report-h">
                  <b>Incident report</b>
                  <button onClick={copy}>Copy</button>
                </div>
                <pre>{report}</pre>
              </div>
            )}
          </Panel>

          <Panel title="Evidence" right={<span className="sw-eyebrow"><Download size={11} /> saved frames</span>}>
            <div className="sw-eyebrow" style={{ padding: "6px 0" }}>
              {video.incidents} incident images were written to output/incidents during this run.
            </div>
          </Panel>
        </div>
      </div>
    </>
  );
}
