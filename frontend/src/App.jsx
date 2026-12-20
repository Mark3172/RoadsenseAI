import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { getVideos, backendUp } from "./api.js";
import { useSettings } from "./settings.js";
import Sidebar from "./components/Sidebar.jsx";
import AppHeader from "./components/AppHeader.jsx";
import LiveCommandCenter from "./pages/LiveCommandCenter.jsx";
import IncidentReplay from "./pages/IncidentReplay.jsx";
import Analytics from "./pages/Analytics.jsx";
import WhatIfSimulator from "./pages/WhatIfSimulator.jsx";
import AlertCenter from "./pages/AlertCenter.jsx";
import SettingsPage from "./pages/Settings.jsx";
import Videos from "./pages/Videos.jsx";
import Home from "./pages/Home.jsx";
import AnalyzeVideo from "./pages/AnalyzeVideo.jsx";
import RoutePlanner from "./pages/RoutePlanner.jsx";

export const SettingsContext = createContext(null);
export const useSettingsCtx = () => useContext(SettingsContext);

const NAV = [
  {
    label: "Monitor",
    items: [
      { id: "home", label: "Home" },
      { id: "command", label: "Live Detection" },
      { id: "replay", label: "Incident Replay" },
      { id: "videos", label: "Videos" },
      { id: "analyze", label: "Analyze Video" },
      { id: "analytics", label: "Analytics" },
    ],
  },
  {
    label: "Plan",
    items: [{ id: "routes", label: "Safer Routes" }],
  },
  {
    label: "Tools",
    items: [
      { id: "simulator", label: "What-If Simulator" },
      { id: "alerts", label: "Alert Center" },
      { id: "settings", label: "System Settings" },
    ],
  },
];

const PAGE_IDS = new Set(NAV.flatMap((g) => g.items).map(({ id }) => id));
const PAGE_ALIASES = {
  "live-command-center": "command",
  "live-detection": "command",
  "safety-analytics": "analytics",
  "incident-replay": "replay",
  "alert-center": "alerts",
  "upload": "analyze",
  "route-planner": "routes",
  "safer-routes": "routes",
};
const pageFromPath = () => {
  const id = window.location.pathname.replace(/^\/+|\/+$/g, "");
  const page = PAGE_ALIASES[id] || id;
  return PAGE_IDS.has(page) ? page : "home";
};

class SafetyErrorBoundary extends React.Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error, info) {
    console.error("Safety page rendering failed", error, info);
  }

  render() {
    if (this.state.failed) {
      return (
        <div className="sw-empty--panel">
          <div>This view hit an error</div>
          <small>Return to Home and try again.</small>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const [page, setPage] = useState(pageFromPath);
  const [menu, setMenu] = useState(false);
  const [videos, setVideos] = useState([]);
  const [backend, setBackend] = useState(null);
  const [settings, updateSettings] = useSettings();
  const [focusVideo, setFocusVideo] = useState(null);
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem("rs-side-collapsed") === "1"; } catch { return false; }
  });
  const toggleCollapsed = () => setCollapsed((c) => {
    try { localStorage.setItem("rs-side-collapsed", c ? "0" : "1"); } catch { /* private mode */ }
    return !c;
  });
  const navGroup = NAV.find((g) => g.items.some((i) => i.id === page)) || NAV[0];
  const navItem = navGroup.items.find((i) => i.id === page) || navGroup.items[0];

  const reloadVideos = useCallback(() => getVideos().then(setVideos), []);

  useEffect(() => {
    reloadVideos();
    const ping = () => backendUp().then((h) => setBackend(h || { ok: false }));
    ping();
    const t = setInterval(ping, 15000);
    return () => clearInterval(t);
  }, [reloadVideos]);

  useEffect(() => {
    const onPopState = () => setPage(pageFromPath());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const go = (p) => {
    setPage(p);
    setMenu(false);
    if (p !== "videos") window.history.pushState({}, "", `/${p}`);
    window.scrollTo(0, 0);
  };

  return (
    <SettingsContext.Provider value={[settings, updateSettings]}>
      <div className="sw rs-shell" data-collapsed={collapsed ? "1" : "0"}>
        <div className="rs-ambient" aria-hidden="true"><i /><i /><i /></div>
        <Sidebar
          groups={NAV} page={page} onGo={go}
          open={menu} onClose={() => setMenu(false)}
          collapsed={collapsed} onToggleCollapsed={toggleCollapsed}
          backend={backend} clipCount={videos.length}
        />
        <div className="rs-main">
        <AppHeader group={navGroup.label} label={navItem.label} page={page} onMenu={() => setMenu(true)} backend={backend} />
        <main className="sw-body">
          <div className="sw-page" key={page}>
            <SafetyErrorBoundary>
              {page === "home" && <Home videos={videos} onNavigate={go} />}
              {page === "command" && <LiveCommandCenter videos={videos} initialVideoId={focusVideo} onNavigate={go} />}
              {page === "analyze" && (
                <AnalyzeVideo
                  onVideosChanged={reloadVideos}
                  onOpenVideo={(id) => { setFocusVideo(id); reloadVideos().then(() => go("command")); }}
                />
              )}
              {page === "replay" && <IncidentReplay videos={videos} initialVideoId={focusVideo} />}
              {page === "videos" && <Videos videos={videos} onOpen={(id, target) => { setFocusVideo(id); go(target || "command"); }} />}
              {page === "analytics" && <Analytics videos={videos} />}
              {page === "simulator" && <WhatIfSimulator videos={videos} />}
              {page === "alerts" && <AlertCenter videos={videos} />}
              {page === "settings" && <SettingsPage videos={videos} />}
              {page === "routes" && <RoutePlanner />}
            </SafetyErrorBoundary>
          </div>
        </main>
        </div>
      </div>
    </SettingsContext.Provider>
  );
}