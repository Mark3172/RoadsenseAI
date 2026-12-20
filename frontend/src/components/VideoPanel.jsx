import React, { useState } from "react";
import { Video as VideoIcon, Play, RadioTower, History } from "lucide-react";
import { pipelineChips } from "../lib/pipeline.js";
import { Panel, Tag, levelColor } from "../ui.jsx";

// Responsive video card used by the Videos library and landing page.
export default function VideoPanel({ video, onOpen }) {
  const chips = pipelineChips(video);
  const [playing, setPlaying] = useState(false);

  return (
    <Panel pad={false}>
      <div className="sw-video-card">
        {playing ? (
          <video
            src={`/videos/${video.file}`}
            poster={`/videos/${video.thumb}`}
            controls
            autoPlay
            playsInline
            onEnded={() => setPlaying(false)}
            aria-label={`Play ${video.title}`}
          />
        ) : (
          <div className="sw-thumb-wrap" onClick={() => setPlaying(true)} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setPlaying(true); } }}>
            <img
              src={`/videos/${video.thumb}`}
              alt={video.title}
              loading="lazy"
            />
            <span className="sw-thumb-shade" aria-hidden="true" />
            <span className="sw-thumb-risk" style={{ "--lv": levelColor(video.overall_risk) }}>
              <i aria-hidden="true" />{String(video.overall_risk || "").toLowerCase()}
            </span>
            {video.duration && <span className="sw-thumb-dur">{video.duration}</span>}
            <span className="sw-play-btn"><Play size={28} fill="currentColor" /></span>
          </div>
        )}
        <div className="sw-card-body">
          <div className="sw-video-title"><VideoIcon size={14} aria-hidden="true" /> <span className="h">{video.title}</span></div>
          <div className="m">{video.location && video.location !== "Untagged route" ? `${video.location} · ${video.weather}` : "Your clip · analysed on this computer"}</div>
          <div className="meta">
            <span><b>{video.duration}</b> duration</span>
            <span><b>{video.total_detections}</b> detections</span>
            <Tag level={video.overall_risk} />
          </div>
          {chips.length > 0 && (
            <div className="sw-pipechips">
              {chips.map((c) => <span key={c.k} title={c.k}>{c.v}</span>)}
            </div>
          )}
          {onOpen && (
            <div className="sw-cardactions">
              <button onClick={() => onOpen(video.id, "command")}><RadioTower size={13} /> Live Detection</button>
              <button onClick={() => onOpen(video.id, "replay")}><History size={13} /> Incident Replay</button>
            </div>
          )}
        </div>
      </div>
    </Panel>
  );
}