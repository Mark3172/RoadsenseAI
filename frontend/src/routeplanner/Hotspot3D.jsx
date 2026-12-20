import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { BAND_COLOURS, ROUTE_COLOURS } from "./format.js";

// 3D crash-hotspot view: the same data as the 2D map, drawn as a city model.
// Column height = reported injury crashes at that junction or road section in
// the record window; colour = fixed forecast band for the chosen time band.
// Routes are glowing ribbons and a car drives the selected one. Loaded only
// when the 3D tab is opened (three.js is a separate chunk).

const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const mid = (pts) => {
  if (pts.length === 1) return pts[0];
  const seg = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]));
  const half = seg.reduce((a, b) => a + b, 0) / 2;
  let acc = 0;
  for (let i = 0; i < seg.length; i++) {
    if (acc + seg[i] >= half) return lerp(pts[i], pts[i + 1], seg[i] ? (half - acc) / seg[i] : 0);
    acc += seg[i];
  }
  return pts[pts.length - 1];
};

function sectionGeometry(network) {
  const real = network.dataset.kind !== "fictional";
  if (real) return network.sites.filter((s) => s.kind === "section" && s.geometry).map((s) => ({ id: s.id, pts: s.geometry }));
  const { nodes } = network;
  return network.edges.flatMap((e) =>
    e.sections.map((sid, i) => ({ id: sid, pts: [lerp(nodes[e.from], nodes[e.to], i * 0.5), lerp(nodes[e.from], nodes[e.to], i * 0.5 + 0.5)] })),
  );
}

export default function Hotspot3D({ network, layer, result, selected, onOpenSite }) {
  const mount = useRef(null);
  const [hover, setHover] = useState(null);
  const real = network.dataset.kind !== "fictional";
  const openRef = useRef(onOpenSite);
  openRef.current = onOpenSite;

  useEffect(() => {
    const el = mount.current;
    if (!el) return undefined;
    const W = () => el.clientWidth;
    const H = () => el.clientHeight;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    // ── scene
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(W(), H());
    el.appendChild(renderer.domElement);
    const bg = new THREE.Color("#071427");
    const scene = new THREE.Scene();
    scene.background = bg;
    scene.fog = new THREE.Fog(bg, 60, 220);
    scene.add(new THREE.HemisphereLight("#cfe9ff", "#0b1c35", 1.1));
    const sun = new THREE.DirectionalLight("#ffffff", 1.4);
    sun.position.set(-40, 80, 30);
    scene.add(sun);

    // ── focus on the routes on screen (real data) or the whole network
    const routes = result?.routes || [];
    const pts = routes.length ? routes.flatMap((r) => r.line) : Object.values(network.nodes);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 20);
    const S = 80 / span; // world units per map unit
    const P = (p, y = 0) => new THREE.Vector3((p[0] - cx) * S, y, (p[1] - cy) * S);

    // ground
    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(160, 64),
      new THREE.MeshStandardMaterial({ color: "#0B1C35", roughness: 1 }),
    );
    ground.rotation.x = -Math.PI / 2;
    scene.add(ground);
    const grid = new THREE.GridHelper(320, 64, "#16365e", "#10284a");
    grid.position.y = 0.01;
    scene.add(grid);

    // roads coloured by band
    const sections = sectionGeometry(network);
    const roadPos = [];
    const roadCol = [];
    const col = new THREE.Color();
    for (const s of sections) {
      const band = layer?.sites?.[s.id]?.band || "green";
      col.set(BAND_COLOURS[band]).multiplyScalar(band === "green" ? 0.45 : 1);
      for (let i = 0; i < s.pts.length - 1; i++) {
        const a = P(s.pts[i], 0.05);
        const b = P(s.pts[i + 1], 0.05);
        roadPos.push(a.x, a.y, a.z, b.x, b.y, b.z);
        roadCol.push(col.r, col.g, col.b, col.r, col.g, col.b);
      }
    }
    const roadGeo = new THREE.BufferGeometry();
    roadGeo.setAttribute("position", new THREE.Float32BufferAttribute(roadPos, 3));
    roadGeo.setAttribute("color", new THREE.Float32BufferAttribute(roadCol, 3));
    scene.add(new THREE.LineSegments(roadGeo, new THREE.LineBasicMaterial({ vertexColors: true })));

    // crash columns
    const counts = {};
    const { start, end } = network.dataset.history_period || {};
    for (const h of network.history || []) {
      if (start && (h.date < start || h.date > end)) continue;
      counts[h.site_id] = (counts[h.site_id] || 0) + 1;
    }
    const siteById = Object.fromEntries(network.sites.map((s) => [s.id, s]));
    const placed = Object.entries(counts)
      .map(([id, n]) => {
        const s = siteById[id];
        if (!s) return null;
        const at = s.kind === "junction" ? network.nodes[s.node] : s.geometry ? mid(s.geometry) : null;
        return at ? { id, n, at, s } : null;
      })
      .filter(Boolean);
    const maxN = Math.max(1, ...placed.map((c) => c.n));
    const colW = real ? 0.9 : 2.4;
    const colGeo = new THREE.BoxGeometry(colW, 1, colW);
    colGeo.translate(0, 0.5, 0);
    const colMat = new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.1, emissiveIntensity: 0.25 });
    const columns = new THREE.InstancedMesh(colGeo, colMat, Math.max(1, placed.length));
    const m = new THREE.Matrix4();
    const heightOf = (n) => 1.2 + (n / maxN) * 24;
    // on real data, sites the shown routes pass through stay bright; the rest of the city is dimmed
    const onRoute = new Set(routes.flatMap((r) => (r.sites || []).map((x) => x.id)));
    placed.forEach((c, i) => {
      const p = P(c.at);
      m.makeScale(1, heightOf(c.n), 1);
      m.setPosition(p.x, 0, p.z);
      columns.setMatrixAt(i, m);
      const band = layer?.sites?.[c.id]?.band || "green";
      col.set(BAND_COLOURS[band]);
      if (real && onRoute.size && !onRoute.has(c.id)) col.multiplyScalar(0.12);
      columns.setColorAt(i, col);
    });
    columns.count = placed.length;
    scene.add(columns);

    // routes as glowing ribbons, selected one on top
    const ribbons = [];
    routes.forEach((r) => {
      const on = r.id === selected;
      const path = new THREE.CurvePath();
      const v = r.line.map((p) => P(p, on ? 0.6 : 0.35));
      for (let i = 0; i < v.length - 1; i++) if (v[i].distanceTo(v[i + 1]) > 1e-3) path.add(new THREE.LineCurve3(v[i], v[i + 1]));
      if (!path.curves.length) return;
      const tube = new THREE.Mesh(
        new THREE.TubeGeometry(path, Math.min(1200, path.curves.length * 4), on ? 0.45 : 0.25, 8, false),
        new THREE.MeshStandardMaterial({
          color: ROUTE_COLOURS[r.id] || "#ffffff", emissive: ROUTE_COLOURS[r.id] || "#ffffff",
          emissiveIntensity: on ? 0.9 : 0.35, transparent: !on, opacity: on ? 1 : 0.45,
        }),
      );
      scene.add(tube);
      ribbons.push(tube);
    });

    // a car driving the selected route
    const sel = routes.find((r) => r.id === selected);
    const carPath = sel ? sel.line.map((p) => P(p, 0.9)) : [];
    const carLen = [0];
    for (let i = 1; i < carPath.length; i++) carLen.push(carLen[i - 1] + carPath[i].distanceTo(carPath[i - 1]));
    const car = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.7, 0.9), new THREE.MeshStandardMaterial({ color: "#ffffff", emissive: "#7dd3fc", emissiveIntensity: 0.8 }));
    body.position.y = 0.35;
    car.add(body);
    const glow = new THREE.PointLight("#7dd3fc", 30, 18);
    glow.position.y = 2;
    car.add(glow);
    if (carPath.length > 1) scene.add(car);

    // camera + controls
    const camera = new THREE.PerspectiveCamera(45, W() / H(), 0.1, 1000);
    camera.position.set(-55, 62, 75);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.maxPolarAngle = Math.PI / 2.15;
    controls.minDistance = 20;
    controls.maxDistance = 220;
    controls.autoRotate = !reduced;
    controls.autoRotateSpeed = 0.5;
    controls.target.set(0, 0, 0);

    // hover + click on columns
    const ray = new THREE.Raycaster();
    const mouse = new THREE.Vector2();
    const pick = (ev) => {
      const r = renderer.domElement.getBoundingClientRect();
      mouse.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(mouse, camera);
      const hit = ray.intersectObject(columns)[0];
      return hit ? { c: placed[hit.instanceId], x: ev.clientX - r.left, y: ev.clientY - r.top } : null;
    };
    const onMove = (ev) => {
      const h = pick(ev);
      setHover(h ? { name: h.c.s.name, n: h.c.n, band: layer?.sites?.[h.c.id]?.label, x: h.x, y: h.y } : null);
      renderer.domElement.style.cursor = h ? "pointer" : "grab";
    };
    let down = null;
    const onDown = (ev) => (down = [ev.clientX, ev.clientY]);
    const onUp = (ev) => {
      if (down && Math.hypot(ev.clientX - down[0], ev.clientY - down[1]) < 5) {
        const h = pick(ev);
        if (h) openRef.current(h.c.id);
      }
      down = null;
    };
    renderer.domElement.addEventListener("pointermove", onMove);
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointerup", onUp);
    renderer.domElement.addEventListener("pointerleave", () => setHover(null));

    const ro = new ResizeObserver(() => {
      renderer.setSize(W(), H());
      camera.aspect = W() / H();
      camera.updateProjectionMatrix();
    });
    ro.observe(el);

    // animate
    let raf = 0;
    let t0 = performance.now();
    const speed = carLen.length > 1 ? carLen[carLen.length - 1] / 9 : 0; // one lap in ~9 s
    const tick = (now) => {
      raf = requestAnimationFrame(tick);
      controls.update();
      if (carPath.length > 1 && !reduced) {
        const d = (((now - t0) / 1000) * speed) % carLen[carLen.length - 1];
        let i = 1;
        while (i < carLen.length - 1 && carLen[i] < d) i++;
        const a = carPath[i - 1];
        const b = carPath[i];
        const f = (d - carLen[i - 1]) / Math.max(1e-6, carLen[i] - carLen[i - 1]);
        car.position.lerpVectors(a, b, f);
        car.lookAt(b.x, car.position.y, b.z);
        car.rotateY(-Math.PI / 2);
      } else if (carPath.length > 1) {
        car.position.copy(carPath[0]);
      }
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(tick);
    el.dataset.ready = "1";

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.dispose();
      scene.traverse((o) => {
        o.geometry?.dispose?.();
        if (o.material) [].concat(o.material).forEach((mm) => mm.dispose());
      });
      renderer.dispose();
      renderer.domElement.remove();
      t0 = 0;
    };
  }, [network, layer, result, selected]);

  return (
    <div className="rp-3d" ref={mount} role="img"
      aria-label="3D view: column height is the number of reported crashes at each site; the selected route is highlighted. The text list has the same data.">
      <span className="rp-demo-badge" data-real={real ? "1" : "0"}>{real ? "Real data · 3D" : "Fictional demo · 3D"}</span>
      <div className="rp-3d-key">
        Column height = reported injury crashes{real ? ` (${network.dataset.history_period.start.slice(0, 4)}–${network.dataset.history_period.end.slice(0, 4)})` : " (fictional)"}.
        Colour = forecast band. Drag to orbit, scroll to zoom, click a column for its evidence.
      </div>
      {hover && (
        <div className="rp-3d-tip" style={{ left: hover.x + 12, top: hover.y + 12 }}>
          <b>{hover.name}</b>
          <span>{hover.n} reported {hover.n === 1 ? "crash" : "crashes"} · {hover.band || "?"}</span>
        </div>
      )}
    </div>
  );
}
