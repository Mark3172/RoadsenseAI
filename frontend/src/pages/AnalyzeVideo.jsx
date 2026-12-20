import React, { useCallback, useEffect, useRef, useState } from "react";
import { UploadCloud, Film, Play, X, CheckCircle2, AlertTriangle, Loader2, RefreshCw } from "lucide-react";
import { cancelJob, getJobs, getLibrary, startJob, uploadVideo } from "../api.js";
import { Panel } from "../ui.jsx";

const QUALITY = [
  { id: "fast", label: "Fast", hint: "YOLO11n · quickest" },
  { id: "balanced", label: "Balanced", hint: "YOLO26s + ByteTrack · recommended" },
  { id: "accurate", label: "Accurate", hint: "YOLO26m @960 · slowest" },
];

const fmtTime = (s) => {
  if (!Number.isFinite(s)) return "—";
  const m = Math.floor(s / 60);
  return m ? `${m}m ${Math.round(s % 60)}s` : `${Math.round(s)}s`;
};

function JobRow({ job, onOpen, onCancel }) {
  const pct = Math.round((job.progress || 0) * 100);
  const active = job.status === "queued" || job.status === "running" || job.status === "finishing";
  const Icon = job.status === "done" ? CheckCircle2 : job.status === "failed" ? AlertTriangle : Loader2;
  return (
    <div className="sw-job" data-status={job.status}>
      <div className="sw-job-head">
        <Icon size={15} className={active ? "spin" : ""} />
        <div className="grow sw-truncate">
          <b>{job.video}</b>
          <small>
            {job.status === "running"
              ? `${job.stage} · frame ${job.frame.toLocaleString()} / ${job.total ? job.total.toLocaleString() : "?"} · ETA ${fmtTime(job.eta_s)}`
              : job.status === "done"
                ? `Analysed in ${fmtTime(job.elapsed_s)} · ${job.quality}`
                : job.status === "failed" ? "Analysis failed" : job.stage}
          </small>
        </div>
        {job.status === "done" && job.video_id && (
          <button className="sw-linkbtn" onClick={() => onOpen(job.video_id)}><Play size={12} /> Open in Live Detection</button>
        )}
        {active && job.status !== "finishing" && (
          <button className="sw-linkbtn" onClick={() => onCancel(job.id)} aria-label={`Cancel ${job.video}`}><X size={12} /> Cancel</button>
        )}
      </div>
      {active && <div className="sw-job-bar"><i style={{ width: `${pct}%` }} /></div>}
      {job.status === "failed" && job.error && <pre className="sw-job-err">{job.error}</pre>}
    </div>
  );
}

export default function AnalyzeVideo({ onVideosChanged, onOpenVideo }) {
  const [quality, setQuality] = useState("balanced");
  const [library, setLibrary] = useState(null);
  const [jobs, setJobs] = useState([]);
  const [offline, setOffline] = useState(false);
  const [upload, setUpload] = useState(null); // { name, progress, error }
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef(null);
  const seenDone = useRef(new Set());

  const refresh = useCallback(async () => {
    try {
      const [lib, js] = await Promise.all([getLibrary(), getJobs()]);
      setLibrary(lib.videos || []);
      setJobs(js || []);
      setOffline(false);
      // A job just finished: reload the dashboard's video list once.
      const newlyDone = (js || []).filter((j) => j.status === "done" && !seenDone.current.has(j.id));
      if (newlyDone.length) {
        newlyDone.forEach((j) => seenDone.current.add(j.id));
        onVideosChanged?.();
      }
    } catch {
      setOffline(true);
    }
  }, [onVideosChanged]);

  useEffect(() => {
    // Jobs finished before this page opened are not "new".
    getJobs().then((js) => (js || []).forEach((j) => j.status === "done" && seenDone.current.add(j.id))).catch(() => {});
    refresh();
  }, [refresh]);

  const busy = jobs.some((j) => ["queued", "running", "finishing"].includes(j.status));
  useEffect(() => {
    const t = setInterval(refresh, busy || upload ? 1500 : 6000);
    return () => clearInterval(t);
  }, [refresh, busy, upload]);

  const sendFiles = async (files) => {
    for (const file of files) {
      setUpload({ name: file.name, progress: 0 });
      try {
        await uploadVideo(file, quality, (p) => setUpload({ name: file.name, progress: p }));
        setUpload(null);
      } catch (e) {
        setUpload({ name: file.name, progress: 0, error: e.message });
        return;
      }
      refresh();
    }
  };

  const onDrop = (e) => {
    e.preventDefault();
    setDragging(false);
    const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith("video/") || /\.(mp4|mov|avi|mkv|m4v|wmv)$/i.test(f.name));
    if (files.length) sendFiles(files);
  };

  const analyse = async (name) => {
    try {
      await startJob(name, quality);
      refresh();
    } catch {
      setOffline(true);
    }
  };

  return (
    <>
      <h1 className="sw-h1">Analyze a Video</h1>
      <p className="sw-sub">
        Upload dashcam footage, or pick a clip already in the <code>videos/</code> folder, and run it through
        the same pipeline as <code>python main.py</code>: object detection, road and lane segmentation,
        tracking, distance and time-to-collision, then the Prolog risk rules. When it finishes the clip
        appears in Live Detection, Incident Replay, Videos and Analytics.
      </p>

      {offline && (
        <div className="sw-banner" role="status">
          The analysis backend is not reachable. Start it with
          <code>python -m uvicorn backend.server:app --port 8000</code> and reload this page.
        </div>
      )}

      <div className="sw-2col" style={{ gridTemplateColumns: "minmax(0,1fr) 360px" }}>
        <div className="sw-stack">
          <Panel title="Upload footage">
            <div
              className="sw-drop"
              data-drag={dragging ? "1" : "0"}
              role="button"
              tabIndex={0}
              onClick={() => inputRef.current?.click()}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); inputRef.current?.click(); } }}
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
            >
              <UploadCloud size={30} />
              <b>Drop a video here or click to choose</b>
              <small>MP4, MOV, AVI, MKV, M4V or WMV · up to 2 GB · MP4 (H.264) plays best in the browser</small>
              <input
                ref={inputRef}
                type="file"
                accept="video/*,.mkv,.avi,.wmv,.m4v"
                multiple
                hidden
                onChange={(e) => { const f = [...e.target.files]; e.target.value = ""; if (f.length) sendFiles(f); }}
              />
            </div>
            {upload && (
              <div className="sw-job" data-status={upload.error ? "failed" : "running"} style={{ marginTop: 12 }}>
                <div className="sw-job-head">
                  {upload.error ? <AlertTriangle size={15} /> : <Loader2 size={15} className="spin" />}
                  <div className="grow sw-truncate">
                    <b>{upload.name}</b>
                    <small>{upload.error || `Uploading · ${Math.round(upload.progress * 100)}%`}</small>
                  </div>
                  {upload.error && <button className="sw-linkbtn" onClick={() => setUpload(null)}><X size={12} /> Dismiss</button>}
                </div>
                {!upload.error && <div className="sw-job-bar"><i style={{ width: `${Math.round(upload.progress * 100)}%` }} /></div>}
              </div>
            )}
          </Panel>

          <Panel title="Analysis jobs" right={<span className="sw-eyebrow">{jobs.length ? `${jobs.length} this session` : "none yet"}</span>}>
            {jobs.length === 0 && <div className="sw-eyebrow" style={{ padding: "6px 0" }}>Upload a clip or press Analyze on a clip from the library.</div>}
            <div className="sw-stack" style={{ gap: 10 }}>
              {jobs.map((j) => <JobRow key={j.id} job={j} onOpen={onOpenVideo} onCancel={(id) => cancelJob(id).then(refresh)} />)}
            </div>
          </Panel>
        </div>

        <div className="sw-stack">
          <Panel title="Model quality">
            <div className="sw-quality" role="radiogroup" aria-label="Model quality">
              {QUALITY.map((q) => (
                <button key={q.id} role="radio" aria-checked={quality === q.id} onClick={() => setQuality(q.id)}>
                  <b>{q.label}</b><small>{q.hint}</small>
                </button>
              ))}
            </div>
            <p className="sw-eyebrow" style={{ marginTop: 10, lineHeight: 1.6, textTransform: "none", letterSpacing: 0 }}>
              On a laptop without a GPU, Balanced now processes about 10 to 12 frames per second (a one-minute clip takes about 2 to 3 minutes). The first run takes about a minute longer while it prepares faster CPU copies of the models.
            </p>
          </Panel>

          <Panel
            title="Clips in videos/"
            right={<button className="sw-linkbtn" onClick={refresh} aria-label="Refresh library"><RefreshCw size={12} /></button>}
          >
            {library === null && !offline && <div className="sw-eyebrow">Loading…</div>}
            <div className="sw-library">
              {(library || []).map((v) => {
                const job = jobs.find((j) => j.video === v.name && ["queued", "running", "finishing"].includes(j.status));
                return (
                  <div className="row" key={v.name}>
                    <Film size={14} />
                    <div className="grow sw-truncate">
                      <span title={v.name}>{v.name}</span>
                      <small>{v.size_mb} MB · {v.processed ? "analysed" : "not analysed"}</small>
                    </div>
                    <button className="sw-linkbtn" disabled={!!job} onClick={() => analyse(v.name)}>
                      {job ? "In progress" : v.processed ? "Re-run" : "Analyze"}
                    </button>
                  </div>
                );
              })}
            </div>
          </Panel>
        </div>
      </div>
    </>
  );
}
