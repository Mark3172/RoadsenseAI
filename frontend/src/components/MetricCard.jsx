import React from "react";

// Single number highlight used across the dashboards (renders the .sw-kpi
// card so it participates in the shared KPI grid). The accent colour tints the
// icon badge, the corner glow and the value.
export default function MetricCard({ label, value, unit, accent, Icon, hint }) {
  return (
    <div className="sw-kpi" style={{ "--k": accent || "var(--gold)" }}>
      {Icon && <span className="sw-kpi-ic" aria-hidden="true"><Icon size={16} /></span>}
      <div className="l">{label}</div>
      <div className="v" style={accent ? { color: accent } : undefined}>
        {value}
        {unit && <span className="sw-unit">{unit}</span>}
      </div>
      {hint && <small className="sw-kpi-hint">{hint}</small>}
    </div>
  );
}
