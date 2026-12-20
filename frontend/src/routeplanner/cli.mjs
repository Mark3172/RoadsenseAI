// Run the offline JS rules from the command line (used by tests/test_route_parity.py).
//   node frontend/src/routeplanner/cli.mjs '[{"fn":"compare","args":["home","campus","2026-12-21T07:30:00+06:30",5,"standard"]}]'
import { readFileSync } from "node:fs";
import { compareRoutes, hotspotLayer, siteSummary } from "./compare.js";

const data = JSON.parse(readFileSync(new URL("./fictional_campus.json", import.meta.url), "utf8"));
const calls = JSON.parse(process.argv[2]);
const fns = {
  compare: (...a) => compareRoutes(data, ...a),
  layer: (...a) => hotspotLayer(data, ...a),
  site: (...a) => siteSummary(data, ...a),
};
const out = calls.map(({ fn, args }) => {
  try {
    return { ok: fns[fn](...args) };
  } catch (e) {
    return { error: e.constructor.name };
  }
});
process.stdout.write(JSON.stringify(out));
