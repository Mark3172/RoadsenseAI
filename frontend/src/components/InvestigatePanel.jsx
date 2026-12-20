import React, { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, HelpCircle, Eye, EyeOff, FastForward, Rewind, FlaskConical, RotateCcw } from "lucide-react";
import { getEncounter, getHindsight, prologTrace } from "../api.js";
import { fmtTtc, levelColor } from "../ui.jsx";

// Investigate one recorded alert (RoadSense plan, phase 3).
// Four things stay visibly separate: the ORIGINAL warning (recorded, never
// changes), the EVIDENCE ASSESSMENT (past frames only), HINDSIGHT (later
// frames, only after Reveal) and a SIMULATION (a copy of the observation).

const pct = (v) => (Number.isFinite(+v) ? `${(+v * 100).toFixed(1)}%` : "n/a");
const STATUS = {
  review: { Icon: AlertTriangle, word: "Needs review", tone: "var(--warning)" },
  stable: { Icon: CheckCircle2, word: "Evidence steady", tone: "var(--safe)" },
  insufficient: { Icon: HelpCircle, word: "Not enough evidence", tone: "var(--muted)" },
};

// Same crop for every frame: the union of the boxes, widened, 16:10.
function cropFor(boxes) {
  const xs = boxes.flatMap((b) => [b.x, b.x + b.w]);
  const ys = boxes.flatMap((b) => [b.y, b.y + b.h]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  let w = Math.max(28, (Math.max(...xs) - Math.min(...xs)) * 3);
  let h = (w * 10) / 16;
  h = Math.max(h, (Math.max(...ys) - Math.min(...ys)) * 2.2);
  w = Math.min(100, Math.max(w, (h * 16) / 10));
  h = Math.min(100, (w * 10) / 16);
  const x = Math.min(100 - w, Math.max(0, cx - w / 2));
  const y = Math.min(100 - h, Math.max(0, cy - h / 2));
  return { x, y, w, h };
}

function laneAt(lanes, frame) {
  const fr = lanes?.frames?.find((f) => +f.f === +frame);
  return fr && fr.ok && Array.isArray(fr.ego) && fr.ego.length >= 3 ? fr.ego : null;
}

function FrameCanvas({ image, crop, box, ego, overlays, label, tone, caption }) {
  const ref = useRef(null);
  useEffect(() => {
    const c = ref.current;
    const g = c?.getContext("2d");
    if (!c || !g) return;
    g.fillStyle = "#0b1626";
    g.fillRect(0, 0, c.width, c.height);
    if (!image) return;
    const W = image.width, H = image.height;
    const sx = (crop.x / 100) * W, sy = (crop.y / 100) * H, sw = (crop.w / 100) * W, sh = (crop.h / 100) * H;
    g.drawImage(image, sx, sy, sw, sh, 0, 0, c.width, c.height);
    if (!overlays) return;
    const px = (x) => ((x - crop.x) / crop.w) * c.width;
    const py = (y) => ((y - crop.y) / crop.h) * c.height;
    if (ego) {
      g.beginPath();
      ego.forEach(([x, y], i) => (i ? g.lineTo(px(x * 100), py(y * 100)) : g.moveTo(px(x * 100), py(y * 100))));
      g.closePath();
      g.fillStyle = "rgba(56,189,248,0.22)";
      g.fill();
      g.strokeStyle = "rgba(56,189,248,0.9)";
      g.lineWidth = 2;
      g.stroke();
    }
    if (box) {
      g.strokeStyle = "#f8fafc";
      g.lineWidth = 3;
      g.strokeRect(px(box.x), py(box.y), (box.w / crop.w) * c.width, (box.h / crop.h) * c.height);
    }
  }, [image, crop, box, ego, overlays]);
  return (
    <figure className="sw-inv-frame">
      <canvas ref={ref} width={480} height={300} aria-label={`${label}: ${caption}`} />
      <figcaption>
        <b style={{ color: tone }}>{label}</b>{" "}
        <span>{caption}</span>
      </figcaption>
    </figure>
  );
}

// Grab still frames from the clip with a hidden video element.
function useFrameGrabber(src) {
  const vid = useRef(null);
  const queue = useRef(Promise.resolve());
  useEffect(() => {
    if (!src) return undefined;
    const v = document.createElement("video");
    v.muted = true; v.preload = "auto"; v.crossOrigin = "anonymous"; v.src = src;
    vid.current = v;
    return () => { v.removeAttribute("src"); v.load(); vid.current = null; };
  }, [src]);
  return (t) => {
    const run = () => new Promise((resolve) => {
      const v = vid.current;
      if (!v) return resolve(null);
      const draw = () => {
        try {
          const c = document.createElement("canvas");
          c.width = v.videoWidth; c.height = v.videoHeight;
          const g = c.getContext("2d");
          if (!g || !c.width) return resolve(null);
          g.drawImage(v, 0, 0);
          resolve(c);
        } catch { resolve(null); }
      };
      const go = () => {
        const done = () => { v.removeEventListener("seeked", done); draw(); };
        v.addEventListener("seeked", done);
        v.currentTime = Math.max(0, t);
      };
      if (v.readyState >= 1) go();
      else v.addEventListener("loadedmetadata", go, { once: true });
      setTimeout(() => resolve(null), 8000);
    });
    queue.current = queue.current.then(run, run);
    return queue.current;
  };
}

export default function InvestigatePanel({ video, event, lanes, src, onSeek }) {
  const [rec, setRec] = useState(undefined);
  const [images, setImages] = useState({});
  const [overlays, setOverlays] = useState(true);
  const [later, setLater] = useState(null);
  const [simTtc, setSimTtc] = useState(null);
  const [sim, setSim] = useState(null);
  const grab = useFrameGrabber(src);
  const fps = Number(video?.source_fps) > 0 ? Number(video.source_fps) : 30;
  const offset = 0.5 / fps; // land inside the frame, not on its edge

  useEffect(() => {
    let live = true;
    setRec(undefined); setImages({}); setLater(null); setSim(null); setSimTtc(null);
    if (!video?.id || !Number.isFinite(+event?.frame)) { setRec(null); return undefined; }
    getEncounter(video.id, event.frame, event.track_key).then((r) => {
      if (!live) return;
      setRec(r);
      setSimTtc(Number.isFinite(+r?.original?.ttc_s) ? +r.original.ttc_s : 1.5);
      if (r) {
        if (r.previous) grab(r.previous.t + offset).then((im) => live && setImages((m) => ({ ...m, prev: im })));
        grab(r.original.t + offset).then((im) => live && setImages((m) => ({ ...m, cur: im })));
      }
    });
    return () => { live = false; };
  }, [video?.id, event?.frame, event?.track_key]); // eslint-disable-line react-hooks/exhaustive-deps

  const crop = useMemo(() => {
    if (!rec) return null;
    const boxes = [rec.original.box, rec.previous?.box, ...(later?.frames || []).map((f) => f.box)].filter(Boolean);
    return cropFor(boxes);
  }, [rec, later]);

  if (rec === undefined) return <div className="sw-eyebrow">Loading the recorded alert…</div>;
  if (rec === null) {
    return (
      <div className="sw-note">
        No tracked object was recorded at this frame, or the backend is offline. Start the backend
        (uvicorn) to investigate an alert.
      </div>
    );
  }

  const o = rec.original;
  const a = rec.assessment;
  const st = STATUS[a.status] || STATUS.insufficient;
  const lastLater = later?.frames?.[later.frames.length - 1];
  const prevEgo = rec.previous ? laneAt(lanes, rec.previous.frame) : null;
  const curEgo = laneAt(lanes, o.frame);

  const reveal = async () => {
    const h = await getHindsight(video.id, o.frame, rec.track_key, 200);
    setLater(h || { frames: [], clip_ended: true });
    const f = h?.frames?.[h.frames.length - 1];
    if (f) grab(f.t + offset).then((im) => setImages((m) => ({ ...m, later: im })));
  };
  const rewind = () => { setLater(null); setImages((m) => ({ ...m, later: null })); onSeek?.(o.t + offset); };

  const runSim = async () => {
    const r = await prologTrace({
      object: o.object, distance_m: o.distance_m, ttc_s: simTtc, in_lane: !!o.in_lane,
      confidence: o.confidence ?? 0.6, box_height_ratio: (o.box?.h ?? 0) / 100,
    });
    setSim(r ? { ...r, ttc_used: simTtc } : null);
  };
  const resetSim = () => { setSim(null); setSimTtc(Number.isFinite(+o.ttc_s) ? +o.ttc_s : 1.5); };

  return (
    <div className="sw-inv">
      <div className="sw-inv-cols">
        <section className="sw-inv-box" data-kind="original" aria-labelledby="inv-orig">
          <h3 id="inv-orig">Original warning <small>recorded · never changes</small></h3>
          <div className="big" style={{ color: levelColor(o.risk) }}>{o.risk}</div>
          <div className="sw-detail">
            <div className="row"><span>Rule</span><b className="sw-truncate">{o.rule_id || "not recorded"}{o.rule_priority != null ? ` · priority ${o.rule_priority}` : ""}</b></div>
            <div className="row"><span>Engine that ran</span><b>{o.engine === "prolog" ? "SWI-Prolog" : o.engine === "python_fallback" ? "Python fallback" : o.engine || "not recorded"}</b></div>
            <div className="row"><span>Time · frame</span><b>{o.t.toFixed(3)} s · f{o.frame}</b></div>
            <div className="row"><span>Lane overlap</span><b>{pct(o.lane_overlap)} <small>(threshold 18%)</small></b></div>
            <div className="row"><span>Time to collision</span><b>{fmtTtc(o.ttc_s)}</b></div>
            <div className="row"><span>Distance</span><b>{o.distance_m} m · {o.distance_method || "method n/a"}</b></div>
          </div>
        </section>

        <section className="sw-inv-box" data-kind="assessment" aria-labelledby="inv-assess">
          <h3 id="inv-assess">Evidence assessment <small>frames up to f{rec.cutoff.frame} only</small></h3>
          <div className="big" style={{ color: st.tone }}><st.Icon size={18} aria-hidden="true" /> {st.word}</div>
          <p className="sum">{a.summary}</p>
          <ul>{a.reasons.map((r) => <li key={r.code}>{r.text}</li>)}</ul>
          <small className="meth">{a.method}. {a.note}</small>
        </section>
      </div>

      <div className="sw-inv-tools" role="toolbar" aria-label="Compare frames">
        <button type="button" onClick={() => setOverlays((v) => !v)} aria-pressed={!overlays}>
          {overlays ? <EyeOff size={13} /> : <Eye size={13} />} {overlays ? "Hide overlays" : "Show overlays"}
        </button>
        {!later
          ? <button type="button" className="primary" onClick={reveal}><FastForward size={13} /> Reveal next 200 ms</button>
          : <button type="button" onClick={rewind}><Rewind size={13} /> Rewind to the alert</button>}
      </div>

      <div className={`sw-inv-frames${later ? " three" : ""}`}>
        {rec.previous && (
          <FrameCanvas image={images.prev} crop={crop} box={rec.previous.box} ego={prevEgo} overlays={overlays}
            label="Before" tone="var(--muted)"
            caption={`f${rec.previous.frame} · overlap ${pct(rec.previous.lane_overlap)} · TTC ${fmtTtc(rec.previous.ttc_s)}${overlays && !prevEgo ? " · lane outline not stored for this frame" : ""}`} />
        )}
        <FrameCanvas image={images.cur} crop={crop} box={o.box} ego={curEgo} overlays={overlays}
          label="Alert" tone={levelColor(o.risk)}
          caption={`f${o.frame} · overlap ${pct(o.lane_overlap)} · TTC ${fmtTtc(o.ttc_s)}${overlays && !curEgo ? " · lane outline not stored for this frame" : ""}`} />
        {later && (lastLater
          ? <FrameCanvas image={images.later} crop={crop} box={lastLater.box} ego={laneAt(lanes, lastLater.frame)} overlays={overlays}
              label="Hindsight" tone="var(--blue)"
              caption={`f${lastLater.frame} (+${Math.round((lastLater.t - o.t) * 1000)} ms) · overlap ${pct(lastLater.lane_overlap)} · ${lastLater.risk}`} />
          : <div className="sw-note">The clip or the track ends before 200 ms after the alert.</div>)}
      </div>
      {later && (
        <div className="sw-note">
          <b>Hindsight.</b> Later frames show what happened next. They do not change the original
          warning or the assessment above, and they do not prove what the vehicle actually did.
        </div>
      )}

      <section className="sw-inv-box" data-kind="sim" aria-labelledby="inv-sim">
        <h3 id="inv-sim"><FlaskConical size={14} aria-hidden="true" /> Test one assumption <small>simulation on a copy</small></h3>
        <div className="sw-inv-sim">
          <label>
            Assumed time to collision <b>{Number(simTtc).toFixed(2)} s</b>
            <input type="range" min="0.3" max="5" step="0.05" value={simTtc ?? 1.5}
              onChange={(e) => setSimTtc(+e.target.value)} aria-label="Assumed time to collision in seconds" />
          </label>
          <button type="button" className="primary" onClick={runSim}>Run simulation</button>
          <button type="button" onClick={resetSim}><RotateCcw size={13} /> Reset</button>
        </div>
        {sim && (
          <div className="sw-inv-simres">
            <div><small>Recorded</small><b style={{ color: levelColor(o.risk) }}>{o.risk}</b><span>TTC {fmtTtc(o.ttc_s)}</span></div>
            <div><small>Simulated</small><b style={{ color: levelColor(sim.level) }}>{sim.level}</b><span>TTC {Number(sim.ttc_used).toFixed(2)} s · {sim.rule}{sim.priority != null ? ` (${sim.priority})` : ""} · {sim.engine}</span></div>
          </div>
        )}
        <small className="meth">Only the time to collision changes; every other input is the recorded value. The recorded alert is not touched.</small>
      </section>
    </div>
  );
}
