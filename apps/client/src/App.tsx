import { MotionConfig } from "motion/react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { Aurora } from "./components/Aurora";
import { Logo, Nav, UpdateBanner } from "./components/Nav";
import { Toasts } from "./components/ui";
import { DEMO_LINKS, demoUsageDays } from "./lib/engine/mock";
import { isTauri } from "./lib/engine/tauri";
import { Home } from "./screens/Home";
import { CloudSheet } from "./screens/Cloud";
import { AddServerSheet, Servers } from "./screens/Servers";
import { Settings } from "./screens/Settings";
import { Usage } from "./screens/Usage";
import { initAccount } from "./store/account";
import { connect, initEngine, useConnection } from "./store/connection";
import { initUpdates } from "./store/updates";
import { useServers } from "./store/servers";
import { useUi } from "./store/ui";
import { useUsage } from "./store/usage";
import { useSettings } from "./store/settings";
import "./App.css";

const SCREENS = { home: Home, servers: Servers, usage: Usage, settings: Settings };

export function App() {
  const screen = useUi((s) => s.screen);
  const state = useConnection((s) => s.state);
  const Screen = SCREENS[screen];
  const main = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    main.current?.scrollTo({ top: 0, behavior: "auto" });
  }, [screen]);
  const accent = useSettings((s) => s.accent);

  useEffect(() => {
    document.documentElement.dataset.accent = accent;
  }, [accent]);

  useEffect(() => {
    // Browser preview helpers: ?demo seeds example servers, ?connect connects right away
    if (!isTauri()) {
      const q = new URLSearchParams(location.search);
      if (q.has("demo") && useServers.getState().servers.length === 0) {
        useServers.getState().addFromText(DEMO_LINKS.join("\n"));
        if (!Object.keys(useUsage.getState().days).length) useUsage.setState({ days: demoUsageDays() });
      }
      if (q.get("screen")) useUi.getState().go(q.get("screen") as never);
      if (q.has("cloud")) useUi.getState().openCloud((q.get("cloud") || "welcome") as never);
      void initEngine().then(() => {
        initAccount();
        if (q.has("connect")) void connect();
      });
      initUpdates(false);
      return;
    }
    void initEngine().then(() => {
      initAccount();
      initUpdates(useConnection.getState().caps?.mobile ?? true);
    });
  }, []);

  return (
    <MotionConfig reducedMotion="user">
      <div className={`app app--${state}`}>
        <Aurora state={state} />
        <div className="shell">
          <Nav />
          <main ref={main} className="main" id="main">
            <header className="mobile-top">
              <Logo />
            </header>
            <div className="screen" key={screen}>
              <Screen />
            </div>
          </main>
        </div>
        <AddServerSheet />
        <CloudSheet />
        <UpdateBanner />
        <Toasts />
      </div>
    </MotionConfig>
  );
}
