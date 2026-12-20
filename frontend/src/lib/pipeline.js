// Human-readable descriptions of the detection pipeline a clip was processed with.

export function prettyModel(name) {
  if (!name) return "";
  return String(name)
    .replace(/\.pt$/i, "")
    .replace(/^yolo/i, "YOLO")
    .replace(/(\d+)([nsmlx])$/i, (_, v, s) => `${v}${s.toLowerCase()}`);
}

export function detectorLabel(models) {
  if (!models?.common) return "YOLO + road-damage best.pt";
  const size = models.common_image_size ? ` @${models.common_image_size}` : "";
  const damage = models.pothole ? "road-damage best.pt + pothole YOLO11n" : "road-damage best.pt";
  return `${prettyModel(models.common)}${size} + ${damage}`;
}

export function pipelineChips(video) {
  const chips = [];
  if (video?.models?.common) chips.push({ k: "detector", v: prettyModel(video.models.common) });
  const lane = video?.lane_analysis;
  if (lane?.method === "yolopv2_pixel_segmentation") {
    chips.push({ k: "lanes", v: `pixel lanes ${Math.round((lane.ego_lane_coverage || 0) * 100)}%` });
  } else if (lane?.method) {
    chips.push({ k: "lanes", v: "classic lanes" });
  }
  if (video?.tracking?.method === "bytetrack") chips.push({ k: "tracking", v: "ByteTrack" });
  if (video?.distance_calibration?.method === "auto_lane_ground") chips.push({ k: "distance", v: "auto-calibrated" });
  return chips;
}

// One line summarising the newest pipeline among the clips, for Settings/Home.
export function newestPipeline(videos) {
  const list = Array.isArray(videos) ? videos : [];
  const v = list.find((x) => x?.tracking) || list.find((x) => x?.models) || null;
  if (!v) return null;
  const parts = [detectorLabel(v.models)];
  if (v.models?.segmentation) parts.push("YOLOPv2 road/lane segmentation");
  if (v.tracking?.method === "bytetrack") parts.push("ByteTrack");
  return parts.join(" + ");
}
