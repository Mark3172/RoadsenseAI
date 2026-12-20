// One-page aggregate summary for a reviewer (U06). It carries the site, its
// source, period and demo status, observed totals and the model band, and the
// reviewer's decision. It never includes trip endpoints, departure times or
// individual crash records.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const show = (n) => (n === null ? "suppressed (small group)" : n ?? 0);

export function buildSummaryHtml({ summary, routesShown, review, generated = new Date() }) {
  const { site, dataset, history, forecast } = summary;
  const demo = dataset.kind === "fictional";
  const filt = Object.entries(history.filters || {}).map(([k, v]) => `${k.replace("_", " ")}: ${v}`).join(", ") || "none";
  const sev = Object.entries(history.by_severity).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(show(v))}</td></tr>`).join("");
  const bands = forecast.bands
    .map((b) => `<tr><td>${esc(b.time_band_label)}</td><td>${esc(b.label)}</td><td>${b.rank ? `${b.rank} of ${b.of}` : "unknown"}</td></tr>`)
    .join("");
  const actions = { investigate: "Investigate", defer: "Defer", request_data: "Request data" };
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(site.name)} summary</title>
<style>
 body{font:14px/1.45 system-ui,sans-serif;color:#111;max-width:760px;margin:28px auto;padding:0 20px}
 h1{font-size:22px;margin:0 0 4px} h2{font-size:15px;margin:22px 0 6px;border-bottom:1px solid #ccc;padding-bottom:3px}
 .demo{display:inline-block;background:#fde68a;border:1px solid #b45309;padding:2px 8px;border-radius:4px;font-weight:700}
 table{border-collapse:collapse;width:100%} td,th{border:1px solid #ddd;padding:4px 8px;text-align:left}
 small{color:#555} @page{size:A4;margin:14mm}
</style></head><body>
${demo ? '<p class="demo">FICTIONAL DEMO: invented data, not real crashes</p>' : ""}
<h1>${esc(site.name)} <small>(${esc(site.id)})</small></h1>
<p>${routesShown ? `On ${esc(routesShown)}. Other legal routes may exist.` : ""}</p>
<h2>Source</h2>
<table>
<tr><th>Dataset</th><td>${esc(dataset.label)} (${esc(dataset.kind)})</td></tr>
<tr><th>Origin</th><td>${esc(dataset.origin)}</td></tr>
<tr><th>Licence</th><td>${esc(dataset.licence)}</td></tr>
<tr><th>Record period</th><td>${esc(history.period?.start)} to ${esc(history.period?.end)}</td></tr>
<tr><th>Filters</th><td>${esc(filt)}</td></tr>
</table>
<h2>Observed history (aggregate)</h2>
<table><tr><th>Severity</th><th>Reports</th></tr>${sev}<tr><th>Total</th><th>${esc(show(history.total))}</th></tr></table>
<p><small>${esc(history.note)}${history.min_group_size ? ` Groups smaller than ${history.min_group_size} are suppressed.` : ""}</small></p>
<h2>Missing evidence</h2>
<p>Traffic volume: ${esc(site.traffic_volume ?? "unknown")}. ${site.covered ? "" : "This site has no reporting coverage."}</p>
<h2>Model forecast (shown separately)</h2>
<table><tr><th>Time band</th><th>Band</th><th>Rank</th></tr>${bands}</table>
<p><small>${esc(forecast.model_version)}, period ${esc(forecast.period)}. ${esc(forecast.note)}</small></p>
<h2>Reviewer decision</h2>
${review ? `<p><b>${esc(actions[review.action] || review.action)}</b>: ${esc(review.reason)}<br><small>Recorded ${esc(review.created)}</small></p>` : "<p>No decision recorded yet.</p>"}
<p><small>Generated ${esc(generated.toISOString().slice(0, 16).replace("T", " "))} UTC by RoadSense. Contains aggregates only: no trip endpoints, journey history or individual records.</small></p>
</body></html>`;
}

export function downloadSummary(args) {
  const html = buildSummaryHtml(args);
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `roadsense-${args.summary.site.id}-summary.html`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return html;
}
