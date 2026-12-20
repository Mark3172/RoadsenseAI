import React, { useEffect, useState } from "react";
import { Menu, Activity, CloudOff } from "lucide-react";
import { NAV_ICONS } from "./Sidebar.jsx";

const useClock = () => {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
};

// Sticky header above every page: breadcrumb with the page icon, a live clock
// and the engine status pill. Holds the burger that opens the sidebar on phones.
export default function AppHeader({ group, label, page, onMenu, backend }) {
  const now = useClock();
  const Icon = NAV_ICONS[page];
  const online = backend?.ok === true;
  return (
    <header className="rs-header">
      <button className="sw-burger" onClick={onMenu} aria-label="Open navigation menu" aria-controls="rs-nav">
        <Menu size={17} />
      </button>
      <div className="rs-crumb">
        {Icon && <span className="rs-crumb-ic"><Icon size={16} aria-hidden="true" /></span>}
        <span className="rs-crumb-g">{group}</span>
        <span className="rs-crumb-sep" aria-hidden="true">/</span>
        <b>{label}</b>
      </div>
      <div className="rs-header-right">
        <span className="rs-clock" aria-label="Local time">
          <b>{now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</b>
          <small>{now.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}</small>
        </span>
        <span className="rs-pill" data-state={backend === null ? "checking" : online ? "online" : "offline"}>
          {online || backend === null ? <Activity size={13} aria-hidden="true" /> : <CloudOff size={13} aria-hidden="true" />}
          {backend === null ? "Connecting" : online ? "Engine live" : "Offline mode"}
        </span>
      </div>
    </header>
  );
}
