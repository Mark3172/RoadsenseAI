import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import { Sky } from "three/examples/jsm/objects/Sky.js";

// Interactive 3D driver-assist scene for the Home page. A late-afternoon
// country highway (physical sky, soft shadows, asphalt and grass textures,
// sculpted cars with reflective paint) with the driver-assist layer drawn on
// top: the car's own lane, traced lane lines, tracked vehicles with 3D boxes
// and ID/distance tags, and flagged potholes. Drag to look around.
// Everything is generated in code (no model or image files).

const LANE_W = 3.6;
const ROAD_W = LANE_W * 3;
const COLORS = {
  ego: 0x38bdf8,
  safe: 0x34d399,
  warn: 0xffb020,
  crit: 0xff4d4f,
};
const HAZE = 0xc9d6e3;

// Seeded random so the scene looks the same on every visit.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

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

// A flat strip following the road between two lateral offsets. UVs: u across
// the strip, v along it in units of `vScale` metres.
function ribbon(curve, length, left, right, y, segments, material, vScale = 10) {
  const pos = [];
  const uv = [];
  const idx = [];
  for (let i = 0; i <= segments; i += 1) {
    const a = (i / segments) * length;
    const l = roadPose(curve, length, a, left).pos;
    const r = roadPose(curve, length, a, right).pos;
    pos.push(l.x, y, l.z, r.x, y, r.z);
    uv.push(0, a / vScale, 1, a / vScale);
    if (i < segments) {
      const k = i * 2;
      idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, material);
  mesh.receiveShadow = true;
  return mesh;
}

function canvasTexture(size, draw, repeat = [1, 1], srgb = true) {
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const g = c.getContext("2d");
  if (g) draw(g, size); // some browsers without graphics acceleration return no 2D context
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat[0], repeat[1]);
  tex.anisotropy = 8;
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function speckle(g, size, base, spots, rand) {
  g.fillStyle = base;
  g.fillRect(0, 0, size, size);
  for (const [count, colors, maxR] of spots) {
    for (let i = 0; i < count; i += 1) {
      g.fillStyle = colors[Math.floor(rand() * colors.length)];
      const r = rand() * maxR + 0.4;
      g.fillRect(rand() * size, rand() * size, r, r);
    }
  }
}

function asphaltTexture() {
  const rand = rng(7);
  return canvasTexture(512, (g, s) => {
    speckle(g, s, "#3a3d42", [
      [26000, ["#2c2f33", "#45484d", "#34373b", "#4d5055"], 1.6],
      [900, ["#5b5e63", "#232528"], 2.4],
    ], rand);
    // Darker, polished wheel paths in each lane (u runs across the road).
    for (let lane = 0; lane < 3; lane += 1) {
      for (const off of [0.27, 0.73]) {
        const x = ((lane + off) / 3) * s;
        const grad = g.createLinearGradient(x - 22, 0, x + 22, 0);
        grad.addColorStop(0, "rgba(20,22,25,0)");
        grad.addColorStop(0.5, "rgba(20,22,25,0.35)");
        grad.addColorStop(1, "rgba(20,22,25,0)");
        g.fillStyle = grad;
        g.fillRect(x - 22, 0, 44, s);
      }
    }
    // A few sealed cracks.
    g.strokeStyle = "rgba(15,16,18,0.55)";
    g.lineWidth = 1.4;
    for (let i = 0; i < 7; i += 1) {
      let x = rand() * s;
      let y = rand() * s;
      g.beginPath();
      g.moveTo(x, y);
      for (let k = 0; k < 8; k += 1) {
        x += (rand() - 0.5) * 26;
        y += rand() * 18;
        g.lineTo(x, y);
      }
      g.stroke();
    }
  }, [1, 1]);
}

function grassTexture() {
  const rand = rng(11);
  return canvasTexture(512, (g, s) => {
    speckle(g, s, "#56703a", [
      [30000, ["#4b6532", "#61803f", "#6f8b46", "#435a2c", "#7a8f4a"], 2.2],
      [1500, ["#8a8a52", "#3b4d27"], 3.5],
    ], rand);
    for (let i = 0; i < 40; i += 1) {
      const grad = g.createRadialGradient(0, 0, 0, 0, 0, 60);
      grad.addColorStop(0, rand() > 0.5 ? "rgba(120,130,70,0.25)" : "rgba(40,60,25,0.25)");
      grad.addColorStop(1, "rgba(0,0,0,0)");
      g.save();
      g.translate(rand() * s, rand() * s);
      g.fillStyle = grad;
      g.fillRect(-60, -60, 120, 120);
      g.restore();
    }
  }, [160, 160]);
}

function gravelTexture() {
  const rand = rng(23);
  return canvasTexture(256, (g, s) => {
    speckle(g, s, "#7a7266", [[9000, ["#6a635a", "#8b8377", "#5d564e", "#9a9285"], 2.2]], rand);
  }, [1, 1]);
}

function potholeTexture() {
  const rand = rng(31);
  return canvasTexture(256, (g, s) => {
    g.clearRect(0, 0, s, s);
    g.save();
    g.translate(s / 2, s / 2);
    g.beginPath();
    for (let i = 0; i <= 24; i += 1) {
      const a = (i / 24) * Math.PI * 2;
      const r = 92 + (rand() - 0.5) * 34;
      g[i ? "lineTo" : "moveTo"](Math.cos(a) * r, Math.sin(a) * r);
    }
    g.closePath();
    const grad = g.createRadialGradient(0, 0, 10, 0, 0, 110);
    grad.addColorStop(0, "#0b0c0e");
    grad.addColorStop(0.7, "#1a1b1e");
    grad.addColorStop(1, "#2b2d31");
    g.fillStyle = grad;
    g.fill();
    g.strokeStyle = "rgba(90,92,96,0.8)";
    g.lineWidth = 5;
    g.stroke();
    g.restore();
    for (let i = 0; i < 400; i += 1) {
      g.fillStyle = rand() > 0.5 ? "rgba(70,70,72,0.7)" : "rgba(5,5,6,0.6)";
      const a = rand() * Math.PI * 2;
      const r = rand() * 90;
      g.fillRect(s / 2 + Math.cos(a) * r, s / 2 + Math.sin(a) * r, 2.5, 2.5);
    }
  }, [1, 1]);
}

function tagTexture(text, color) {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 64;
  const g = c.getContext("2d");
  if (!g) return new THREE.CanvasTexture(c);
  g.fillStyle = "rgba(7,20,39,0.86)";
  g.strokeStyle = color;
  g.lineWidth = 4;
  g.beginPath();
  g.roundRect(4, 6, 248, 52, 16);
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

// Shared car parts, built once.
function carKit() {
  const tire = new THREE.CylinderGeometry(0.34, 0.34, 0.24, 24);
  tire.rotateZ(Math.PI / 2);
  const rim = new THREE.CylinderGeometry(0.22, 0.22, 0.25, 16);
  rim.rotateZ(Math.PI / 2);
  return {
    tire,
    rim,
    tireMat: new THREE.MeshStandardMaterial({ color: 0x111214, roughness: 0.92 }),
    rimMat: new THREE.MeshStandardMaterial({ color: 0xb8bec6, metalness: 1, roughness: 0.28 }),
    glass: new THREE.MeshPhysicalMaterial({ color: 0x0c1118, metalness: 0.2, roughness: 0.05, clearcoat: 1, envMapIntensity: 1.4 }),
    trim: new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.6 }),
    head: new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff4d6, emissiveIntensity: 1.6 }),
    tail: new THREE.MeshStandardMaterial({ color: 0x6b0000, emissive: 0xff1a1a, emissiveIntensity: 1.2 }),
  };
}

function extrudeSide(shape, width, bevel) {
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: width - bevel * 2,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel * 0.8,
    bevelSegments: 4,
    curveSegments: 10,
  });
  g.translate(0, 0, -(width - bevel * 2) / 2);
  g.rotateY(-Math.PI / 2); // shape x (length) -> -z, so the nose points to local -z
  return g;
}

// A sedan/SUV/truck with a sculpted side profile. The nose points to local -z.
function makeVehicle(kit, color, kind = "sedan") {
  const car = new THREE.Group();
  const paint = new THREE.MeshPhysicalMaterial({
    color, metalness: 0.55, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.08,
  });
  const dims = {
    sedan: { l: 4.6, w: 1.84, h: 1.45, belt: 0.92, hood: 0.3, cabin: [0.31, 0.78] },
    suv: { l: 4.8, w: 1.95, h: 1.72, belt: 1.05, hood: 0.24, cabin: [0.28, 0.95] },
    truck: { l: 9.2, w: 2.45, h: 3.3, belt: 1.5, hood: 0, cabin: [0, 0.22] },
  }[kind];
  const { l, w, h, belt } = dims;
  const x0 = -l / 2;
  const x1 = l / 2;

  if (kind === "truck") {
    const cab = new THREE.Mesh(new THREE.BoxGeometry(w, 2.5, 2.1), paint);
    cab.position.set(0, 1.55, x0 + 1.05);
    const wind = new THREE.Mesh(new THREE.BoxGeometry(w * 0.9, 0.9, 0.05), kit.glass);
    wind.position.set(0, 2.15, x0 - 0.01);
    const box = new THREE.Mesh(new THREE.BoxGeometry(w, h - 0.4, l - 2.4),
      new THREE.MeshStandardMaterial({ color: 0xe7e9ec, roughness: 0.55, metalness: 0.1 }));
    box.position.set(0, (h - 0.4) / 2 + 0.5, x0 + 2.3 + (l - 2.4) / 2);
    const chassis = new THREE.Mesh(new THREE.BoxGeometry(w * 0.8, 0.3, l - 0.2), kit.trim);
    chassis.position.set(0, 0.5, 0);
    for (const m of [cab, wind, box, chassis]) { m.castShadow = true; car.add(m); }
  } else {
    const body = new THREE.Shape();
    body.moveTo(x0 + 0.15, 0.28);
    body.lineTo(x0 + 0.02, 0.45);
    body.quadraticCurveTo(x0 - 0.03, belt - 0.12, x0 + 0.3, belt - 0.06);
    body.lineTo(x0 + l * dims.hood, belt);
    body.lineTo(x1 - 0.35, belt + 0.02);
    body.quadraticCurveTo(x1 + 0.02, belt, x1, belt - 0.25);
    body.lineTo(x1 - 0.02, 0.42);
    body.lineTo(x1 - 0.18, 0.28);
    body.closePath();
    const bodyMesh = new THREE.Mesh(extrudeSide(body, w, 0.12), paint);

    const [c0, c1] = dims.cabin;
    const roof = h - 0.04;
    const cabin = new THREE.Shape();
    cabin.moveTo(x0 + l * c0, belt - 0.02);
    cabin.quadraticCurveTo(x0 + l * (c0 + 0.1), roof - 0.05, x0 + l * (c0 + 0.17), roof);
    cabin.lineTo(x0 + l * (c1 - 0.08), roof);
    cabin.quadraticCurveTo(x0 + l * c1, roof - 0.02, x0 + l * (c1 + 0.06), belt - 0.02);
    cabin.closePath();
    const glassMesh = new THREE.Mesh(extrudeSide(cabin, w * 0.86, 0.1), kit.glass);
    const roofMesh = new THREE.Mesh(new THREE.BoxGeometry(w * 0.8, 0.05, l * (c1 - c0 - 0.24)), paint);
    roofMesh.position.set(0, roof + 0.07, x0 + l * ((c0 + c1) / 2 - 0.02));
    const sill = new THREE.Mesh(new THREE.BoxGeometry(w + 0.02, 0.12, l * 0.62), kit.trim);
    sill.position.y = 0.32;
    for (const m of [bodyMesh, glassMesh, roofMesh, sill]) { m.castShadow = true; car.add(m); }
  }

  // Lights: headlights at the nose (-z), tail lights at the back (+z).
  const lampY = kind === "truck" ? 0.9 : belt - 0.2;
  for (const s of [-1, 1]) {
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.1, 0.05), kit.head);
    hl.position.set(s * (w / 2 - 0.3), lampY, x0 - 0.02);
    const tl = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.12, 0.05), kit.tail);
    tl.position.set(s * (w / 2 - 0.28), kind === "truck" ? 0.95 : belt - 0.12, x1 + 0.02);
    car.add(hl, tl);
  }

  const axle = kind === "truck" ? [x0 + 1.2, x1 - 1.6, x1 - 0.5] : [x0 + 0.95, x1 - 0.9];
  const r = kind === "truck" ? 1.45 : 1;
  for (const z of axle) {
    for (const s of [-1, 1]) {
      const t = new THREE.Mesh(kit.tire, kit.tireMat);
      t.scale.setScalar(r);
      t.position.set(s * (w / 2 - 0.12), 0.34 * r, z);
      t.castShadow = true;
      const rm = new THREE.Mesh(kit.rim, kit.rimMat);
      rm.scale.setScalar(r);
      rm.position.copy(t.position).x += s * 0.01;
      car.add(t, rm);
    }
  }
  car.userData.dims = [w, h, l];
  return car;
}

export default function Scene3D({ className = "" }) {
  const mount = useRef(null);

  useEffect(() => {
    const el = mount.current;
    if (!el) return undefined;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.62;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog(HAZE, 70, 420);
    scene.background = new THREE.Color(0x9fb8d0); // shows only if the sky shader cannot run
    const camera = new THREE.PerspectiveCamera(46, 1, 0.1, 1200);
    const disposables = [];
    const track = (o) => { disposables.push(o); return o; };

    // Physical sky with a low afternoon sun; it also lights the scene's
    // reflections through a pre-filtered environment map.
    const sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - 14), THREE.MathUtils.degToRad(205));
    const sky = new Sky();
    sky.scale.setScalar(1000);
    const su = sky.material.uniforms;
    su.turbidity.value = 4.5;
    su.rayleigh.value = 1.4;
    su.mieCoefficient.value = 0.004;
    su.mieDirectionalG.value = 0.82;
    su.sunPosition.value.copy(sunDir);
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new THREE.Scene();
    envScene.add(sky);
    const env = pmrem.fromScene(envScene, 0, 0.1, 2000);
    scene.environment = env.texture;
    scene.environmentIntensity = 0.85;
    scene.add(sky);
    pmrem.dispose();

    scene.add(new THREE.HemisphereLight(0xbfd9ff, 0x4a5a30, 0.55));
    const sun = new THREE.DirectionalLight(0xffe2b8, 3.2);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -45;
    sun.shadow.camera.right = 45;
    sun.shadow.camera.top = 45;
    sun.shadow.camera.bottom = -45;
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 200;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    scene.add(sun, sun.target);

    const curve = makeCurve();
    const length = curve.getLength();
    const SEG = 420;

    // Ground, shoulders and asphalt.
    const grass = track(grassTexture());
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(1600, 1600),
      track(new THREE.MeshStandardMaterial({ map: grass, roughness: 1 })));
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(0, -0.05, -450);
    ground.receiveShadow = true;
    scene.add(ground);
    const gravel = track(gravelTexture());
    scene.add(ribbon(curve, length, -ROAD_W / 2 - 1.8, ROAD_W / 2 + 1.8, 0, SEG,
      track(new THREE.MeshStandardMaterial({ map: gravel, roughness: 1 })), 3));
    const asphalt = track(asphaltTexture());
    scene.add(ribbon(curve, length, -ROAD_W / 2, ROAD_W / 2, 0.01, SEG,
      track(new THREE.MeshStandardMaterial({ map: asphalt, roughness: 0.86, metalness: 0 })), 12));

    // Painted markings: solid edge lines, dashed lane dividers.
    const paint = track(new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: 0.55 }));
    for (const side of [-ROAD_W / 2 + 0.25, ROAD_W / 2 - 0.25]) {
      scene.add(ribbon(curve, length, side - 0.08, side + 0.08, 0.02, SEG, paint));
    }
    const dashGeo = track(new THREE.BoxGeometry(0.15, 0.01, 3));
    const dashCount = Math.floor(length / 12);
    for (const side of [-LANE_W / 2, LANE_W / 2]) {
      const dashes = new THREE.InstancedMesh(dashGeo, paint, dashCount);
      const m = new THREE.Matrix4();
      for (let i = 0; i < dashCount; i += 1) {
        const { pos, tangent } = roadPose(curve, length, i * 12 + 2, side);
        m.makeRotationY(Math.atan2(tangent.x, tangent.z));
        m.setPosition(pos.x, 0.022, pos.z);
        dashes.setMatrixAt(i, m);
      }
      dashes.receiveShadow = true;
      scene.add(dashes);
    }

    // Driver-assist layer: the car's own lane and its traced lane lines.
    scene.add(ribbon(curve, length, -LANE_W / 2 + 0.2, LANE_W / 2 - 0.2, 0.03, SEG,
      track(new THREE.MeshBasicMaterial({ color: COLORS.ego, transparent: true, opacity: 0.16, depthWrite: false }))));
    const traceMat = track(new THREE.MeshBasicMaterial({ color: COLORS.ego, transparent: true, opacity: 0.85, depthWrite: false }));
    for (const side of [-LANE_W / 2, LANE_W / 2]) {
      scene.add(ribbon(curve, length, side - 0.05, side + 0.05, 0.035, SEG, traceMat));
    }

    // Roadside: guard-rail posts and rail on the right, street lights on the left.
    const rand = rng(5);
    const steel = track(new THREE.MeshStandardMaterial({ color: 0xaab2bb, metalness: 0.9, roughness: 0.35 }));
    const postGeo = track(new THREE.BoxGeometry(0.12, 0.8, 0.12));
    const railGeo = track(new THREE.BoxGeometry(0.06, 0.3, 4.05));
    const nPosts = Math.floor(length / 4);
    const posts = new THREE.InstancedMesh(postGeo, steel, nPosts);
    const rails = new THREE.InstancedMesh(railGeo, steel, nPosts);
    const m4 = new THREE.Matrix4();
    for (let i = 0; i < nPosts; i += 1) {
      const p = roadPose(curve, length, i * 4, ROAD_W / 2 + 1.4);
      const yaw = Math.atan2(p.tangent.x, p.tangent.z);
      m4.makeRotationY(yaw).setPosition(p.pos.x, 0.4, p.pos.z);
      posts.setMatrixAt(i, m4);
      const q = roadPose(curve, length, i * 4 + 2, ROAD_W / 2 + 1.33);
      m4.makeRotationY(Math.atan2(q.tangent.x, q.tangent.z)).setPosition(q.pos.x, 0.65, q.pos.z);
      rails.setMatrixAt(i, m4);
    }
    posts.castShadow = true;
    rails.castShadow = true;
    scene.add(posts, rails);

    const poleGeo = track(new THREE.CylinderGeometry(0.09, 0.12, 8, 8));
    poleGeo.translate(0, 4, 0);
    const armGeo = track(new THREE.BoxGeometry(2.2, 0.1, 0.1));
    armGeo.translate(1.1, 7.9, 0);
    const lampGeo = track(new THREE.BoxGeometry(0.6, 0.12, 0.3));
    lampGeo.translate(2.1, 7.8, 0);
    const poleMat = track(new THREE.MeshStandardMaterial({ color: 0x8c949d, metalness: 0.7, roughness: 0.45 }));
    const nPoles = Math.floor(length / 45);
    const poles = new THREE.InstancedMesh(poleGeo, poleMat, nPoles);
    const arms = new THREE.InstancedMesh(armGeo, poleMat, nPoles);
    const lamps = new THREE.InstancedMesh(lampGeo, track(new THREE.MeshStandardMaterial({ color: 0xdddddd, emissive: 0xfff1c9, emissiveIntensity: 0.5 })), nPoles);
    for (let i = 0; i < nPoles; i += 1) {
      const p = roadPose(curve, length, i * 45 + 10, -ROAD_W / 2 - 2.2);
      // Arm reaches toward the road (+right).
      m4.makeRotationY(Math.atan2(-p.right.z, p.right.x)).setPosition(p.pos.x, 0, p.pos.z);
      poles.setMatrixAt(i, m4);
      arms.setMatrixAt(i, m4);
      lamps.setMatrixAt(i, m4);
    }
    for (const o of [poles, arms]) { o.castShadow = true; scene.add(o); }
    scene.add(lamps);

    // Trees: trunks plus two clumps of foliage each, varied size and tint.
    const trunkGeo = track(new THREE.CylinderGeometry(0.18, 0.28, 3, 6));
    trunkGeo.translate(0, 1.5, 0);
    const leafGeo = track(new THREE.IcosahedronGeometry(1.9, 1));
    const lp = leafGeo.attributes.position;
    const jr = rng(3);
    for (let i = 0; i < lp.count; i += 1) {
      const k = 0.82 + jr() * 0.3;
      lp.setXYZ(i, lp.getX(i) * k, lp.getY(i) * k * 0.9, lp.getZ(i) * k);
    }
    leafGeo.computeVertexNormals();
    const N_TREES = 190;
    const trunks = new THREE.InstancedMesh(trunkGeo, track(new THREE.MeshStandardMaterial({ color: 0x4a3a2a, roughness: 1 })), N_TREES);
    const leaves = new THREE.InstancedMesh(leafGeo, track(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, flatShading: true })), N_TREES * 2);
    const tint = new THREE.Color();
    const tq = new THREE.Quaternion();
    const tv = new THREE.Vector3();
    for (let i = 0; i < N_TREES; i += 1) {
      const sideSign = i % 2 ? 1 : -1;
      const side = sideSign * (ROAD_W / 2 + 7 + rand() * 26);
      const { pos } = roadPose(curve, length, rand() * length, side);
      const s = 0.8 + rand() * 0.8;
      m4.compose(pos.clone().setY(0), tq.identity(), tv.set(s, s * (0.9 + rand() * 0.4), s));
      trunks.setMatrixAt(i, m4);
      for (let k = 0; k < 2; k += 1) {
        const o = new THREE.Vector3((rand() - 0.5) * 1.2 * s, (3.4 + k * 1.3) * s, (rand() - 0.5) * 1.2 * s);
        const ls = s * (k ? 0.75 : 1);
        tq.setFromEuler(new THREE.Euler(0, rand() * 6.28, 0));
        m4.compose(pos.clone().setY(0).add(o), tq, tv.set(ls, ls, ls));
        leaves.setMatrixAt(i * 2 + k, m4);
        tint.setHSL(0.24 + rand() * 0.07, 0.42 + rand() * 0.2, 0.2 + rand() * 0.1);
        leaves.setColorAt(i * 2 + k, tint);
      }
    }
    for (const o of [trunks, leaves]) { o.castShadow = true; o.receiveShadow = true; scene.add(o); }

    // Distant hills fading into the haze.
    const hillMat = track(new THREE.MeshStandardMaterial({ color: 0x5d7448, roughness: 1, flatShading: true }));
    const hillGeo = track(new THREE.ConeGeometry(1, 1, 9, 1));
    const hills = new THREE.InstancedMesh(hillGeo, hillMat, 46);
    for (let i = 0; i < 46; i += 1) {
      const a = (i / 46) * Math.PI * 2;
      const r = 520 + rand() * 160;
      const wdt = 90 + rand() * 120;
      m4.compose(tv.set(Math.cos(a) * r, 0, -420 + Math.sin(a) * r), tq.identity(), new THREE.Vector3(wdt, 30 + rand() * 60, wdt * 0.8));
      hills.setMatrixAt(i, m4);
    }
    scene.add(hills);

    // Vehicles.
    const kit = carKit();
    Object.values(kit).forEach(track);
    const ego = makeVehicle(kit, 0x1f6fb2, "sedan");
    ego.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    scene.add(ego);
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.96, 1, 64),
      new THREE.MeshBasicMaterial({ color: COLORS.ego, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.06;
    ego.add(ring);

    // [lane offset, start ahead (m), speed vs ego (m/s), colour, kind]
    const actors = [
      [0, 24, -1.2, 0xe9ecef, "sedan"],
      [LANE_W, 12, 1.4, 0x2b2f36, "suv"],
      [-LANE_W, 36, 0.6, 0xb91c1c, "truck"],
      [LANE_W, 52, -0.4, 0x8a96a3, "sedan"],
      [0, 72, -0.8, 0x1d3557, "suv"],
      [-LANE_W, 98, 1.0, 0xf1f1f1, "sedan"],
    ].map(([side, ahead, rel, color, kind], i) => {
      const car = makeVehicle(kit, color, kind);
      const [w, h, l] = car.userData.dims;
      const box = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(w + 0.3, h + 0.25, l + 0.3)),
        new THREE.LineBasicMaterial({ color: COLORS.safe, transparent: true, opacity: 0.9 }),
      );
      box.position.y = (h + 0.25) / 2;
      car.add(box);
      const tag = new THREE.Sprite(new THREE.SpriteMaterial({ map: tagTexture("", "#34D399"), depthTest: false, sizeAttenuation: false }));
      tag.scale.set(0.14, 0.035, 1);
      tag.position.y = h + 1.2;
      car.add(tag);
      scene.add(car);
      return { car, box, tag, side, ahead, rel, len: l, id: i + 2, text: "" };
    });

    // Potholes: broken asphalt with a flagged ring.
    const holeTex = track(potholeTexture());
    const holeMat = track(new THREE.MeshStandardMaterial({ map: holeTex, transparent: true, roughness: 1, depthWrite: false }));
    const holes = [[-0.6, 70], [LANE_W + 0.4, 150], [0.8, 210], [-LANE_W, 260]].map(([side, at]) => {
      const g = new THREE.Group();
      const patch = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 1.6), holeMat);
      patch.rotation.x = -Math.PI / 2;
      patch.position.y = 0.025;
      patch.receiveShadow = true;
      const pr = new THREE.Mesh(new THREE.RingGeometry(1.35, 1.45, 48),
        new THREE.MeshBasicMaterial({ color: COLORS.crit, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false }));
      pr.rotation.x = -Math.PI / 2;
      pr.position.y = 0.04;
      const marker = new THREE.Mesh(new THREE.OctahedronGeometry(0.28),
        new THREE.MeshBasicMaterial({ color: COLORS.crit }));
      marker.position.y = 1.1;
      g.add(patch, pr, marker);
      const { pos, tangent } = roadPose(curve, length, at, side);
      g.position.copy(pos);
      g.rotation.y = Math.atan2(tangent.x, tangent.z);
      scene.add(g);
      return { g, pr, marker, at };
    });

    // Camera orbit offset controlled by drag.
    let yaw = 0.3;
    let pitch = 0.22;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    const onDown = (e) => { dragging = true; lastX = e.clientX; lastY = e.clientY; el.setPointerCapture?.(e.pointerId); };
    const onMove = (e) => {
      if (!dragging) return;
      yaw -= (e.clientX - lastX) * 0.006;
      pitch = THREE.MathUtils.clamp(pitch + (e.clientY - lastY) * 0.004, 0.08, 1.1);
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
        if (!dragging) yaw += dt * 0.035;
      }
      const t = now / 1000;

      const egoPose = roadPose(curve, length, s + 10, 0);
      ego.position.copy(egoPose.pos);
      ego.rotation.y = Math.atan2(egoPose.tangent.x, egoPose.tangent.z) + Math.PI;
      const rs = 2 + ((t * 18) % 34);
      ring.scale.set(rs, rs, rs);
      ring.material.opacity = 0.3 * (1 - rs / 36);

      // Keep the shadow camera centred on the car.
      sun.target.position.copy(ego.position);
      sun.position.copy(ego.position).addScaledVector(sunDir, 120);

      for (const a of actors) {
        a.ahead += a.rel * dt;
        if (a.ahead < 15) a.rel = Math.abs(a.rel) + 0.3;
        if (a.ahead > 115) a.ahead = 10 + Math.random() * 10;
        const pose = roadPose(curve, length, s + 10 + a.ahead, a.side);
        a.car.position.copy(pose.pos);
        a.car.rotation.y = Math.atan2(pose.tangent.x, pose.tangent.z) + Math.PI;
        const d = Math.max(0, Math.round(a.ahead - (4.6 + a.len) / 2));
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
        const k = 1 + 0.18 * Math.sin(t * 4 + h.at);
        h.pr.scale.set(k, k, k);
        h.marker.rotation.y = t * 2;
        h.marker.position.y = 1.1 + 0.12 * Math.sin(t * 3 + h.at);
        h.pr.visible = h.marker.visible = h.at > s + 14 && h.at < s + 170;
      }

      // Chase camera orbiting the ego car.
      const dist = 12;
      const back = egoPose.tangent.clone().multiplyScalar(-1);
      const base = Math.atan2(back.x, back.z);
      camPos.set(
        Math.sin(base + yaw) * Math.cos(pitch) * dist,
        Math.sin(pitch) * dist + 1.6,
        Math.cos(base + yaw) * Math.cos(pitch) * dist,
      ).add(ego.position);
      camera.position.lerp(camPos, reduced ? 1 : 0.12);
      look.copy(roadPose(curve, length, s + 28, 0).pos).setY(1.2);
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
        mats.forEach((mat) => { mat.map?.dispose?.(); mat.dispose?.(); });
      });
      disposables.forEach((d) => d.dispose?.());
      env.texture.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  return <div ref={mount} className={`rs-scene3d ${className}`} aria-label="3D driver-assist scene. Drag to look around." role="img" />;
}
