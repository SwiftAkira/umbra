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

export function Logo({ compact = false }: { compact?: boolean }) {
  const on = useConnection((s) => s.state === "connected");
  const gid = `logo-${useId().replace(/:/g, "")}`;
  return (
    <div className={`logo ${on ? "logo--on" : ""}`}>
      <svg viewBox="0 0 32 32" width="28" height="28" aria-hidden>
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="var(--oat-200)" />
            <stop offset="100%" stopColor="var(--oat-500)" />
          </linearGradient>
        </defs>
        <path d="M16 2.5 4.5 7v8.2c0 7 4.9 12.3 11.5 14.3 6.6-2 11.5-7.3 11.5-14.3V7L16 2.5Z" fill={`url(#${gid})`} opacity="0.18" />
        <path
          d="M16 2.5 4.5 7v8.2c0 7 4.9 12.3 11.5 14.3 6.6-2 11.5-7.3 11.5-14.3V7L16 2.5Z"
          fill="none"
          stroke={`url(#${gid})`}
          strokeWidth="1.6"
        />
        <motion.path
          d="M10.5 16.5 14.2 20l7.3-8"
          fill="none"
          stroke="var(--accent)"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          initial={false}
          animate={{ pathLength: on ? 1 : 0.0001, opacity: on ? 1 : 0 }}
          transition={{ duration: 0.6 }}
        />
        {!on && <circle cx="16" cy="16" r="2.6" fill="var(--oat-300)" />}
      </svg>
      {!compact && (
        <span className="logo__word">
          cn<span>vpn</span>
        </span>
      )}
    </div>
  );
}

export function Nav() {
  const screen = useUi((s) => s.screen);
  const go = useUi((s) => s.go);
  const state = useConnection((s) => s.state);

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
        <span className={`nav__status nav__status--${state}`} />
        <span>
          {state === "connected"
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
