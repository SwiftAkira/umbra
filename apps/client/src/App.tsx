import { MotionConfig, motion } from "motion/react";
import { useEffect, useRef, type ReactNode } from "react";
import { Aurora } from "./components/Aurora";
import { Logo, Nav, UpdateBanner } from "./components/Nav";
import { Toasts } from "./components/ui";
import { useDitherReveal } from "./lib/dissolve";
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
          <main className="main">
            <header className="mobile-top">
              <Logo />
            </header>
            <ScreenView key={screen}>
              <Screen />
            </ScreenView>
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

/**
 * Screens switch straight away: the new one rises a few pixels while its
 * content develops in through an ordered-dither pattern (~0.3 s).
 */
function ScreenView({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useDitherReveal(ref);
  return (
    <motion.div
      ref={ref}
      className="screen"
      initial={{ y: 6 }}
      animate={{ y: 0 }}
      transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
    >
      {children}
    </motion.div>
  );
}
