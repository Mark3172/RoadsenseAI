# RoadSense AI

**Dashcam road-hazard detection and collision warning.** RoadSense reads ordinary dashcam
video, traces your lane, tracks every vehicle, pedestrian and pothole, measures distance and
time to collision (TTC), and explains every alert with clear Prolog safety rules. A web
dashboard replays each run as a live driver-assist view, and a Safer Routes page shows which
central Yangon roads are usually busy or free at any hour.

Everything runs offline on a normal laptop. A GPU helps but is not needed: on a CPU-only
laptop, analysis runs at about 10 to 12 frames per second thanks to OpenVINO.

---

## Contents

1. [What it does](#what-it-does)
2. [Quick start (Windows)](#quick-start-windows)
3. [The dashboard](#the-dashboard)
4. [How the pipeline works](#how-the-pipeline-works)
5. [Command-line options](#command-line-options)
6. [Speed](#speed)
7. [Safer Routes (Yangon)](#safer-routes-yangon)
8. [Backend API](#backend-api)
9. [Project layout](#project-layout)
10. [Configuration](#configuration)
11. [Tests](#tests)
12. [Models and licences](#models-and-licences)
13. [Limitations](#limitations)

---

## What it does

| Feature | How |
| --- | --- |
| Object detection | Ultralytics **YOLO26s** for road users (cars, trucks, buses, motorbikes, bicycles, pedestrians, traffic lights), a custom `best.pt` road-damage model, and a dedicated pothole detector |
| Pixel road and lane segmentation | **YOLOPv2** labels every pixel as drivable road or lane marking; your own lane is fitted from it |
| Lane tracking | Smooth, bulge-free lane lines that follow curves, ignore zebra crossings and stop lines, and estimate a lane on unmarked roads |
| Object tracking | **ByteTrack** gives each object a stable ID across frames |
| Distance and TTC | Ground-plane distance calibrated automatically from the lane, closing speed and time to collision from the track history |
| Risk reasoning | A **SWI-Prolog** expert system (`expert_system.pl`) turns each observation into SAFE / CAUTION / WARNING / CRITICAL plus a plain-language action. If Prolog is not installed, identical Python rules run instead |
| Alerts | Raised only for red (CRITICAL) moments: on-screen, spoken (optional), a chime, and logged in the Alert Center. Yellow levels show on the video but stay quiet |
| Outputs | Annotated driver-assist video, per-frame CSV, JSON summary, lane geometry, an HTML report and incident snapshots |
| Dashboard | React dashboard with live replay, incident investigation, analytics, a what-if simulator, an alert center, an interactive 3D home scene and in-browser video upload |
| Safer Routes | Free Yangon map with estimated busy and free roads for any hour and weekday, plus the quickest routes |

The core mechanism (tracking, distance and TTC, Prolog rules) comes from the original design.
The newer models and lane source only improve its inputs.

---

## Quick start (Windows)

You need **Python 3.10 to 3.12**, **Node.js 18+** and Git. SWI-Prolog is optional.

```powershell
git clone https://github.com/Mark3172/RoadsenseAI.git
cd RoadsenseAI

# Python environment (one time)
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

If `Activate.ps1` is blocked, run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once.

**Terminal 1: backend API**

```powershell
.\.venv\Scripts\Activate.ps1
python -m uvicorn backend.server:app --host 127.0.0.1 --port 8000
```

**Terminal 2: dashboard**

```powershell
cd frontend
npm install
npm run dev
```

Open **http://localhost:5173**. The sample clips already include their results, so Live
Detection, Incident Replay and Analytics work straight away.

**Single-server option:** run `cd frontend; npm run build; cd ..`, start only the backend, and
open http://127.0.0.1:8000.

**After pulling an update:** run `pip install -r requirements.txt` and `npm install` again,
then restart both servers. A backend started before an update does not know the new API
routes (it shows up as "Method Not Allowed").

On macOS or Linux, use `source .venv/bin/activate` in place of the `Activate.ps1` line.

### Optional speed-ups

| Hardware | Command |
| --- | --- |
| Any CPU | Nothing to do. OpenVINO is in `requirements.txt` and is used automatically |
| NVIDIA GPU | `pip uninstall onnxruntime` then `pip install onnxruntime-gpu`, and install the CUDA build of PyTorch |
| Any GPU on Windows | `pip uninstall onnxruntime` then `pip install onnxruntime-directml` |

---

## The dashboard

| Page | What you see |
| --- | --- |
| **Home** | Overview, headline numbers from your runs, and an interactive 3D driver-assist scene (drag to look around) |
| **Live Detection** | A frame-by-frame replay of the last run on a clip: driver-assist overlay with traced lane lines, your lane, object IDs, distance and TTC, plus a lane gauge, KPIs, the current safety state and the latest alerts |
| **Incident Replay** | Step through every flagged event, see which object and which rule triggered it, and generate an incident report |
| **Videos** | Every analysed clip, searchable and filterable by risk, with the detector, lane coverage and tracking it used |
| **Analyze Video** | Drop in a dashcam clip (up to 2 GB) or press **Analyze** next to a clip in `videos/`. Choose Fast, Balanced or Accurate, then watch progress live. When it finishes, open the clip in Live Detection |
| **Analytics** | Totals, the pipeline used per clip, risk mix per clip, hazards per clip, the most dangerous clips, and a modelled before/after comparison |
| **Safer Routes** | Yangon estimated traffic map, quickest routes, model evidence and data sources (see below) |
| **What-If Simulator** | Change speed, distance, wetness, visibility, lane position and confidence, and watch the Prolog engine re-decide instantly |
| **Alert Center** | Every red (critical) alert from all clips: filter by status, acknowledge, assign and resolve |
| **System Settings** | Dark, light and colour-blind themes, alert sounds, and the detection setup of your latest run |

The layout works on laptops, projectors and phones.

---

## How the pipeline works

```
dashcam video
  -> YOLO26s road users + best.pt road damage + pothole detector
  -> ByteTrack IDs + Kalman smoothing
  -> YOLOPv2 pixel segmentation (drivable road + lane markings)
  -> lane fitting + lane tracker -> your lane, lane offset, drift
  -> ground-plane calibration from the lane -> distance (m), closing speed, TTC
  -> SWI-Prolog rules -> SAFE / CAUTION / WARNING / CRITICAL + action
  -> annotated video, CSV, JSON summary, lanes JSON, HTML report, incident frames
```

**Lane tracking details** (`road_segmentation.py` and `LaneTracker` in `main.py`):

- Each side is a robust straight fit. A gentle curve is used only when the markings really
  bend, so the lane edges never bulge.
- Zebra crossings and stop lines (paint that runs across the centre of the road) are skipped.
- If one side has no paint, it is estimated from a lane-width prior. On a road with no
  markings at all, the lane is a corridor built from the road edges up to the vanishing point.
- The tracker smooths each point adaptively. Small moves are damped and real moves follow
  quickly. If only one side jumps, the good side is kept.

**Outputs** in `output/` for each clip:

| File | Content |
| --- | --- |
| `<clip>_advanced.mp4` | Annotated video (`--style adas` driver-assist look, or `--style boxes`) |
| `<clip>_detections.csv` | One row per detection per frame: class, box, track ID, distance, TTC, risk, rule |
| `<clip>_summary.json` | Totals, risk counts, models used, timing |
| `<clip>_lanes.json` | Road, lane lines and your lane every 3 frames, for the dashboard overlay |
| `<clip>_dashboard.html` | A self-contained report |
| `incidents/` | Snapshots of WARNING and CRITICAL moments |

After running `main.py` by hand, run `python generate_frontend_data.py` to refresh the
dashboard's clip list. Clips analysed from the **Analyze Video** page are added automatically.

---

## Command-line options

```powershell
python main.py                                    # pick a video interactively
python main.py --source "videos\my clip.mp4"      # one clip, with a preview window
python main.py --all --no-display --no-voice      # every clip in videos\, headless
python main.py --quality accurate                 # YOLO26m at 960 px (slowest, best recall)
```

| Option | Meaning |
| --- | --- |
| `--source PATH` | Video to process |
| `--all` | Process every clip in `videos/` |
| `--no-display` | No preview window |
| `--no-voice` | No spoken alerts |
| `--quality fast\|balanced\|accurate` | YOLO11n at 640, **YOLO26s at 640 (default)**, YOLO26m at 960 |
| `--model NAME`, `--imgsz N`, `--conf X`, `--tta` | Any Ultralytics weights, input size, confidence, test-time augmentation |
| `--device cpu\|0` | Force CPU or a GPU |
| `--seg-model PATH` | Another road segmentation model (`.onnx` or TorchScript) |
| `--no-seg` | Classic Canny and Hough lanes in place of segmentation |
| `--seg-interval N` | Segment every N frames |
| `--style adas\|boxes` | Driver-assist look (default) or classic labelled boxes |
| `--no-openvino` | On a CPU, keep PyTorch and onnxruntime instead of OpenVINO |
| `--camera-height`, `--vertical-fov`, `--calib-horizon-ratio`, `--calib-points` | Manual camera calibration (automatic by default) |
| `--min-distance`, `--max-distance` | Clamp distance estimates |
| `--drop-frames` | Skip frames to keep up with real time |
| `--debug-performance` | Print per-stage timings |

---

## Speed

On a CPU without a graphics card, RoadSense uses **OpenVINO** automatically (`cpu_accel.py`):

- The YOLO models are exported once to `models/openvino/`, which is about 2x faster.
- YOLOPv2 is compiled with OpenVINO, which is about 3x faster (121 ms to 41 ms per frame).
- Frames are processed and written at up to 1280 px wide.

Measured on a 4-core CPU with the Balanced preset:

| Clip | Before | Now |
| --- | --- | --- |
| road_video_1 | 5.7 fps | 12.0 fps |
| road_video_2 | 4.5 fps | 12.3 fps |
| road_video_3 | 4.7 fps | 11.1 fps |
| 4K test clip | 3.1 fps | 10.1 fps |

The first analysis after installing takes about a minute longer while the OpenVINO copies
are prepared. Later runs start straight away.

---

## Safer Routes (Yangon)

The **Yangon traffic (estimated)** tab shows central Yangon's main roads coloured as free,
slow, busy or heavy for the hour and weekday you choose, and suggests up to three quickest
routes between two places (pick from the list, which includes UIT on Parami Road, or click the map).

- **Map:** free Leaflet map with OpenStreetMap street, Esri satellite and dark basemaps. No
  API key, no card, no setup.
- **Roads:** main roads from Overture Maps (OpenStreetMap contributors, ODbL), built by
  `routeplanner/build_yangon_traffic.py`.
- **Traffic:** a **RoadSense estimate** from road type, hour and weekday (main roads are
  busiest at about 8 AM and 5 PM). It is **not live traffic and not crash risk**. There are no
  confirmed Yangon crash records yet.
- **Model evidence** and **Data sources** tabs document the route-risk model benchmark and
  where every dataset comes from.

More detail is in [`docs/ROUTE-PLANNER.md`](docs/ROUTE-PLANNER.md).

---

## Backend API

FastAPI app in `backend/server.py` (routes for Safer Routes are in `backend/routes_api.py`).

| Endpoint | Purpose |
| --- | --- |
| `GET /api/health` | Status: Prolog available, clip count, current feed |
| `GET /api/videos`, `/api/videos/{id}/frames`, `/api/videos/{id}/lanes` | Clips, per-frame detections, lane geometry |
| `WS /ws`, `GET /api/state` | Live replay feed (WebSocket, needs the `websockets` package) and its current snapshot |
| `GET /api/alerts`, `POST /api/alerts/{id}/action` | Alerts, and acknowledge, assign or resolve |
| `GET /api/analytics`, `GET /api/performance` | Analytics and model benchmark |
| `POST /api/prolog/trace`, `POST /api/simulate` | Rule trace and what-if simulation |
| `GET /api/library`, `POST /api/uploads`, `POST /api/jobs`, `GET /api/jobs/{id}`, `POST /api/jobs/{id}/cancel` | Analyze Video: clips, uploads and analysis jobs |
| `GET /api/routes/*`, `POST /api/routes/compare`, `GET /api/sites/{id}`, `/api/reviews`, `GET /api/model/comparison` | Safer Routes data, route comparison, site evidence, reviews and model benchmark |
| `GET /raw/{file}` | Original clips for playback |

---

## Project layout

```
main.py                  detection pipeline and CLI
road_segmentation.py     YOLOPv2 road/lane segmentation, lane fitting, overlays
object_tracking.py       ByteTrack wrapper
ground_calibration.py    automatic ground-plane distance calibration from the lane
cpu_accel.py             OpenVINO acceleration on CPU
expert_system.pl         Prolog safety rules
generate_frontend_data.py  rebuilds the dashboard clip list from output/
download_yolo.py         downloads the YOLO object models
models/                  yolo26s.pt, best.pt, pothole_yolo11n.pt, yolopv2_seg_fp16.onnx (see models/README.md)
videos/                  your dashcam clips
output/                  results of each run
backend/                 FastAPI server, analysis jobs, live feed, Prolog engine, Safer Routes API
routeplanner/            Safer Routes data builders, routing core and model benchmark
frontend/                React + Vite dashboard
  src/pages/             dashboard pages
  src/components/        video panel, lane overlay, 3D scene, shared UI
  src/routeplanner/      Safer Routes page and Yangon map
  public/videos/         processed clips, thumbnails, lane data
tests/                   pytest suite
docs/                    extra documentation
```

---

## Configuration

Tuning settings are at the top of `main.py`:

| Setting | Default | Purpose |
| --- | --- | --- |
| `QUALITY_PRESETS` / `DEFAULT_QUALITY` | `balanced` | Object model and input size per preset |
| `COMMON_MODEL_CONFIDENCE` / `CUSTOM_MODEL_CONFIDENCE` / `IOU` | 0.50 / 0.30 / 0.50 | Detection thresholds |
| `POTHOLE_MODEL_CONFIDENCE` | 0.40 | Pothole detector threshold |
| `DETECTION_INTERVAL` | 1 | Run detection every N frames |
| `SEG_INTERVAL` | 1 | Run segmentation every N frames |
| `MAX_PROCESSING_WIDTH` / `CPU_MAX_PROCESSING_WIDTH` | 1920 / 1280 | Largest frame width processed on GPU / CPU |
| `LANE_ALPHA_MIN` / `LANE_ALPHA_MAX` | 0.18 / 0.65 | Lane smoothing for still and moving lanes |
| `LANE_PATCH_MAX_RUN` | 8 | How long a jumping lane side is held before the new fit wins |
| `LANE_DEPARTURE_RATIO` (`road_segmentation.py`) | 0.70 | Offset from lane centre that counts as drifting |
| `FOCAL_LENGTH_PX` | 700 | Fallback focal length when the lane cannot calibrate distance |
| `TRACK_FORGET_AFTER` | 20 | Drop a track after N missed updates |

---

## Tests

```powershell
python -m pytest -q          # pipeline, lanes, tracking, distance, Prolog rules, jobs, Safer Routes
cd frontend; npm test        # frontend unit tests
```

---

## Models and licences

| Model | Use | Source and licence |
| --- | --- | --- |
| `yolo26s.pt` (and `yolo11n.pt`, `yolo26n.pt`, `yolo26m.pt` downloaded for Accurate) | Road users | Ultralytics, AGPL-3.0 |
| `best.pt` | Road damage (cracks, alligator cracking) | Project's own model |
| `pothole_yolo11n.pt` | Potholes | [SPatel02/pothole-detection-yolo11](https://huggingface.co/SPatel02/pothole-detection-yolo11), AGPL-3.0 |
| `yolopv2_seg_fp16.onnx` | Drivable road and lane markings | [CAIC-AD/YOLOPv2](https://github.com/CAIC-AD/YOLOPv2) (BDD100K), GPL-3.0, converted to ONNX |

See [`models/README.md`](models/README.md) for sources and details.

---

## Limitations

- Distance and TTC are **monocular estimates**. They are calibrated automatically from the
  lane, but they still need a proper camera calibration before any real-world use.
- Detection quality depends on the camera position, lighting and weather.
- The before/after figures in Analytics are a modelled projection, not a measured field trial.
- Safer Routes traffic is an **estimate**, not live traffic, and it is not crash risk.
- RoadSense is a research prototype. It is **not certified for on-road use**.
