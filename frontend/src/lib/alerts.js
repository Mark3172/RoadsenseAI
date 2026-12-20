// Turns raw rule actions into short driver messages and groups repeats.

const LEVEL_RANK = { SAFE: 0, CAUTION: 1, WARNING: 2, CRITICAL: 3 };
export const LEVEL_WORD = { CRITICAL: "Critical", WARNING: "High", CAUTION: "Medium", SAFE: "Low" };

const PATTERNS = [
  [/brake now.*too close/i, (o) => `Brake now: ${o} too close`],
  [/brake and avoid road damage/i, () => "Brake: road damage ahead"],
  [/brake and avoid obstacle/i, (o) => `Brake: ${o} ahead`],
  [/slow down and prepare to avoid road damage/i, () => "Slow down: road damage ahead"],
  [/slow down and increase following distance/i, (o) => `Slow down: ${o} close ahead`],
  [/pedestrian/i, () => "Watch out: pedestrian near your path"],
  [/caution.*in vehicle lane/i, (o) => `Caution: ${o} in your lane`],
  [/lane departure|drifting/i, () => "Lane departure: steer back"],
];

const sentence = (s) => {
  const t = String(s || "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : "Hazard detected";
};

export function alertMessage(a) {
  const raw = a?.label || a?.action || "";
  const obj = String(a?.object || "object").toLowerCase();
  const hit = PATTERNS.find(([re]) => re.test(raw));
  return hit ? hit[1](obj) : sentence(raw);
}

const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(+v) ? null : +v);

// Merge alerts with the same clip and message into one row.
export function groupAlerts(alerts) {
  const groups = new Map();
  for (const a of Array.isArray(alerts) ? alerts : []) {
    const message = alertMessage(a);
    const clip = a.video_title || a.video || "";
    const key = `${clip}|${message}`;
    const d = num(a.distance_m);
    const ttc = num(a.ttc_s);
    const g = groups.get(key);
    if (!g) {
      groups.set(key, { ...a, key, message, clip, count: 1, distance_m: d, ttc_s: ttc });
      continue;
    }
    g.count += 1;
    if (d !== null && (g.distance_m === null || d < g.distance_m)) g.distance_m = d;
    if (ttc !== null && (g.ttc_s === null || ttc < g.ttc_s)) g.ttc_s = ttc;
    if ((LEVEL_RANK[a.level] || 0) > (LEVEL_RANK[g.level] || 0)) g.level = a.level;
  }
  return [...groups.values()];
}
