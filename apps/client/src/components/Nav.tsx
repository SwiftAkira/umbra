import { motion } from "motion/react";
import { ArrowUpCircle, ChartColumn, Server, SlidersHorizontal } from "lucide-react";
import { useId, type ReactNode } from "react";
import { scrollBehavior } from "../lib/media";
import { useConnection } from "../store/connection";
import { useUi, type Screen } from "../store/ui";
import { installNow, useUpdates } from "../store/updates";
import { useSettings } from "../store/settings";
import { SPRING } from "./ui";
import "./Nav.css";

const ITEMS: { id: Screen; label: string; icon: ReactNode }[] = [
  { id: "home", label: "Home", icon: <EclipseMark /> },
  { id: "servers", label: "Servers", icon: <Server size={20} /> },
  { id: "usage", label: "Usage", icon: <ChartColumn size={20} /> },
  { id: "settings", label: "Settings", icon: <SlidersHorizontal size={20} /> },
];

/** The Home tab's icon: a tiny eclipse that follows the connection, like the big one */
function EclipseMark() {
  const state = useConnection((s) => s.state);
  const bad = useConnection((s) => s.state === "connected" && s.reachable === false);
  const t = state === "connected" ? 1 : state === "connecting" ? 0.7 : 0;
  const id = `mark-${useId().replace(/[^a-zA-Z0-9-]/g, "")}`;
  return (
    <svg viewBox="0 0 24 24" width="21" height="21" aria-hidden>
      <defs>
        <mask id={id}>
          <rect width="24" height="24" fill="#fff" />
          <motion.circle
            r="6.4"
            fill="#000"
            initial={false}
            animate={{ cx: 12 + 6.4 * (1 - t), cy: 12 - 4.8 * (1 - t) }}
            transition={{ type: "spring", stiffness: 160, damping: 20 }}
          />
        </mask>
      </defs>
      <motion.circle
        cx="12"
        cy="12"
        r="8"
        mask={`url(#${id})`}
        initial={false}
        animate={{ fill: bad ? "var(--danger)" : t === 1 ? "var(--accent)" : "currentColor" }}
        transition={{ duration: 0.6 }}
      />
    </svg>
  );
}

/** Desktop sidebar: a downloaded update waits here, like in Wave */
function UpdatePill() {
  const status = useUpdates((s) => s.status);
  const version = useUpdates((s) => s.version);
  const progress = useUpdates((s) => s.progress);
  if (status === "downloading" || status === "installing") {
    return (
      <div className="nav__update nav__update--busy" role="status">
        <span>{status === "installing" ? "Installing the update…" : `Downloading Umbra ${version ?? ""}`}</span>
        {status === "downloading" && (
          <span className="nav__update-bar">
            <i style={{ width: `${Math.round((progress ?? 0) * 100)}%` }} />
          </span>
        )}
      </div>
    );
  }
  if (status !== "ready" && status !== "available") return null;
  return (
    <motion.button
      type="button"
      className="nav__update"
      onClick={() => void installNow()}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      whileTap={{ scale: 0.97 }}
      title={version ? `Umbra ${version}` : undefined}
    >
      <ArrowUpCircle size={18} />
      <span>
        <b>{status === "ready" ? "Update ready" : `Umbra ${version} is out`}</b>
        <small>{status === "ready" ? "Restart to install" : "Update now"}</small>
      </span>
    </motion.button>
  );
}

/**
 * Phones: the sidebar is a tab bar there, so a downloaded update waits just above it
 * (Wave asks "Update Wave" the same way). Tapping installs it; Android may ask once.
 */
export function UpdateBanner() {
  const status = useUpdates((s) => s.status);
  const version = useUpdates((s) => s.version);
  const android = useUpdates((s) => s.android);
  if (!android || (status !== "ready" && status !== "installing")) return null;
  const busy = status === "installing";
  return (
    <motion.button
      type="button"
      className="nav__update update-banner"
      onClick={() => void installNow()}
      disabled={busy}
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      whileTap={{ scale: 0.97 }}
    >
      <ArrowUpCircle size={18} />
      <span>
        <b>{busy ? "Installing the update…" : "Update ready"}</b>
        <small>{busy ? "Umbra reopens its connection when it's done" : `Umbra ${version ?? ""} · tap to install`}</small>
      </span>
    </motion.button>
  );
}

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
  const expert = useSettings((s) => s.expert);
  // Simple: three places, plain names
  const items = expert
    ? ITEMS
    : ITEMS.filter((it) => it.id !== "usage").map((it) => (it.id === "servers" ? { ...it, label: "Locations" } : it));
  const screen = useUi((s) => s.screen);
  const go = useUi((s) => s.go);
  const state = useConnection((s) => s.state);
  const unreachable = useConnection((s) => s.state === "connected" && s.reachable === false);
  const signup = useConnection((s) => s.purpose === "onboarding");

  return (
    <nav className="nav" aria-label="Main">
      <div className="nav__brand">
        <Logo />
      </div>
      <ul className="nav__list">
        {items.map((it) => {
          const active = it.id === screen;
          return (
            <li key={it.id}>
              <button
                type="button"
                className={`nav__item ${active ? "nav__item--on" : ""}`}
                onClick={() => {
                  if (!active) go(it.id);
                  else document.getElementById("main")?.scrollTo({ top: 0, behavior: scrollBehavior() });
                }}
                aria-current={active ? "page" : undefined}
              >
                {active && <motion.span layoutId="nav-pill" className="nav__pill" transition={SPRING} />}
                <span className="nav__icon" aria-hidden>{it.icon}</span>
                <span className="nav__label">{it.label}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="nav__bottom">
        <UpdatePill />
        <div className="nav__foot">
          <span className={`nav__status nav__status--${unreachable ? "error" : state}`} />
          <span>
            {unreachable
              ? "Server not answering"
              : signup && state === "connected" ? "Sign-up connection"
              : state === "connected" ? "Protected"
              : state === "connecting" ? "Connecting…"
              : state === "disconnecting" ? "Disconnecting…"
              : state === "error" ? "Not connected" : "Not protected"}
          </span>
        </div>
      </div>
    </nav>
  );
}
