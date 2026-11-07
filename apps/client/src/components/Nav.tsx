import { motion } from "motion/react";
import { ChartColumn, House, Server, SlidersHorizontal } from "lucide-react";
import { useId, type ReactNode } from "react";
import { useConnection } from "../store/connection";
import { useUi, type Screen } from "../store/ui";
import { SPRING } from "./ui";
import "./Nav.css";

const ITEMS: { id: Screen; label: string; icon: ReactNode }[] = [
  { id: "home", label: "Home", icon: <House size={20} /> },
  { id: "servers", label: "Servers", icon: <Server size={20} /> },
  { id: "usage", label: "Usage", icon: <ChartColumn size={20} /> },
  { id: "settings", label: "Settings", icon: <SlidersHorizontal size={20} /> },
];

/** Eclipse mark: a crescent of light around the umbra (the shadow's core). */
export function Logo({ compact = false }: { compact?: boolean }) {
  const on = useConnection((s) => s.state === "connected");
  const mid = `logo-${useId().replace(/[^a-zA-Z0-9-]/g, "")}`;
  return (
    <div className={`logo ${on ? "logo--on" : ""}`}>
      <svg viewBox="0 0 32 32" width="28" height="28" aria-hidden>
        <defs>
          <mask id={mid}>
            <rect width="32" height="32" fill="#fff" />
            <motion.circle
              r="10.4"
              fill="#000"
              initial={false}
              animate={{ cx: on ? 19.6 : 18.2, cy: on ? 12.4 : 13.8 }}
              transition={{ duration: 1.2, ease: [0.16, 1, 0.3, 1] }}
            />
          </mask>
        </defs>
        <circle cx="16" cy="16" r="11.6" fill="none" stroke="var(--oat-500)" strokeOpacity="0.45" strokeWidth="1" />
        <motion.circle
          cx="16"
          cy="16"
          r="11.6"
          mask={`url(#${mid})`}
          initial={false}
          animate={{ fill: on ? "var(--accent)" : "var(--oat-300)" }}
          transition={{ duration: 0.8 }}
        />
      </svg>
      {!compact && <span className="logo__word">umbra</span>}
    </div>
  );
}

export function Nav() {
  const screen = useUi((s) => s.screen);
  const go = useUi((s) => s.go);
  const state = useConnection((s) => s.state);
  const unreachable = useConnection((s) => s.state === "connected" && s.reachable === false);

  return (
    <nav className="nav" aria-label="Main">
      <div className="nav__brand">
        <Logo />
      </div>
      <ul className="nav__list">
        {ITEMS.map((it) => {
          const active = it.id === screen;
          return (
            <li key={it.id}>
              <button
                type="button"
                className={`nav__item ${active ? "nav__item--on" : ""}`}
                onClick={() => go(it.id)}
                aria-current={active ? "page" : undefined}
              >
                {active && <motion.span layoutId="nav-pill" className="nav__pill" transition={SPRING} />}
                <span className="nav__icon">{it.icon}</span>
                <span className="nav__label">{it.label}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="nav__foot">
        <span className={`nav__status nav__status--${unreachable ? "error" : state}`} />
        <span>
          {unreachable
            ? "Server not answering"
            : state === "connected"
            ? "Protected"
            : state === "connecting"
              ? "Connecting…"
              : state === "error"
                ? "Not connected"
                : "Not protected"}
        </span>
      </div>
    </nav>
  );
}
