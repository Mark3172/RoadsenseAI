import React from "react";
import { levelColor } from "../ui.jsx";

// Tracked objects drawn over the camera video, positioned in % of the frame.
//
// style="adas": driver-assist markers -- corner brackets, a contact dot on the
// road (green underline when the object is in our lane), and a badge with the
// track ID and distance / time-to-collision.
// style="boxes": the classic labelled rectangle.

const GLYPH = { car: "C", truck: "T", bus: "B", motorcycle: "M", bicycle: "b", person: "P", "traffic light": "L", "stop sign": "S" };
const isGround = (name) => /pothole|crack|damage|cone|barrier|debris|obstacle|longitudinal|transverse|alligator/i.test(name || "");

const num = (v) => (v === null || v === undefined || v === "" ? NaN : Number(v));

export function badgeText(d) {
  const dist = num(d.distance_m);
  const ttc = num(d.ttc_s);
  const distTxt = Number.isFinite(dist) ? (dist >= 10 ? dist.toFixed(0) : dist.toFixed(1)) + "m" : "--";
  return Number.isFinite(ttc) ? `${distTxt} ${ttc.toFixed(1)}s` : distTxt;
}

export default function ObjectOverlay({ rows, style = "adas" }) {
  if (!rows?.length) return null;
  if (style === "boxes") {
    return rows.map((d, i) => {
      const conf = Number.isFinite(num(d.conf)) ? `${Math.round(num(d.conf) * 100)}%` : "--";
      return (
        <span
          key={`${d.track_id || d.object}-${i}`}
          className="sw-dbox"
          data-soft={d.in_lane ? "0" : "1"}
          data-risk={d.risk}
          style={{ left: `${d.x}%`, top: `${d.y}%`, width: `${d.w}%`, height: `${d.h}%`, "--bc": levelColor(d.risk) }}
        >
          <em><strong>{String(d.object || d.name || "object").toUpperCase()} {conf} | {badgeText(d)}</strong></em>
        </span>
      );
    });
  }
  return rows.map((d, i) => {
    const name = String(d.object || d.name || "");
    const id = d.track_id && /^\d{1,3}$/.test(String(d.track_id).split("~")[0]) ? String(d.track_id).split("~")[0] : (GLYPH[name] || name.slice(0, 1).toUpperCase());
    const ground = isGround(name);
    return (
      <span
        key={`${d.track_id || name}-${i}`}
        className="sw-adas"
        data-risk={d.risk}
        data-inlane={d.in_lane ? "1" : "0"}
        data-ground={ground ? "1" : "0"}
        style={{ left: `${d.x}%`, top: `${d.y}%`, width: `${d.w}%`, height: `${d.h}%`, "--bc": levelColor(d.risk) }}
      >
        {ground ? <i className="diamond" /> : (
          <>
            <i className="c tl" /><i className="c tr" /><i className="c bl" /><i className="c br" />
            <i className="contact" />
          </>
        )}
        <em className="badge"><b>{id}</b>{badgeText(d)}</em>
      </span>
    );
  });
}
