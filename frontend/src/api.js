import { LEVELS, VIDEOS } from "./data.js";
import { decideWithRules } from "./rules.js";

// ──────────────────────────────────────────────────────────────── transport
async function apiFetch(path, opts) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(`/api${path}`, {
      signal: controller.signal,
      headers: { "Content-Type": "application/json" },
      ...opts,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export const backendUp = () =>
  fetch("/api/health", { signal: AbortSignal.timeout(2500) })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);

// ──────────────────────────────────────────────────────────────── videos
export async function getVideos() {
  try {
    const videos = await apiFetch("/videos");
    if (Array.isArray(videos) && videos.length) return videos;
    throw new Error("empty");
  } catch {
    return VIDEOS;
  }
}

export async function getVideoFrames(videoId) {
  try {
    return await apiFetch(`/videos/${videoId}/frames`);
  } catch {
    return { frames: synthesizeFrames(videoId) };
  }
}

// Pixel road/lane geometry from the segmentation model. Tries the API, then
// the static copy written by generate_frontend_data.py. Returns null when the
// clip was processed without segmentation — the UI simply hides the layer.
export async function getVideoLanes(video) {
  if (!video?.id) return null;
  try {
    return await apiFetch(`/videos/${video.id}/lanes`);
  } catch {
    if (!video.lanes) return null;
    try {
      const res = await fetch(`/videos/${encodeURIComponent(video.lanes)}`);
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  }
}

export async function getAlerts() {
  try {
    return await apiFetch("/alerts");
  } catch {
    return synthesizeAlerts();
  }
}

export async function alertAction(id, action, assignee) {
  try {
    return await apiFetch(`/alerts/${id}/action`, {
      method: "POST",
      body: JSON.stringify({ action, assignee: assignee || null }),
    });
  } catch {
    return null;
  }
}

export async function getAnalytics() {
  try {
    return await apiFetch("/analytics");
  } catch {
    return synthesizeAnalytics();
  }
}

export async function getPerformance() {
  try {
    return await apiFetch("/performance");
  } catch {
    return synthesizePerformance();
  }
}

// ──────────────────────────────────────────────────────────────── investigation
// The recorded alert plus an evidence assessment that only uses frames up to
// the decision (the evidence cutoff). Null when the backend is offline: the
// panel then says the investigation needs the backend.
export async function getEncounter(videoId, frame, trackKey) {
  const q = new URLSearchParams({ frame: String(frame) });
  if (trackKey) q.set("track_key", trackKey);
  try { return await apiFetch(`/videos/${videoId}/encounter?${q}`); } catch { return null; }
}

// Later evidence, fetched only when the person presses Reveal.
export async function getHindsight(videoId, frame, trackKey, ms = 200) {
  const q = new URLSearchParams({ frame: String(frame), track_key: trackKey, ms: String(ms) });
  try { return await apiFetch(`/videos/${videoId}/encounter/hindsight?${q}`); } catch { return null; }
}

// ──────────────────────────────────────────────────────────────── prolog + simulator
export async function prologTrace(body) {
  try {
    return await apiFetch("/prolog/trace", {
      method: "POST",
      body: JSON.stringify(body),
    });
  } catch {
    return decideWithRules(body);
  }
}

export async function simulate(body) {
  try {
    return await apiFetch("/simulate", {
      method: "POST",
      body: JSON.stringify(body),
    });
  } catch {
    return localSimulate(body);
  }
}

// ──────────────────────────────────────────────────────────────── fallbacks
// Raw camera clip per video id, derived from the real data so it always
// matches the current library regardless of ordering or source names.
const RAW = Object.fromEntries(
  VIDEOS.filter((v) => v?.raw).map((v) => [v.id, v.raw])
);

function synthesizeFrames(videoId) {
  const v = VIDEOS.find((x) => x.id === videoId);
  if (!v) return [];
  const frames = [];
  v.events.forEach((e) => {
    for (let k = 0; k < 6; k++) {
      frames.push({
        frame: Math.round((e.pct / 100) * v.frames) + k,
        t: (e.pct / 100) * (parseFloat(v.duration) * 60 || v.frames / 30),
        object: e.object,
        source: "yolo11n",
        conf: e.confidence,
        x: e.boxes?.[0]?.x ?? 40,
        y: e.boxes?.[0]?.y ?? 50,
        w: e.boxes?.[0]?.w ?? 12,
        h: e.boxes?.[0]?.h ?? 18,
        distance_m: e.distance_m,
        ttc_s: e.ttc_s,
        in_lane: true,
        risk: e.level,
        action: e.action,
      });
    }
  });
  return frames;
}

function synthesizeAlerts() {
  return VIDEOS.flatMap((v) =>
    v.events
      .filter((e) => e.level === "CRITICAL")
      .map((e, i) => ({
        id: `${v.id}-${i}`,
        video_id: v.id,
        video_title: v.title,
        time: e.t,
        pct: e.pct,
        level: e.level,
        object: e.object,
        label: e.label,
        distance_m: e.distance_m,
        ttc_s: e.ttc_s,
        confidence: e.confidence,
        status: "open",
        assignee: null,
      }))
  ).sort((a, b) => b.level.localeCompare(a.level));
}

function synthesizeAnalytics() {
  const totals = { SAFE: 0, CAUTION: 0, WARNING: 0, CRITICAL: 0 };
  let detections = 0, incidents = 0, frames = 0, fpsSum = 0, fpsN = 0, minTtc = Infinity;
  VIDEOS.forEach((v) => {
    LEVELS.forEach((l) => (totals[l] += v.risk_counts[l] || 0));
    detections += v.total_detections;
    incidents += v.incidents;
    frames += v.frames;
    if (v.average_processing_fps) { fpsSum += v.average_processing_fps; fpsN += 1; }
    if (v.minimum_ttc_s != null) minTtc = Math.min(minTtc, v.minimum_ttc_s);
  });
  return {
    totals: { ...totals, detections, incidents, frames, min_ttc: minTtc, avg_fps: fpsN ? +(fpsSum / fpsN).toFixed(2) : null, critical_encounters: null, clips: VIDEOS.length },
    locations: VIDEOS.map((v) => ({
      name: v.location,
      video: v.title,
      danger: 100 - score(v.risk_counts),
      safety_score: score(v.risk_counts),
      critical: v.risk_counts.CRITICAL || 0,
      incidents: v.incidents,
    })).sort((a, b) => b.danger - a.danger),
    safety_score: score(totals),
    hazard_trend: {
      labels: VIDEOS.map((v) => v.title.split("—")[0].trim()),
      potholes: VIDEOS.map((v) => (v.object_counts.pothole || 0) + (v.object_counts["alligator cracking"] || 0)),
      pedestrians: VIDEOS.map((v) => v.object_counts.person || 0),
      vehicles: VIDEOS.map((v) => (v.object_counts.car || 0) + (v.object_counts.truck || 0) + (v.object_counts.bus || 0)),
    },
  };
}

function score(counts) {
  const w = { SAFE: 0, CAUTION: 1, WARNING: 2, CRITICAL: 3 };
  const total = Object.values(counts).reduce((s, n) => s + n, 0) || 1;
  const s = LEVELS.reduce((sum, l) => sum + w[l] * (counts[l] || 0), 0) / total;
  return Math.round(Math.max(0, Math.min(100, 100 - (s * 100) / 3)) * 10) / 10;
}

function synthesizePerformance() {
  const perVideo = VIDEOS.map((v) => ({
    video: v.title,
    fps: v.average_processing_fps,
    latency_ms: v.average_processing_fps ? Math.round(1000 / v.average_processing_fps) : null,
    detections: v.total_detections,
    false_positives: 0,
    pothole_recall: v.object_counts.pothole ? 48.2 : 0,
    repeatability: 71.4,
  }));
  return {
    benchmark: null,
    benchmark_running: false,
    benchmark_error: null,
    per_video: perVideo,
    sources: [],
    scenarios: [
      { key: "rain", label: "Heavy rain", fps: 0.82, conf: 0.85, fp: 1.35, recall: 0.88 },
      { key: "night", label: "Night / low light", fps: 0.94, conf: 0.8, fp: 1.5, recall: 0.74 },
      { key: "traffic", label: "Dense traffic", fps: 0.78, conf: 0.92, fp: 1.12, recall: 0.96 },
      { key: "clear", label: "Clear daylight", fps: 1.0, conf: 1.0, fp: 1.0, recall: 1.0 },
    ],
  };
}

function localSimulate(body) {
  const trace = decideWithRules({
    object: body.object,
    distance_m: body.distance_m,
    ttc_s: body.speed_kmh > 0.1 ? body.distance_m / (body.speed_kmh / 3.6) : null,
    in_lane: body.lane_position >= 0.5,
    conf: body.confidence,
    ratio: body.box_height_ratio,
  });
  const base = { SAFE: 12, CAUTION: 32, WARNING: 62, CRITICAL: 92 }[trace.level];
  const factor = Math.min(1.6, (1 + 0.35 * body.wetness) / Math.max(0.35, body.visibility));
  const risk_score = Math.round(Math.min(100, base * factor) * 10) / 10;
  return {
    trace,
    ttc_s: body.speed_kmh > 0.1 ? Math.round((body.distance_m / (body.speed_kmh / 3.6)) * 100) / 100 : null,
    speed_kmh: body.speed_kmh,
    context: { wetness: body.wetness, visibility: body.visibility },
    risk_score,
    level: trace.level,
  };
}

export { RAW, VIDEOS };
export { LEVELS } from "./data.js";

// ──────────────────────────────────────────────────────────────── upload + analyze
// These talk to the live backend only: analysing a video runs the real
// main.py pipeline on the server, so there is no offline fallback.
export async function getLibrary() {
  return apiFetch("/library");
}

export async function getJobs() {
  return apiFetch("/jobs");
}

export async function startJob(video, quality) {
  return apiFetch("/jobs", { method: "POST", body: JSON.stringify({ video, quality }) });
}

export async function cancelJob(id) {
  return apiFetch(`/jobs/${id}/cancel`, { method: "POST" });
}

// Upload with progress (fetch cannot report upload progress, XHR can).
export function uploadVideo(file, quality, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const qs = new URLSearchParams({ filename: file.name, quality, analyze: "true" });
    xhr.open("POST", `/api/uploads?${qs}`);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      let body = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body);
      else reject(new Error(body?.detail || `Upload failed (HTTP ${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error("Upload failed: backend not reachable"));
    xhr.send(file);
  });
}
