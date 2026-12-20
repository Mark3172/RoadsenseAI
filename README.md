# RoadSafetyAI

An AI road-hazard and collision-warning system that analyses dashcam video in real time, flags risks, and presents results in a web dashboard.

## Pipeline

```
dashcam video → YOLO26 object detection + tracking
             → YOLOPv2 pixel segmentation (drivable road + lane markings) → ego lane
             → distance / time-to-collision (TTC) estimates → risk rules
             → annotated video + CSV + JSON summary + lane geometry + HTML dashboard
```

- **Object detection & tracking** — Ultralytics **YOLO26s** by default (common COCO road users) plus the custom `best.pt` road-damage model (cracks, alligatoring) and a dedicated pothole detector (`models/pothole_yolo11n.pt`). Objects get persistent ByteTrack IDs, and distance is auto-calibrated from the lane (or the road edge on unmarked roads). Choose a speed/accuracy preset with `--quality fast|balanced|accurate` (YOLO11n@640, YOLO26s@640, YOLO26m@960) or any weights with `--model`.
- **Pixel-level road & lane segmentation** — [YOLOPv2](https://github.com/CAIC-AD/YOLOPv2) (BDD100K) labels every pixel as drivable road and/or lane marking. The ego lane is fitted to the nearest markings on each side (following curves, skipping the bonnet, ignoring stop lines), so "in my lane" decisions use the real lane rather than a fixed corridor. A lane-position gauge and drift warning are drawn on the video. If the model or `onnxruntime` is missing the pipeline falls back to the original Canny + Hough lanes.
- **Driver-assist overlay** — the annotated video (default `--style adas`) traces every lane line as its own curve (your lane's edges in green, neighbouring lanes in blue), marks each tracked object with corner brackets, a road-contact dot (green underline when it is in your lane) and a badge with a stable ID, distance and time-to-collision, and shows a telemetry HUD. `--style boxes` restores the classic labelled rectangles.
- **Distance & TTC** — Monocular distance estimation from known object widths and focal length; closing speed and time-to-collision are computed from tracking history.
- **Risk rules** — A Prolog expert system (`expert_system.pl`) converts observations into `SAFE / CAUTION / WARNING / CRITICAL` levels with plain-language actions. A Python fallback applies identical rules when SWI-Prolog is not installed.
- **Outputs** — Every run produces an annotated `*_advanced.mp4`, a per-frame `*_detections.csv`, a `*_summary.json`, and a self-contained `*_dashboard.html`. Incident frames for `WARNING`/`CRITICAL` lane threats are saved under `output/incidents/`.

## Requirements

- Python 3.10+
- [SWI-Prolog](https://www.swi-prolog.org/) (optional — enables the Prolog expert system)
- Node.js 18+ (for the frontend)

```bash
pip install -r requirements.txt     # includes onnxruntime for the road segmentation model
# NVIDIA GPU: pip install onnxruntime-gpu   ·   Windows (any GPU): pip install onnxruntime-directml
```

## Getting started

```bash
# 1. Make sure the detection models exist (downloads yolo11n.pt if missing)
python download_yolo.py

# 2. Put dashcam clips (.mp4/.avi/.mov/.mkv/.m4v/.wmv) in the repo root

# 3. Run the detector on one video at a time
python main.py                 # interactive video picker
python main.py --source clip.mp4
python main.py --no-display    # headless (no preview window)
python main.py --no-voice      # disable spoken alerts

# Accuracy / speed controls
python main.py --quality accurate          # YOLO26m @ 960 px (best recall, slower)
python main.py --quality fast              # YOLO11n @ 640 px (old default, fastest)
python main.py --model yolo26l.pt --imgsz 1280 --tta   # any Ultralytics weights
python main.py --no-seg                    # classic Hough lanes instead of segmentation
python main.py --seg-interval 1            # segment every frame (default 1 on GPU, 2 on CPU)
```

Measured on this repo's clips (CPU, 4 cores): YOLO26s keeps ~35 % more road-user boxes at
confidence ≥ 0.4 than YOLO11n with higher mean confidence; YOLO26m@960 keeps ~75 % more.
These are detection-count proxies on unlabeled footage, not mAP: label a validation set to
measure real accuracy. Segmentation costs ~130 ms per frame on CPU and a few ms on a GPU.

Results are written to `output/` and incident snapshots to `output/incidents/`.

### Frontend (RoadSense AI dashboard) — live demo

The **Live Detection** page draws the segmentation over the raw camera video as a vector layer: drivable road, glowing lane markings and your own lane (gradient fill that turns red on drift), with toggles for each layer and a lane-position gauge. The data comes from `output/<clip>_lanes.json` (served at `GET /api/videos/{id}/lanes`).

A React/Vite app (`frontend/`) presents the processed clips as a **live command center** with 8 pages: Live Command Center, Incident Replay, Safety Analytics, AI Explainer, What-If Simulator, Alert Center, Model Performance Lab and System Settings.

A FastAPI backend (`backend/`) replays the recorded pipeline output as a live camera feed over WebSockets and serves the REST endpoints (state, alerts, analytics, Prolog traces, simulation, live YOLO benchmark). The frontend falls back to a local mirror of the static data when the backend is offline.

```bash
# 1. Start the backend (repo root) — replays output/ at ~5 fps over WebSocket
pip install fastapi uvicorn websockets pyswip
python -m uvicorn backend.server:app --port 8000

# 2. Start the frontend dev server (separate terminal)
cd frontend
npm install
npm run dev      # dev server (proxies /api, /raw, /ws to localhost:8000)
```

Or run the whole demo from one server after a production build (the backend serves `frontend/dist/`):

```bash
cd frontend && npm run build && cd ..
python -m uvicorn backend.server:app --port 8000
# open http://localhost:8000
```

### Analyze your own videos from the dashboard

Open **Analyze Video** in the dashboard (needs the backend running). Drag in a clip, or press
**Analyze** next to any clip already in `videos/`, and choose a quality preset. The backend runs
the exact same pipeline as `python main.py --source <clip>` in the background (one job at a time),
shows live progress with an ETA, and when it finishes the clip appears in Live Detection,
Incident Replay, Videos and Analytics. **Open in Live Detection** jumps straight to it.

Uploads are saved to `videos/` with a safe, unique name (existing clips are never overwritten),
up to 2 GB. MP4 (H.264) plays best in the browser; other formats are analysed fine and the
dashboard plays the annotated version instead.

## Regenerating the gallery data

After running `main.py`, rebuild the frontend dataset from the `output/` folder. The generator transcodes the annotated clips to browser-playable H.264, creates thumbnails, and rewrites `frontend/src/videos.generated.js`:

```bash
python generate_frontend_data.py
```

## Project layout

```
main.py                     detection pipeline + CLI
expert_system.pl            Prolog risk rules
road_segmentation.py        YOLOPv2 drivable-area + lane-line segmentation, ego-lane fitting, overlays
download_yolo.py            downloads the YOLO object models into models/
generate_frontend_data.py   rebuilds frontend data from output/ (static fallback)
models/yolo26s.pt           default COCO road-user model (yolo11n.pt / yolo26n.pt kept)
models/best.pt              custom road-damage model
models/pothole_yolo11n.pt   pothole detector (AGPL-3.0, see models/README.md)
models/yolopv2_seg_fp16.onnx  road segmentation model (see models/README.md)
backend/                    FastAPI live backend (server, data, Prolog engine, feed, benchmark)
frontend/                   React/Vite dashboard (RoadSense AI, 10 pages)
  src/data.js               editable constants (emergency numbers, levels)
  src/videos.generated.js   auto-generated static fallback data (do not edit)
  src/pages/                the 9 dashboard pages
  public/videos/            processed clips + thumbnails
output/                     annotated videos, CSV, JSON, HTML, incidents
```

## Configuration

All tuning knobs live at the top of `main.py`:

| Setting | Default | Purpose |
| --- | --- | --- |
| `QUALITY_PRESETS` | `balanced` | Object model + input size per `--quality` preset |
| `COMMON_MODEL_CONFIDENCE` / `CUSTOM_MODEL_CONFIDENCE` / `IOU` | `0.50` / `0.30` / `0.50` | Detection thresholds |
| `SEG_INTERVAL` | `1` GPU / `2` CPU | Run road segmentation every N frames |
| `LANE_DEPARTURE_RATIO` (road_segmentation.py) | `0.70` | Offset from lane centre (fraction of half-lane) that counts as drifting |
| `DETECTION_INTERVAL` | `2` | Run detection every N frames (1 = most accurate) |
| `FOCAL_LENGTH_PX` | `700.0` | Camera calibration for distance estimates |
| `KNOWN_WIDTHS_M` | per-class | Real-world object widths in metres |
| `TRACK_FORGET_AFTER` | `20` | Drop stale tracks after N cycles |

## Limitations

Distance and TTC values are **monocular estimates** and require camera calibration before real-world use. Detection quality depends on the model weights and the camera position.