import React, { useId } from "react";

// Pixel-level road understanding drawn over the camera video.
//
// Geometry comes from <stem>_lanes.json, written by main.py when the YOLOPv2
// segmentation model runs: drivable-area outlines, lane-marking polylines and
// the fitted ego lane, all normalised to 0..1 so they scale with the stage.
// Samples arrive ~10 times per second of video; the ego lane is interpolated
// between neighbouring samples so it glides with the footage instead of
// stepping.

const pts = (list) => list.map(([x, y]) => `${(x * 100).toFixed(2)},${(y * 100).toFixed(2)}`).join(" ");

function lerpPoly(a, b, k) {
  if (!a?.length) return b || [];
  if (!b?.length || a.length !== b.length) return a;
  return a.map(([x, y], i) => [x + (b[i][0] - x) * k, y + (b[i][1] - y) * k]);
}

// Find the samples either side of `frame` (binary search; samples are sorted).
export function laneSampleAt(lanes, frame) {
  const list = lanes?.frames;
  if (!list?.length) return null;
  let lo = 0, hi = list.length - 1;
  if (frame <= list[0].f) return { cur: list[0], next: list[0], k: 0 };
  if (frame >= list[hi].f) return { cur: list[hi], next: list[hi], k: 0 };
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (list[mid].f <= frame) lo = mid; else hi = mid;
  }
  const a = list[lo], b = list[hi];
  const k = b.f === a.f ? 0 : (frame - a.f) / (b.f - a.f);
  // Do not bridge long gaps (e.g. the lane was lost in between).
  const maxGap = (lanes.export_every_frames || 3) * 2.5;
  return { cur: a, next: b.f - a.f > maxGap ? a : b, k };
}

function egoSides(ego) {
  const k = ego.length / 2;
  const right = ego.slice(1, k + 1);
  const left = [ego[0], ...ego.slice(k + 1).reverse()];
  return { left, right };
}

// Clips analysed before the lane rewrite only stored raw mask outlines, which
// can zigzag across the road. Keep a raw line only if it runs one way across
// the frame without large jumps, so old runs never show scribbles.
function cleanLine(line) {
  if (!line || line.length < 2) return false;
  let dir = 0;
  for (let i = 1; i < line.length; i++) {
    const dx = line[i][0] - line[i - 1][0];
    if (Math.abs(dx) > 0.12) return false;
    if (Math.abs(dx) < 0.01) continue;
    const d = Math.sign(dx);
    if (dir && d !== dir) return false;
    dir = d;
  }
  return true;
}

export default function RoadLayer({ sample, show = { road: true, lines: true, ego: true } }) {
  const gid = useId().replace(/:/g, "");
  if (!sample?.cur) return null;
  const { cur, next, k } = sample;
  const near = k < 0.5 ? cur : next;
  const egoOk = cur.ok && cur.ego?.length >= 4;
  const ego = egoOk ? lerpPoly(cur.ego, next.ok ? next.ego : cur.ego, k) : null;
  const departing = !!(near.dep);
  const sides = ego ? egoSides(ego) : null;
  const centre = sides ? sides.left.map(([x, y], i) => [(x + sides.right[i][0]) / 2, (y + sides.right[i][1]) / 2]) : null;

  return (
    <svg className="sw-roadlayer" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={`ego-${gid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--road-ego-top)" stopOpacity="0.08" />
          <stop offset="100%" stopColor={departing ? "var(--critical)" : "var(--road-ego-bottom)"} stopOpacity="0.42" />
        </linearGradient>
        <filter id={`glow-${gid}`} x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="0.5" result="b" />
          <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
      </defs>

      {show.road && (near.road || []).map((poly, i) => (
        <polygon key={`r${i}`} points={pts(poly)} className="sw-road-area" />
      ))}

      {show.ego && ego && (
        <g className="sw-road-ego" data-departing={departing ? "1" : "0"}>
          <polygon points={pts(ego)} fill={`url(#ego-${gid})`} />
          {!near.curves && <polyline points={pts(sides.left)} className="edge" />}
          {!near.curves && <polyline points={pts(sides.right)} className="edge" />}
          <polyline points={pts(centre)} className="centre" />
        </g>
      )}

      {show.lines && (near.curves
        // Traced lane lines: one curve per painted line. The car's own two
        // lines are drawn from the (interpolated) ego lane so they glide with
        // it and always sit on its edges.
        ? [
          ...near.curves.filter((c) => !(sides && (c.r === "L" || c.r === "R"))).map((c, i) => (
            <polyline key={`c${i}`} points={pts(c.p)} className="sw-lane-curve" data-role={c.r} data-departing="0" />
          )),
          ...(sides ? [["L", sides.left], ["R", sides.right]].map(([r, line]) => (
            <polyline key={`e${r}`} points={pts(line)} className="sw-lane-curve" data-role={r} data-departing={departing ? "1" : "0"} />
          )) : []),
        ]
        : (near.lines || []).filter(cleanLine).map((line, i) => (
          <polyline key={`l${i}`} points={pts(line)} className="sw-road-line" filter={`url(#glow-${gid})`} />
        )))}
    </svg>
  );
}

// Compact lane-position gauge for the HUD: where the car sits across its lane.
export function LaneGauge({ sample }) {
  const s = sample?.cur;
  if (!s) return null;
  const ok = s.ok && Number.isFinite(s.offset);
  const off = ok ? Math.max(-1, Math.min(1, s.offset)) : 0;
  const status = !ok ? "LANE SEARCH" : s.dep ? `DRIFT ${s.dep}` : "LANE OK";
  const tone = !ok ? "search" : s.dep ? "drift" : "ok";
  return (
    <div className="sw-lanegauge" data-tone={tone}>
      <div className="head">
        <b>{status}</b>
        <span>{ok ? `${off > 0 ? "R" : off < 0 ? "L" : ""}${Math.abs(off * 100).toFixed(0)}%` : "—"}</span>
      </div>
      <div className="bar">
        <i className="tick" style={{ left: "0%" }} />
        <i className="tick" style={{ left: "50%" }} />
        <i className="tick" style={{ left: "100%" }} />
        {ok && <i className="dot" style={{ left: `${(off + 1) * 50}%` }} />}
      </div>
    </div>
  );
}
