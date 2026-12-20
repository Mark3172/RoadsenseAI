# Safer Route Planner (RoadSense competition prototype)

A pre-trip route comparison and junction-review tool, added to the dashboard as
**Safer Routes**. It follows the RoadSafety AI developer checklist, P0 scope.
Everything shown runs offline on a laptop.

> **Fictional demo.** The Home to Campus network, its forecasts and its crash
> records are invented. They test routing logic only. They say nothing about
> real roads, Yangon, model accuracy or safety benefit.

## What it does

| Checklist | Where |
|---|---|
| R01 fictional trip, "Fictional demo" on map, cards and exports | `routeplanner/build_fictional.py`, Safer Routes page |
| R02 detour budget, rank by flags then time then route ID | `routeplanner/core.py` `compare_routes` |
| R03 explain C against A (+4 min, +1.1 km, avoids X and Y, Z remains) | outcome banner |
| R04 shared site Z, "3 of 3 routes shown" | `shared_sites`, map ring, Z card |
| R05 grey unknown km, ranking withheld, one route, zero routes | demo scenario menu; unsupported destinations |
| U01 trip planner (origin, destination, date, local time, max extra time) | Trip panel |
| U02 fixed hotspot bands (lower half / next 25% / next 15% / top 10%, grey unknown) with text | map + legend + band selector |
| U03 history drawer with time, day, severity, vehicle, weather filters (disabled when not recorded) | site drawer |
| U04 route cards linked to map lines, timeline opens sites | cards + timeline |
| U05 junction evidence card: 3 of 3, six prior reports (4 slight, 2 serious), traffic volume unknown, model band separate | site drawer |
| U06 reviewer decision (investigate / defer / request data + reason), one-page aggregate export | site drawer |
| U07 keyboard (junctions, cards, slider, Esc), visible focus, text list, phone + projector layouts, reset | whole page |
| M01 three data sources kept apart, Yangon disabled | `routeplanner/data/datasets.json`, Data sources tab |
| M02-M07 Poisson boosted trees vs prior-year ranking, top 10% per band, successive quarters, final hold-out | `routeplanner/model/benchmark.py`, Model evidence tab |
| E03 `POST /api/routes/compare`, E04 `GET /api/sites/{id}`, `POST /api/reviews` | `backend/routes_api.py` |
| E05 trip endpoints only in the browser session; never logged, stored or exported | `sessionStorage`; export test |
| E06 edge cases | `tests/test_route_*.py`, `frontend/src/routeplanner/routeplanner.test.mjs` |

The routing rules live in `routeplanner/core.py` with no web framework. The
dashboard calls the API and falls back to an identical JavaScript copy
(`frontend/src/routeplanner/compare.js`) when the API is not running.
`tests/test_route_parity.py` checks both give the same answers on 100+ trips.

## Real public sample: University of Leeds area (UK)

Pick **Data → Real sample: University of Leeds area (UK)** on the Safer Routes page.
It runs the same route rules on real roads and real reported crashes:

* **Roads:** Overture Maps transportation data (built from OpenStreetMap), release
  2026-12-16.0, for Woodhouse and the edge of Leeds city centre. ODbL,
  (c) OpenStreetMap contributors. One-way streets are respected.
* **Crashes:** STATS19 reported injury collisions from the UK Department for Transport,
  2021-2024, Open Government Licence v3.0. 1097 collisions fall in the area;
  939 were matched to a junction (within 25 m) or road section (within 30 m),
  158 were too far from a mapped road and are logged as unmatched.
* **Trips:** Hyde Park Corner to Leeds General Infirmary, Burley Road to the
  University of Leeds (Parkinson Building), and Leeds Arena to Hyde Park Corner,
  each with up to three alternative routes. Drive times are estimates from road
  class and speed limit (no live traffic).
* **Flags:** top tenth of road sections and junctions by reported crashes per quarter in
  2022-2024 in the same time band (the historical baseline). A site with no reported crash
  is never flagged.

Rebuild it with `pip install pyarrow shapely networkx` and
`python -m routeplanner.build_real_sample` (downloads STATS19 and reads the Overture area
from its public AWS bucket).

### Model versus baseline on real Leeds records

`python -m routeplanner.model.benchmark --stats19 <2021..2024 files> --district E08000035 --out routeplanner/data/model_comparison_leeds.json`

| Test quarter | Model captured | Prior-year baseline |
|---|---|---|
| 2024-Q1 | 77 / 355 (21.7%) | 53 / 355 (14.9%) |
| 2024-Q2 | 93 / 369 (25.2%) | 60 / 369 (16.3%) |
| 2024-Q3 | 81 / 368 (22.0%) | 54 / 368 (14.7%) |
| 2024-Q4 (final hold-out) | 97 / 371 (26.2%) | 58 / 371 (15.6%) |

Same review budget for both: the top 10% of 200 m cells in each time band. The model
captured more future reported crashes in every test quarter. The cells are those with at least
one collision in 2021-2024 (no road network matched), so treat this as an approximate test.
The Leeds route flags still use the historical ranking until the model is retrained on
those road sections. None of this is applied to Yangon.

## Run the offline demo

Same setup as the rest of RoadSense (see HOW-TO-PUSH-AND-RUN.md), plus one package:

```powershell
pip install scikit-learn
```

Then start the API and dashboard and open **Safer Routes**
(http://localhost:5173/routes, or http://127.0.0.1:8000/routes after `npm run build`).
The page also works with only `npm run dev` (no API): it says "Computed offline".

Judge path: press **+0**, **+2**, **+5** (A, B, C), read the banner, open **Z**,
change a history filter, **Back to map**. Route, time and +5 survive, also after
visiting another page. **Reset to example** restores the fixed trip.

## Model evidence (simulated)

`python -m routeplanner.model.benchmark` regenerates the table below
(seed 7, 400 synthetic sections, 12 quarters). These are **simulated** results
that rehearse the test; they do not show real-world accuracy.

| Test quarter | Trained on | Tuned on | Model captured | Prior-year baseline |
|---|---|---|---|---|
| 2025-Q1 | 2024-Q1 to 2024-Q3 | 2024-Q4 | 334 / 1009 (33.1%) | 312 / 1009 (30.9%) |
| 2025-Q2 | 2024-Q1 to 2024-Q4 | 2025-Q1 | 355 / 1035 (34.3%) | 320 / 1035 (30.9%) |
| 2025-Q3 | 2024-Q1 to 2025-Q1 | 2025-Q2 | 372 / 1082 (34.4%) | 342 / 1082 (31.6%) |
| 2025-Q4 (final hold-out) | 2024-Q1 to 2025-Q2 | 2025-Q3 | 355 / 1079 (32.9%) | 343 / 1079 (31.8%) |

Decision rule, set in advance: use the model only if it beats the baseline in
every test quarter with a defined metric. Result: Model beat the historical ranking in 4 of 4 test quarters. Use the model ranking for flags.

Public benchmark: download STATS19 collision CSVs from the UK Department for
Transport and run

```powershell
python -m routeplanner.model.benchmark --stats19 dft-road-casualty-statistics-collision-2022.csv --stats19 dft-road-casualty-statistics-collision-2023.csv --district E08000025
```

British results go to `output/` and are reported separately. A "section" there
is a 200 m grid cell (no road network matched yet) and traffic volume is unknown.

## Tests

```powershell
python -m pytest -q tests/test_route_planner.py tests/test_route_api.py tests/test_route_parity.py tests/test_route_model.py
cd frontend; npm test
```

## Settings

See `routeplanner/config.example.env`. `ROADSENSE_REVIEWER_TOKEN` adds a shared
token to the demo reviewer role. The reviewer role is a demo switch, not real
authentication.

## Not in this round (P1/P2)

Live routing on a real network (MapLibre + a routing engine + PostGIS), departure
comparison, community hazard reports, travel profiles, city dashboard replay,
Burmese translation, alerts. Rebuild the fictional data with
`python -m routeplanner.build_fictional`.

## "Computed offline" note

If the page says "Computed offline: the running API is an older version", the backend process was started before the route API existed: stop it and start it again.

## Yangon traffic (estimated, free map)

The first tab of Safer Routes, **Yangon traffic (estimated)**, shows central Yangon's main roads on a free OpenStreetMap map, coloured green (free flow), orange (slow) or red (busy) for the hour and day type you pick, plus up to three routes ranked by estimated drive time.
No API key, no card and no live data. Google is the only provider with live Yangon traffic (TomTom's coverage list has no Myanmar), and storing Google traffic for reuse is not allowed by its terms, so this view estimates instead.

The estimate (`model` in `frontend/src/routeplanner/yangon_roads.json`, set in `routeplanner/build_yangon_traffic.py`):

| Road type | Empty-road speed | Feels rush hour |
|---|---|---|
| trunk / primary | 45 / 40 km/h | fully |
| secondary | 32 km/h | 80% |
| tertiary | 28 km/h | 60% |
| unclassified | 22 km/h | 45% |

Weekday speed multiplier on main roads by hour: 1.0 at night, 0.6 at 07:00, 0.5 at 08:00, about 0.75 midday, 0.6 at 16:00, 0.45 at 17:00, 0.5 at 18:00, back to 0.9 by 21:00. Weekends feel half the slow-down. Within 2.2 km of Sule Pagoda, 07:00-19:59 is a further 15% slower. Each junction adds 8 s. To look like real traffic, each road gets a fixed pseudo-random +/-15% per hour and roads next to big junctions (4+ roads) are 10% slower, only when the road is already slowed. Colours: multiplier 0.75 or more is free flow (green), 0.55 or more is slow (orange), 0.4 or more is busy (red), below is heavy (dark red).

Basemaps (free, no key): Street = OpenStreetMap tiles, Satellite = Esri World Imagery with Esri place labels, Dark = OpenStreetMap darkened. CARTO basemaps now need a key, so they are not used. Main roads always show; smaller roads appear from zoom 14.5.
These are assumptions to be replaced by measured Yangon speeds when available; they are not crash risk. No Yangon crash-risk flags are shown until records are confirmed.

Places to pick: UIT (University of Information Technology, Parami Road; location from Overture places), Sule Pagoda, Shwedagon, University of Yangon, Hledan, Junction City, Kandawgyi, Myaynigone, Thamine, Insein, the airport, or any point clicked on the map. The page opens on Sule Pagoda to UIT. A place more than 100 m from a junction gets its own point on the nearest road.

Roads: Overture Maps transportation theme (OpenStreetMap contributors, ODbL), central Yangon (96.08-96.25 E, 16.76-16.92 N), motorway to unclassified, largest connected piece. Rebuild with `python -m routeplanner.build_yangon_traffic`.
Files: `frontend/src/routeplanner/YangonTraffic.jsx` (Leaflet map), `yangonTraffic.js` (estimate and routing), `yangon_roads.json`.
