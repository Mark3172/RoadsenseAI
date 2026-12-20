import React, { useEffect, useRef } from "react";
import * as THREE from "three";

// Interactive 3D driver-assist scene for the Home page: a winding road with
// traced lane lines, the car's own lane, tracked vehicles with 3D boxes and
// ID/distance tags, potholes and a sensor sweep. Drag to look around.
// Everything is generated in code (no model files).

const LANE_W = 3.6;
const ROAD_W = LANE_W * 3;
const COLORS = {
  bg: 0x071427,
  road: 0x16263f,
  shoulder: 0x0d1a2e,
  lane: 0xe6f3ff,
  edge: 0x7dd3fc,
  ego: 0x38bdf8,
  safe: 0x34d399,
  warn: 0xffb020,
  crit: 0xff4d4f,
};

function makeCurve() {
  const pts = [];
  for (let i = 0; i <= 24; i += 1) {
    const z = -i * 40;
    const x = Math.sin(i * 0.55) * 14 + Math.sin(i * 0.17) * 22;
    pts.push(new THREE.Vector3(x, 0, z));
  }
  return new THREE.CatmullRomCurve3(pts, false, "catmullrom", 0.5);
}

// Point on the road `along` metres from the start, `side` metres to the right.
function roadPose(curve, length, along, side = 0) {
  const u = THREE.MathUtils.clamp(along / length, 0, 1);
  const p = curve.getPointAt(u);
  const t = curve.getTangentAt(u);
  const right = new THREE.Vector3(-t.z, 0, t.x).normalize();
  return { pos: p.clone().addScaledVector(right, side), tangent: t, right };
}

function ribbon(curve, length, left, right, y, segments, material) {
  const pos = [];
  const idx = [];
  for (let i = 0; i <= segments; i += 1) {
    const a = (i / segments) * length;
    const l = roadPose(curve, length, a, left).pos;
    const r = roadPose(curve, length, a, right).pos;
    pos.push(l.x, y, l.z, r.x, y, r.z);
    if (i < segments) {
      const k = i * 2;
      idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return new THREE.Mesh(g, material);
}

function tagTexture(text, color) {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 64;
  const g = c.getContext("2d");
  g.fillStyle = "rgba(7,20,39,0.88)";
  g.strokeStyle = color;
  g.lineWidth = 4;
  const r = 16;
  g.beginPath();
  g.roundRect(4, 6, 248, 52, r);
  g.fill();
  g.stroke();
  g.fillStyle = "#EAF4FF";
  g.font = "600 28px 'JetBrains Mono Variable', monospace";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(text, 128, 33);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeCar(color, size = [1.9, 1.45, 4.4]) {
  const [w, h, l] = size;
  const car = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color, metalness: 0.3, roughness: 0.45, emissive: color, emissiveIntensity: 0.12 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x0b1a2e, metalness: 0.6, roughness: 0.2 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(w, h * 0.5, l), paint);
  body.position.y = h * 0.35;
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(w * 0.86, h * 0.42, l * 0.52), glass);
  cabin.position.set(0, h * 0.78, -l * 0.04);
  const tail = new THREE.Mesh(
    new THREE.BoxGeometry(w * 0.9, 0.12, 0.05),
    new THREE.MeshBasicMaterial({ color: 0xff3b3b }),
  );
  tail.position.set(0, h * 0.45, l / 2 + 0.01);
  const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.28, 14);
  const wheelMat = new THREE.MeshStandardMaterial({ color: 0x05080f, roughness: 0.8 });
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const wheel = new THREE.Mesh(wheelGeo, wheelMat);
    wheel.rotation.z = Math.PI / 2;
    wheel.position.set(x * (w / 2), 0.36, z * (l / 2 - 0.8));
    car.add(wheel);
  }
  car.add(body, cabin, tail);
  return car;
}

export default function Scene3D({ className = "" }) {
  const mount = useRef(null);

  useEffect(() => {
    const el = mount.current;
    if (!el) return undefined;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog(COLORS.bg, 40, 190);
    const camera = new THREE.PerspectiveCamera(48, 1, 0.1, 400);

    scene.add(new THREE.HemisphereLight(0x9fd8ff, 0x061020, 0.9));
    const sun = new THREE.DirectionalLight(0xffffff, 1.1);
    sun.position.set(30, 60, 20);
    scene.add(sun);

    const curve = makeCurve();
    const length = curve.getLength();
    const disposables = [];
    const track = (o) => { disposables.push(o); return o; };

    // Ground grid and road surfaces.
    const grid = new THREE.GridHelper(900, 180, 0x16325a, 0x0d2242);
    grid.position.set(0, -0.02, -440);
    grid.material.transparent = true;
    grid.material.opacity = 0.55;
    scene.add(grid);
    const SEG = 360;
    scene.add(ribbon(curve, length, -ROAD_W / 2 - 2.2, ROAD_W / 2 + 2.2, 0, SEG,
      track(new THREE.MeshStandardMaterial({ color: COLORS.shoulder, roughness: 1 }))));
    scene.add(ribbon(curve, length, -ROAD_W / 2, ROAD_W / 2, 0.01, SEG,
      track(new THREE.MeshStandardMaterial({ color: COLORS.road, roughness: 0.9 }))));
    // The car's own lane, tinted.
    const egoLane = ribbon(curve, length, -LANE_W / 2 + 0.15, LANE_W / 2 - 0.15, 0.02, SEG,
      track(new THREE.MeshBasicMaterial({ color: COLORS.ego, transparent: true, opacity: 0.12 })));
    scene.add(egoLane);

    // Lane markings: solid glowing edges, dashed lane dividers.
    for (const side of [-ROAD_W / 2 + 0.15, ROAD_W / 2 - 0.15]) {
      scene.add(ribbon(curve, length, side - 0.09, side + 0.09, 0.03, SEG,
        track(new THREE.MeshBasicMaterial({ color: COLORS.edge }))));
    }
    const dashGeo = track(new THREE.BoxGeometry(0.16, 0.02, 3));
    const dashMat = track(new THREE.MeshBasicMaterial({ color: COLORS.lane }));
    const egoLineMat = track(new THREE.MeshBasicMaterial({ color: COLORS.safe }));
    const dashCount = Math.floor(length / 9);
    for (const side of [-LANE_W / 2, LANE_W / 2]) {
      const dashes = new THREE.InstancedMesh(dashGeo, side ? egoLineMat : dashMat, dashCount);
      const m = new THREE.Matrix4();
      for (let i = 0; i < dashCount; i += 1) {
        const { pos, tangent } = roadPose(curve, length, i * 9 + 2, side);
        m.makeRotationY(Math.atan2(tangent.x, tangent.z));
        m.setPosition(pos.x, 0.035, pos.z);
        dashes.setMatrixAt(i, m);
      }
      scene.add(dashes);
    }

    // Roadside trees for depth.
    const treeGeo = track(new THREE.ConeGeometry(1.6, 5, 6));
    const treeMat = track(new THREE.MeshStandardMaterial({ color: 0x14514f, roughness: 1 }));
    const trees = new THREE.InstancedMesh(treeGeo, treeMat, 160);
    const tm = new THREE.Matrix4();
    for (let i = 0; i < 160; i += 1) {
      const side = (i % 2 ? 1 : -1) * (ROAD_W / 2 + 6 + ((i * 37) % 9));
      const { pos } = roadPose(curve, length, (i / 160) * length, side);
      const s = 0.7 + ((i * 13) % 7) / 10;
      tm.makeScale(s, s, s);
      tm.setPosition(pos.x, 2.5 * s, pos.z);
      trees.setMatrixAt(i, tm);
    }
    scene.add(trees);

    // Ego car with a sensor fan.
    const ego = makeCar(0x38bdf8);
    scene.add(ego);
    const fan = new THREE.Mesh(
      new THREE.CircleGeometry(38, 48, Math.PI / 2 - 0.42, 0.84),
      new THREE.MeshBasicMaterial({ color: COLORS.ego, transparent: true, opacity: 0.08, side: THREE.DoubleSide, depthWrite: false }),
    );
    fan.rotation.x = -Math.PI / 2;
    fan.position.y = 0.05;
    ego.add(fan);
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.96, 1, 64),
      new THREE.MeshBasicMaterial({ color: COLORS.ego, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.06;
    ego.add(ring);

    // Other road users: [lane offset, start ahead (m), speed vs ego (m/s), colour, size]
    const actors = [
      [0, 22, -1.2, 0xe2e8f0],
      [LANE_W, 12, 1.4, 0x64748b],
      [-LANE_W, 34, 0.6, 0xdc2626, [2.4, 2.6, 9]],
      [LANE_W, 50, -0.4, 0x14b8a6],
      [0, 70, -0.8, 0xf59e0b],
      [-LANE_W, 95, 1.0, 0x94a3b8],
    ].map(([side, ahead, rel, color, size], i) => {
      const car = makeCar(color, size);
      const dims = size || [1.9, 1.45, 4.4];
      const box = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(dims[0] + 0.3, dims[1] + 0.3, dims[2] + 0.3)),
        new THREE.LineBasicMaterial({ color: COLORS.safe }),
      );
      box.position.y = (dims[1] + 0.3) / 2;
      car.add(box);
      const tag = new THREE.Sprite(new THREE.SpriteMaterial({ map: tagTexture("", "#34D399"), depthTest: false, sizeAttenuation: false }));
      tag.scale.set(0.15, 0.0375, 1);
      tag.position.y = dims[1] + 1.4;
      car.add(tag);
      scene.add(car);
      return { car, box, tag, side, ahead, rel, id: i + 2, text: "" };
    });

    // Potholes: dark patches with a pulsing red ring and a diamond marker.
    const holes = [[-0.6, 70], [LANE_W + 0.4, 150], [0.8, 210], [-LANE_W, 260]].map(([side, at]) => {
      const g = new THREE.Group();
      const patch = new THREE.Mesh(new THREE.CircleGeometry(0.9, 20),
        new THREE.MeshBasicMaterial({ color: 0x03070d }));
      patch.scale.set(1.3, 1, 0.8);
      patch.rotation.x = -Math.PI / 2;
      patch.position.y = 0.04;
      const pr = new THREE.Mesh(new THREE.RingGeometry(1.2, 1.35, 40),
        new THREE.MeshBasicMaterial({ color: COLORS.crit, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false }));
      pr.rotation.x = -Math.PI / 2;
      pr.position.y = 0.05;
      const marker = new THREE.Mesh(new THREE.OctahedronGeometry(0.35),
        new THREE.MeshBasicMaterial({ color: COLORS.crit }));
      marker.position.y = 1.2;
      g.add(patch, pr, marker);
      const { pos } = roadPose(curve, length, at, side);
      g.position.copy(pos);
      scene.add(g);
      return { g, pr, marker, at };
    });

    // Camera orbit offset controlled by drag.
    let yaw = 0.25;
    let pitch = 0.26;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    const onDown = (e) => { dragging = true; lastX = e.clientX; lastY = e.clientY; el.setPointerCapture?.(e.pointerId); };
    const onMove = (e) => {
      if (!dragging) return;
      yaw -= (e.clientX - lastX) * 0.006;
      pitch = THREE.MathUtils.clamp(pitch + (e.clientY - lastY) * 0.004, 0.12, 1.1);
      lastX = e.clientX;
      lastY = e.clientY;
    };
    const onUp = () => { dragging = false; };
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);

    const resize = () => {
      const w = el.clientWidth || 1;
      const h = el.clientHeight || 1;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();

    let visible = true;
    const io = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; });
    io.observe(el);

    const SPEED = 13; // m/s
    const loopLen = length - 180;
    let s = 0;
    let last = performance.now();
    let raf = 0;
    const camPos = new THREE.Vector3();
    const look = new THREE.Vector3();

    const frame = (now) => {
      raf = requestAnimationFrame(frame);
      if (!visible || document.hidden) { last = now; return; }
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (!reduced) {
        s = (s + SPEED * dt) % loopLen;
        if (!dragging) yaw += dt * 0.04;
      }
      const t = now / 1000;

      const egoPose = roadPose(curve, length, s + 10, 0);
      ego.position.copy(egoPose.pos);
      ego.rotation.y = Math.atan2(egoPose.tangent.x, egoPose.tangent.z) + Math.PI;
      fan.material.opacity = 0.06 + 0.04 * (0.5 + 0.5 * Math.sin(t * 2.2));
      const rs = 2 + ((t * 18) % 34);
      ring.scale.set(rs, rs, rs);
      ring.material.opacity = 0.22 * (1 - rs / 36);

      for (const a of actors) {
        a.ahead += a.rel * dt;
        if (a.ahead < 15) a.rel = Math.abs(a.rel) + 0.3;
        if (a.ahead > 110) a.ahead = 10 + Math.random() * 10;
        const pose = roadPose(curve, length, s + 10 + a.ahead, a.side);
        a.car.position.copy(pose.pos);
        a.car.rotation.y = Math.atan2(pose.tangent.x, pose.tangent.z) + Math.PI;
        const d = Math.round(a.ahead - 4.4);
        const inLane = a.side === 0;
        const level = inLane && d < 18 ? "crit" : inLane && d < 32 ? "warn" : "safe";
        const color = COLORS[level];
        a.box.material.color.setHex(color);
        const text = `#${a.id} · ${d} m`;
        if (text !== a.text) {
          a.text = text;
          a.tag.material.map.dispose();
          a.tag.material.map = tagTexture(text, `#${color.toString(16).padStart(6, "0")}`);
          a.tag.material.needsUpdate = true;
        }
      }
      for (const h of holes) {
        const k = 1 + 0.25 * Math.sin(t * 4 + h.at);
        h.pr.scale.set(k, k, k);
        h.marker.rotation.y = t * 2;
        h.marker.position.y = 1.2 + 0.15 * Math.sin(t * 3 + h.at);
        h.g.visible = h.at > s + 14 && h.at < s + 170;
      }

      // Chase camera orbiting the ego car.
      const dist = 13;
      const back = egoPose.tangent.clone().multiplyScalar(-1);
      const base = Math.atan2(back.x, back.z);
      camPos.set(
        Math.sin(base + yaw) * Math.cos(pitch) * dist,
        Math.sin(pitch) * dist + 1.5,
        Math.cos(base + yaw) * Math.cos(pitch) * dist,
      ).add(ego.position);
      camera.position.lerp(camPos, reduced ? 1 : 0.12);
      look.copy(roadPose(curve, length, s + 26, 0).pos).setY(1);
      camera.lookAt(look);
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      scene.traverse((o) => {
        o.geometry?.dispose?.();
        const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
        mats.forEach((m) => { m.map?.dispose?.(); m.dispose?.(); });
      });
      disposables.forEach((d) => d.dispose?.());
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  return <div ref={mount} className={`rs-scene3d ${className}`} aria-label="3D driver-assist scene. Drag to look around." role="img" />;
}
