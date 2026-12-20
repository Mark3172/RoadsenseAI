import React, { useEffect, useState } from "react";
import { getModelComparison, REGISTRY } from "./api.js";

const pct = (c) => (c.defined ? `${(c.share * 100).toFixed(1)}%` : "undefined");

// M05: reproducible comparison table + one worked prediction, clearly labelled.
export default function ModelEvidence() {
  const [which, setWhich] = useState("leeds");
  const [res, setRes] = useState(null);
  useEffect(() => {
    setRes(null);
    getModelComparison(which).then(setRes).catch(() => setRes(null));
  }, [which]);
  const picker = (
    <div className="sw-seg" role="group" aria-label="Which test">
      {[["leeds", "Real: Leeds STATS19"], ["simulated", "Simulated rehearsal"]].map(([id, label]) => (
        <button key={id} data-on={which === id ? "1" : "0"} aria-pressed={which === id} onClick={() => setWhich(id)}>{label}</button>
      ))}
    </div>
  );
  if (!res) return <div className="rp-evidence">{picker}<p className="rp-sub">Loading comparison…</p></div>;
  const ds = res.dataset;
  const w = res.worked_example;

  return (
    <div className="rp-evidence">
      {picker}
      {ds.simulated && <p className="rp-banner">SIMULATED RESULTS. Generated data rehearses the test. It shows nothing about real roads, Yangon or safety benefit.</p>}
      {!ds.simulated && (
        <p className="rp-banner real">
          REAL PUBLIC BENCHMARK (Great Britain). Leeds results stay separate and are never applied to Yangon. Sections are
          200 m grid cells with at least one reported collision in 2021-2024, so the test is approximate. Route flags on the
          Leeds sample still use the historical ranking until the model is retrained on those road sections.
        </p>
      )}
      <h2 style={{ marginTop: 12 }}>{res.question}</h2>
      <dl className="rp-dl wide">
        <dt>Dataset</dt><dd>{ds.label} · {ds.origin} · {ds.licence}</dd>
        <dt>Coverage</dt><dd>{ds.coverage?.start} to {ds.coverage?.end}. {ds.section_note}</dd>
        <dt>Target</dt><dd>{res.target}</dd>
        <dt>Model</dt><dd>{res.model}</dd>
        <dt>Baseline</dt><dd>{res.baseline}</dd>
        <dt>Review budget</dt><dd>Top {Math.round(res.review_share * 100)}% of covered sections in each time band, ties broken by site ID, same for both methods</dd>
        <dt>Metric</dt><dd>{res.metric}</dd>
      </dl>

      <div className="rp-scroll"><table className="rp-table">
        <thead>
          <tr><th>Test quarter</th><th>Trained on</th><th>Tuned on</th><th>Model captured</th><th>Baseline captured</th><th>Better</th></tr>
        </thead>
        <tbody>
          {res.rows.map((r) => (
            <tr key={r.test_quarter} data-final={r.final_holdout ? "1" : "0"}>
              <td>{r.test_quarter}{r.final_holdout && <span className="rp-pill">final hold-out</span>}</td>
              <td>{r.train_quarters[0]} to {r.train_quarters[1]}</td>
              <td>{r.tune_quarter}</td>
              <td>{r.model.captured} / {r.model.total} ({pct(r.model)})</td>
              <td>{r.baseline.captured} / {r.baseline.total} ({pct(r.baseline)})</td>
              <td>{!(r.model.defined && r.baseline.defined) ? "undefined" : r.model_better ? "Model" : "Baseline"}</td>
            </tr>
          ))}
        </tbody>
      </table></div>

      <div className="rp-decision" data-use={res.decision.use_model ? "1" : "0"}>
        <b>Decision: {res.decision.use_model ? "use the model ranking" : "keep the historical map"}</b>
        <p>{res.decision.summary}</p>
        <p className="rp-note">Rule set in advance: {res.decision.rule}</p>
      </div>

      {w && (
        <>
          <h3>Worked prediction</h3>
          <p>
            Section <b>{w.section}</b>, {w.time_band.replace("_", " ")}, {w.quarter}: the model expected <b>{w.model_expected}</b> reported
            injury crashes. The prior-year count was <b>{w.baseline_prior_year_count}</b>. Observed in the test quarter: <b>{w.observed_in_test_quarter}</b>.
          </p>
          <table className="rp-table compact">
            <tbody>
              {Object.entries(w.features).map(([k, v]) => <tr key={k}><td>{k}</td><td>{v === null ? "unknown" : v}</td></tr>)}
            </tbody>
          </table>
        </>
      )}
      <ul className="rp-caveats">{res.caveats.map((c) => <li key={c}>{c}</li>)}</ul>
      <p className="rp-note">
        Reproduce: <code>python -m routeplanner.model.benchmark</code> (simulated) or{" "}
        <code>python -m routeplanner.model.benchmark --stats19 dft-road-casualty-statistics-collision-2021.csv … -2024.csv --district E08000035 --out routeplanner/data/model_comparison_leeds.json</code> (Leeds).
      </p>
    </div>
  );
}

// M01: the three sources stay apart.
export function DataSources() {
  return (
    <div className="rp-evidence">
      <p>{REGISTRY.note}</p>
      <div className="rp-sources">
        {REGISTRY.datasets.map((d) => (
          <article key={d.id} className="rp-source" data-kind={d.kind}>
            <header>
              <b>{d.label}</b>
              <span className="rp-pill">{d.kind.replace("_", " ")}</span>
            </header>
            <dl className="rp-dl">
              <dt>Origin</dt><dd>{d.origin}</dd>
              <dt>Licence</dt><dd>{d.licence}</dd>
              <dt>Region</dt><dd>{d.region}</dd>
              <dt>Coverage</dt><dd>{d.coverage.start ? `${d.coverage.start} to ${d.coverage.end}` : "not yet known"}</dd>
              <dt>Status</dt><dd>{d.status}</dd>
              <dt>Predictions</dt><dd>{d.predictions_enabled ? "enabled" : "disabled"}</dd>
            </dl>
            <p className="rp-note">{d.use}</p>
          </article>
        ))}
      </div>
    </div>
  );
}
