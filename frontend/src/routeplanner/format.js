// Formatting on the trip's own clock (the ISO string already carries local time).
export const clock = (iso) => {
  if (!iso) return "–";
  const h = Number(iso.slice(11, 13));
  const m = iso.slice(14, 16);
  return `${h % 12 || 12}:${m} ${h < 12 ? "am" : "pm"}`;
};
export const mins = (s) => `${Math.round(s / 60)} min`;
export const km = (m) => `${(m / 1000).toFixed(1)} km`;
export const plusMin = (s) => `+${Math.round(s / 60)} min`;
export const listSites = (ids) =>
  ids.length === 0 ? "none" : ids.length === 1 ? ids[0] : `${ids.slice(0, -1).join(", ")} and ${ids[ids.length - 1]}`;

export const BAND_COLOURS = {
  green: "#35D07F",
  yellow: "#F4D35E",
  orange: "#FF9A3C",
  red: "#FF4D67",
  unknown: "#8A968F",
};
export const BAND_SHORT = { green: "1", yellow: "2", orange: "3", red: "4", unknown: "?" };
export const ROUTE_COLOURS = { A: "#7CC4FF", B: "#C9A0FF", C: "#FBB02D", D: "#9BE7C4", E: "#F7A1C4" };
