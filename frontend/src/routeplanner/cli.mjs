// Run the offline JS rules from the command line (used by tests/test_route_parity.py).
//   node frontend/src/routeplanner/cli.mjs '[{"fn":"compare","args":["home","campus","2026-12-21T07:30:00+06:30",5,"standard"]}]'
import { readFileSync } from "node:fs";
import { compareRoutes, hotspotLayer, siteSummary } from "./compare.js";

const load = (f) => JSON.parse(readFileSync(new URL(f, import.meta.url), "utf8"));
const sets = { fictional: load("./fictional_campus.json"), leeds: load("./leeds_campus.json") };
const calls = JSON.parse(process.argv[2]);
const fns = {
  compare: (data, ...a) => compareRoutes(data, ...a),
  layer: (data, ...a) => hotspotLayer(data, ...a),
  site: (data, ...a) => siteSummary(data, ...a),
};
const out = calls.map(({ fn, args, data = "fictional" }) => {
  try {
    return { ok: fns[fn](sets[data], ...args) };
  } catch (e) {
    return { error: e.constructor.name };
  }
});
process.stdout.write(JSON.stringify(out));
