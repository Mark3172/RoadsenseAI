// Google Maps for the Yangon live-traffic view.
//
// The key is the user's own: VITE_GOOGLE_MAPS_API_KEY in frontend/.env.local
// (git-ignored), or pasted on the page and kept only in this browser's
// localStorage. It is never sent to the RoadSense backend.
//
// Map + live traffic layer: Maps JavaScript API.
// Routes with traffic: Routes API (computeRoutes, TRAFFIC_AWARE, with
// per-stretch traffic speeds). Both must be enabled for the key.

const KEY_STORE = "rs-google-maps-key";
export const YANGON = { lat: 16.8409, lng: 96.1735 };

// Approximate points for quick picks. You can also type any address or click the map.
export const YANGON_PLACES = [
  { id: "sule", name: "Sule Pagoda (downtown)", lat: 16.7748, lng: 96.1588 },
  { id: "shwedagon", name: "Shwedagon Pagoda", lat: 16.7983, lng: 96.1497 },
  { id: "uni", name: "University of Yangon", lat: 16.8296, lng: 96.135 },
  { id: "hledan", name: "Hledan Junction", lat: 16.827, lng: 96.129 },
  { id: "junction-city", name: "Junction City", lat: 16.7795, lng: 96.153 },
  { id: "kandawgyi", name: "Kandawgyi Lake", lat: 16.793, lng: 96.162 },
  { id: "airport", name: "Yangon International Airport", lat: 16.9073, lng: 96.1332 },
  { id: "thaketa", name: "Thaketa Bridge", lat: 16.7857, lng: 96.2075 },
];

export function getMapsKey() {
  const fromEnv = (import.meta.env?.VITE_GOOGLE_MAPS_API_KEY || "").trim();
  if (fromEnv) return { key: fromEnv, from: "env" };
  try {
    const k = (localStorage.getItem(KEY_STORE) || "").trim();
    return k ? { key: k, from: "browser" } : { key: "", from: null };
  } catch {
    return { key: "", from: null };
  }
}
export const saveBrowserKey = (k) => {
  try {
    if (k) localStorage.setItem(KEY_STORE, k.trim());
    else localStorage.removeItem(KEY_STORE);
  } catch { /* private mode */ }
};

let loading = null;
let loadedKey = null;
export function loadGoogleMaps(key) {
  if (window.google?.maps?.Map && loadedKey === key) return Promise.resolve(window.google.maps);
  if (loading && loadedKey === key) return loading;
  loadedKey = key;
  loading = new Promise((resolve, reject) => {
    const cb = "__rsGoogleMapsReady";
    window[cb] = () => resolve(window.google.maps);
    window.gm_authFailure = () => reject(new Error("Google rejected the key. Check that Maps JavaScript API is enabled for it and that this site's address is allowed."));
    const s = document.createElement("script");
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&region=MM&language=en&callback=${cb}&loading=async`;
    s.async = true;
    s.onerror = () => reject(new Error("Could not load Google Maps. Check your internet connection."));
    document.head.appendChild(s);
  });
  loading.catch(() => { loading = null; loadedKey = null; });
  return loading;
}

// "1234s" -> 1234
const secs = (d) => (d ? Number(String(d).replace("s", "")) : null);

const waypoint = (p) =>
  typeof p === "string" ? { address: p } : { location: { latLng: { latitude: p.lat, longitude: p.lng } } };

/** Routes API computeRoutes with live traffic. Returns routes sorted by time in traffic. */
export async function computeTrafficRoutes(key, origin, destination, { signal } = {}) {
  const res = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": key,
      "X-Goog-FieldMask": [
        "routes.duration", "routes.staticDuration", "routes.distanceMeters", "routes.description",
        "routes.polyline.encodedPolyline", "routes.travelAdvisory.speedReadingIntervals",
        "routes.legs.startLocation", "routes.legs.endLocation",
      ].join(","),
    },
    body: JSON.stringify({
      origin: waypoint(origin),
      destination: waypoint(destination),
      travelMode: "DRIVE",
      routingPreference: "TRAFFIC_AWARE",
      computeAlternativeRoutes: true,
      extraComputations: ["TRAFFIC_ON_POLYLINE"],
      regionCode: "MM",
      languageCode: "en",
      units: "METRIC",
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = body?.error?.message || `Routes API error ${res.status}`;
    throw new Error(/not been used|disabled|PERMISSION_DENIED|API_KEY/i.test(msg)
      ? `${msg} (Enable "Routes API" for this key in Google Cloud.)` : msg);
  }
  return toRoutes(body);
}

export function toRoutes(body) {
  const routes = (body.routes || []).map((r, i) => {
    const path = decodePolyline(r.polyline?.encodedPolyline || "");
    const intervals = (r.travelAdvisory?.speedReadingIntervals || []).map((s) => ({
      start: s.startPolylinePointIndex || 0, end: s.endPolylinePointIndex ?? path.length - 1, speed: s.speed || "NORMAL",
    }));
    const traffic_s = secs(r.duration);
    const free_s = secs(r.staticDuration) ?? traffic_s;
    const slowShare = shareOf(path, intervals, ["SLOW", "TRAFFIC_JAM"]);
    const jamShare = shareOf(path, intervals, ["TRAFFIC_JAM"]);
    return {
      index: i, via: r.description || "", distance_m: r.distanceMeters || 0, traffic_s, free_s,
      delay_s: Math.max(0, (traffic_s ?? 0) - (free_s ?? 0)), path, intervals, slowShare, jamShare,
    };
  });
  routes.sort((a, b) => a.traffic_s - b.traffic_s || a.index - b.index);
  return routes.map((r, i) => ({ ...r, id: String.fromCharCode(65 + i) }));
}

function shareOf(path, intervals, kinds) {
  if (path.length < 2) return 0;
  const seg = (i) => dist(path[i], path[i + 1]);
  let total = 0;
  for (let i = 0; i < path.length - 1; i++) total += seg(i);
  let hit = 0;
  for (const iv of intervals) if (kinds.includes(iv.speed)) for (let i = iv.start; i < iv.end && i < path.length - 1; i++) hit += seg(i);
  return total ? hit / total : 0;
}
function dist(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Google encoded polyline -> [{lat, lng}] */
export function decodePolyline(str) {
  const out = [];
  let i = 0, lat = 0, lng = 0;
  while (i < str.length) {
    for (const which of [0, 1]) {
      let shift = 0, result = 0, b;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const d = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += d; else lng += d;
    }
    out.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return out;
}

export const SPEED_COLOURS = { NORMAL: "#22C55E", SLOW: "#F59E0B", TRAFFIC_JAM: "#EF4444" };
