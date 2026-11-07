import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { useEffect } from "react";
import { Aurora } from "./components/Aurora";
import { Logo, Nav } from "./components/Nav";
import { Toasts } from "./components/ui";
import { DEMO_LINKS, demoUsageDays } from "./lib/engine/mock";
import { isTauri } from "./lib/engine/tauri";
import { Home } from "./screens/Home";
import { AddServerSheet, Servers } from "./screens/Servers";
import { Settings } from "./screens/Settings";
import { Usage } from "./screens/Usage";
import { connect, initEngine, useConnection } from "./store/connection";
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
      void initEngine().then(() => {
        if (q.has("connect")) void connect();
      });
      return;
    }
    void initEngine();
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
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={screen}
                className="screen"
                initial={{ opacity: 0, y: 14, filter: "blur(6px)" }}
                animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                exit={{ opacity: 0, y: -8, filter: "blur(6px)" }}
                transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
              >
                <Screen />
              </motion.div>
            </AnimatePresence>
          </main>
        </div>
        <AddServerSheet />
        <Toasts />
      </div>
    </MotionConfig>
  );
}
