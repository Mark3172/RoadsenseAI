import React from "react";
import {
  Radar, Home, RadioTower, History, Clapperboard, UploadCloud, BarChart3, Route,
  SlidersHorizontal, BellRing, Settings, ChevronsLeft, ChevronsRight, Cpu, X,
} from "lucide-react";

export const NAV_ICONS = {
  home: Home,
  command: RadioTower,
  replay: History,
  videos: Clapperboard,
  analyze: UploadCloud,
  analytics: BarChart3,
  routes: Route,
  simulator: SlidersHorizontal,
  alerts: BellRing,
  settings: Settings,
};

// Left app sidebar: brand, grouped navigation with icons, and a small live
// status card for the backend and detection engine. Collapses to an icon rail
// on desktop and becomes a slide-in drawer on phones.
export default function Sidebar({ groups, page, onGo, open, onClose, collapsed, onToggleCollapsed, backend, clipCount }) {
  const online = backend?.ok === true;
  const checking = backend === null;
  return (
    <>
      <div className="rs-scrim" data-open={open ? "1" : "0"} onClick={onClose} aria-hidden="true" />
      <aside className="rs-side" data-open={open ? "1" : "0"} data-collapsed={collapsed ? "1" : "0"} aria-label="Sidebar">
        <div className="rs-side-brand">
          <div className="sw-crest" aria-hidden="true"><Radar size={19} /></div>
          <div className="rs-brand-name">
            <b>RoadSense AI</b>
            <small>Road safety vision</small>
          </div>
          <button className="rs-side-close" onClick={onClose} aria-label="Close navigation menu"><X size={16} /></button>
        </div>

        <nav className="rs-side-nav" id="rs-nav" aria-label="Primary navigation">
          {groups.map((g) => (
            <div className="rs-side-group" key={g.label}>
              <span className="rs-side-label">{g.label}</span>
              {g.items.map(({ id, label }) => {
                const Icon = NAV_ICONS[id] || Home;
                return (
                  <button
                    key={id}
                    data-on={page === id ? "1" : "0"}
                    onClick={() => onGo(id)}
                    title={collapsed ? label : undefined}
                    aria-current={page === id ? "page" : undefined}
                  >
                    <span className="ic"><Icon size={17} aria-hidden="true" /></span>
                    <span className="tx">{label}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="rs-side-status" data-state={checking ? "checking" : online ? "online" : "offline"}>
          <div className="rs-side-status-h">
            <Cpu size={14} aria-hidden="true" />
            <span className="tx">Detection engine</span>
            <i className="led" aria-hidden="true" />
          </div>
          <dl className="tx">
            <div><dt>Backend</dt><dd>{checking ? "Checking…" : online ? "Online" : "Offline · saved results"}</dd></div>
            <div><dt>Rules</dt><dd>{online ? (backend.prolog ? "SWI-Prolog" : "Python fallback") : "—"}</dd></div>
            <div><dt>Clips</dt><dd>{clipCount}</dd></div>
          </dl>
        </div>

        <button className="rs-side-collapse" onClick={onToggleCollapsed} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
          {collapsed ? <ChevronsRight size={16} /> : <ChevronsLeft size={16} />}
          <span className="tx">Collapse</span>
        </button>
      </aside>
    </>
  );
}
