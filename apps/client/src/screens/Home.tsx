import { AnimatePresence, motion } from "motion/react";
import { ArrowDown, ArrowUp, ChevronRight, Clock, Eye, EyeOff, Gauge, Globe2, Layers, Plus, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { describeProfile, stripFlag } from "@umbra/xray-config";
import { AnimatedValue } from "../components/AnimatedValue";
import { Sparkline, ThroughputChart } from "../components/Charts";
import { ConnectOrb } from "../components/ConnectOrb";
import { DitherSkeleton } from "../components/Dither";
import { Card, EASE_OUT, Flag, Pill } from "../components/ui";
import {
  formatBytes,
  formatDuration,
  formatMbps,
  gradeLatency,
  LATENCY_LABEL,
  maskIp,
  splitBytes,
  splitSpeed,
  toMbps,
} from "../lib/format";
import { HISTORY_SECONDS, toggle, useConnection } from "../store/connection";
import { activeServers, useServers } from "../store/servers";
import { useSettings } from "../store/settings";
import { useUi } from "../store/ui";
import { lastDays, sumDays, useUsage } from "../store/usage";
import "./Home.css";

const STATUS: Record<string, { title: string; sub: string }> = {
  disconnected: { title: "Not connected", sub: "Tap to connect" },
  connecting: { title: "Connecting…", sub: "Securing your connection" },
  connected: { title: "Protected", sub: "" },
  disconnecting: { title: "Disconnecting…", sub: "" },
  error: { title: "Couldn't connect", sub: "" },
  unreachable: { title: "Server not answering", sub: "" },
};

function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

function Hero() {
  const state = useConnection((s) => s.state);
  const since = useConnection((s) => s.since);
  const error = useConnection((s) => s.error);
  const reachable = useConnection((s) => s.reachable);
  const now = useNow(state === "connected");
  // Connected on this device, but nothing gets through to the server
  const view = state === "connected" && reachable === false ? "unreachable" : state;
  const status = STATUS[view]!;
  const [size, setSize] = useState(() => (window.innerWidth < 380 ? 220 : 260));
  useEffect(() => {
    const on = () => setSize(window.innerWidth < 380 ? 220 : window.innerWidth >= 1280 ? 290 : 260);
    on();
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);

  return (
    <div className="hero">
      <ConnectOrb state={state} onToggle={() => void toggle()} size={size} />
      <div className="hero__status">
        <AnimatePresence mode="wait" initial={false}>
          <motion.h1
            key={view}
            className={`hero__title hero__title--${view}`}
            initial={{ opacity: 0, y: 10, filter: "blur(6px)" }}
            animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
            exit={{ opacity: 0, y: -10, filter: "blur(6px)" }}
            transition={{ duration: 0.35, ease: EASE_OUT }}
          >
            {status.title}
          </motion.h1>
        </AnimatePresence>
        <div className="hero__sub">
          {view === "unreachable" ? (
            <span className="hero__error">Nothing gets through. Is the server on, and can this network reach it?</span>
          ) : state === "connected" && since ? (
            <span className="hero__timer">{formatDuration(now - since)}</span>
          ) : state === "error" && error ? (
            <span className="hero__error">{error}</span>
          ) : (
            <span className="muted">{status.sub}</span>
          )}
        </div>
      </div>
      <ServerChip />
    </div>
  );
}

function ServerChip() {
  const servers = useServers((s) => s.servers);
  const selected = useServers((s) => s.selected);
  const activeTag = useConnection((s) => s.activeTag);
  const sessionServers = useConnection((s) => s.sessionServers);
  const state = useConnection((s) => s.state);
  const go = useUi((s) => s.go);
  const openAdd = useUi((s) => s.openAdd);

  if (!servers.length) {
    return (
      <motion.button type="button" className="chip chip--add" onClick={() => openAdd()} whileTap={{ scale: 0.97 }}>
        <Plus size={18} />
        Add your server
      </motion.button>
    );
  }

  const list = activeServers(servers, selected);
  const auto = selected === "auto" && list.length > 1;
  const current =
    auto && state === "connected" && activeTag
      ? servers.find((s) => s.id === sessionServers.find((x) => x.tag === activeTag)?.serverId)
      : list[0];
  const desc = current ? describeProfile(current.profile) : null;

  return (
    <motion.button
      type="button"
      className="chip"
      onClick={() => go("servers")}
      whileTap={{ scale: 0.97 }}
      layout
      transition={{ type: "spring", stiffness: 400, damping: 32 }}
    >
      {auto && !(state === "connected" && current) ? (
        <span className="chip__auto">
          <Sparkles size={16} />
        </span>
      ) : (
        <Flag code={current?.countryCode} size={26} />
      )}
      <span className="chip__text">
        <span className="chip__name">
          {auto ? (state === "connected" && current ? stripFlag(current.profile.name) : "Automatic") : stripFlag(current?.profile.name ?? "")}
        </span>
        <span className="chip__meta">
          {auto ? `Best of ${list.length} servers` : desc?.label}
          {current?.city ? ` · ${current.city}` : ""}
        </span>
      </span>
      <ChevronRight size={18} className="chip__chev" />
    </motion.button>
  );
}

function SpeedCard({ kind, delay }: { kind: "down" | "up"; delay: number }) {
  const speed = useConnection((s) => (kind === "down" ? s.speed.down : s.speed.up));
  const samples = useConnection((s) => s.samples);
  const peak = useConnection((s) => (kind === "down" ? s.peak.down : s.peak.up));
  const live = useConnection((s) => s.state === "connected");
  const connecting = useConnection((s) => s.state === "connecting");
  const values = useMemo(() => samples.map((x) => (kind === "down" ? x.down : x.up)), [samples, kind]);
  const color = kind === "down" ? "var(--series-down)" : "var(--series-up)";

  return (
    <Card className={`speed speed--${kind} ${live ? "" : "speed--idle"}`} delay={delay}>
      <div className="speed__head">
        <span className={`speed__icon speed__icon--${kind}`}>
          {kind === "down" ? <ArrowDown size={16} strokeWidth={2.4} /> : <ArrowUp size={16} strokeWidth={2.4} />}
        </span>
        <span className="eyebrow">{kind === "down" ? "Download" : "Upload"}</span>
      </div>
      <div className="speed__value">
        {connecting ? (
          <DitherSkeleton width="62%" height={34} radius={8} />
        ) : (
          <>
            <AnimatedValue className="num speed__num" value={live ? speed : 0} format={(v) => splitSpeed(v).value} />
            <AnimatedValue className="speed__unit" value={live ? speed : 0} format={(v) => splitSpeed(v).unit} stiffness={400} />
          </>
        )}
      </div>
      <div className="speed__meta faint">
        <AnimatedValue value={live ? toMbps(speed) : 0} format={formatMbps} /> · peak{" "}
        {splitSpeed(peak).value} {splitSpeed(peak).unit}
      </div>
      <Sparkline values={values} color={color} active={live} />
    </Card>
  );
}

function Tile({
  icon,
  label,
  children,
  foot,
  delay,
}: {
  icon: React.ReactNode;
  label: string;
  children: React.ReactNode;
  foot?: React.ReactNode;
  delay: number;
}) {
  return (
    <Card className="tile" delay={delay}>
      <div className="tile__label">
        {icon}
        <span>{label}</span>
      </div>
      <div className="tile__value">{children}</div>
      {foot && <div className="tile__foot">{foot}</div>}
    </Card>
  );
}

function Tiles() {
  const session = useConnection((s) => s.session);
  const latency = useConnection((s) => s.latency);
  const history = useConnection((s) => s.latencyHistory);
  const live = useConnection((s) => s.state === "connected");
  const days = useUsage((s) => s.days);
  const today = sumDays(days, lastDays(1));
  const grade = gradeLatency(live ? latency : null);
  const total = session.up + session.down;
  const t = splitBytes(total);
  const td = splitBytes(today.up + today.down);

  return (
    <div className="tiles">
      <Tile
        icon={<Layers size={15} />}
        label="This session"
        delay={0.18}
        foot={
          <>
            <span className="dot dot--down" /> {formatBytes(session.down)} <span className="dot dot--up" />{" "}
            {formatBytes(session.up)}
          </>
        }
      >
        <AnimatedValue className="num" value={total} format={(v) => splitBytes(v).value} />
        <span className="tile__unit">{t.unit}</span>
      </Tile>
      <Tile
        icon={<Gauge size={15} />}
        label="Latency"
        delay={0.22}
        foot={
          live && latency != null ? (
            <Pill tone={grade === "excellent" || grade === "good" ? "accent" : grade === "fair" ? "warn" : "danger"}>
              {LATENCY_LABEL[grade]}
            </Pill>
          ) : (
            <span className="faint">{live ? "Measuring…" : "Not connected"}</span>
          )
        }
      >
        {live && latency != null ? (
          <>
            <AnimatedValue className="num" value={latency} format={(v) => Math.round(v).toString()} />
            <span className="tile__unit">ms</span>
          </>
        ) : live ? (
          <DitherSkeleton width={78} height={28} radius={7} />
        ) : (
          <span className="num faint">—</span>
        )}
        <LatencyBars values={history} />
      </Tile>
      <Tile
        icon={<Clock size={15} />}
        label="Today"
        delay={0.26}
        foot={<span className="faint">{Math.round(today.seconds / 60)} min protected</span>}
      >
        <AnimatedValue className="num" value={today.up + today.down} format={(v) => splitBytes(v).value} />
        <span className="tile__unit">{td.unit}</span>
      </Tile>
    </div>
  );
}

function LatencyBars({ values }: { values: number[] }) {
  const v = values.slice(-12);
  const max = Math.max(...v.filter((x) => x > 0), 200);
  return (
    <span className="lbars" aria-hidden>
      {Array.from({ length: 12 }, (_, i) => {
        const x = v[i - (12 - v.length)];
        const h = x == null ? 3 : x < 0 ? 18 : 3 + (x / max) * 15;
        return (
          <motion.span
            key={i}
            className={`lbars__bar ${x != null && x < 0 ? "lbars__bar--fail" : ""} ${x == null ? "lbars__bar--empty" : ""}`}
            initial={false}
            animate={{ height: h }}
            transition={{ type: "spring", stiffness: 300, damping: 24 }}
          />
        );
      })}
    </span>
  );
}

function Location() {
  const exit = useConnection((s) => s.exit);
  const loading = useConnection((s) => s.exitLoading);
  const state = useConnection((s) => s.state);
  const hideIp = useSettings((s) => s.hideIp);
  const set = useSettings((s) => s.set);
  const on = state === "connected";

  return (
    <Card className="loc" delay={0.3}>
      <div className="loc__globe">
        <Globe2 size={22} />
        {on && <span className="loc__ping" />}
      </div>
      <div className="loc__text">
        <span className="eyebrow">{on ? "Websites see you in" : "Your location"}</span>
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={on ? (exit?.ip ?? (loading ? "loading" : "unknown")) : "off"}
            className="loc__place"
            initial={{ opacity: 0, x: 8 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -8 }}
            transition={{ duration: 0.3 }}
          >
            {on ? (
              exit ? (
                <>
                  <Flag code={exit.countryCode} size={20} />
                  <span>{[exit.city, exit.country].filter(Boolean).join(", ") || exit.ip}</span>
                </>
              ) : loading ? (
                <span className="loc__skel">
                  <DitherSkeleton width={22} height={22} radius={11} />
                  <DitherSkeleton width={150} height={16} radius={5} />
                </span>
              ) : (
                <span className="faint">Unknown</span>
              )
            ) : (
              <span className="muted">Visible to your network – connect to hide it</span>
            )}
          </motion.div>
        </AnimatePresence>
        {on && exit && (
          <span className="loc__ip mono faint">
            {hideIp ? maskIp(exit.ip) : exit.ip}
            {exit.isp ? ` · ${exit.isp}` : ""}
          </span>
        )}
      </div>
      {on && exit && (
        <button
          type="button"
          className="icon-btn"
          aria-label={hideIp ? "Show IP address" : "Hide IP address"}
          onClick={() => set({ hideIp: !hideIp })}
        >
          {hideIp ? <Eye size={17} /> : <EyeOff size={17} />}
        </button>
      )}
    </Card>
  );
}

function TrafficCard() {
  const samples = useConnection((s) => s.samples);
  const live = useConnection((s) => s.state === "connected");
  return (
    <Card
      className="traffic"
      delay={0.14}
      title="Live traffic"
      action={
        <span className="traffic__legend">
          <span>
            <span className="dot dot--down" /> Down
          </span>
          <span>
            <span className="dot dot--up" /> Up
          </span>
        </span>
      }
    >
      <ThroughputChart samples={samples} seconds={HISTORY_SECONDS} live={live} />
    </Card>
  );
}

export function Home() {
  return (
    <div className="home">
      <section className="home__hero">
        <Hero />
      </section>
      <section className="home__stats">
        <div className="speeds">
          <SpeedCard kind="down" delay={0.06} />
          <SpeedCard kind="up" delay={0.1} />
        </div>
        <TrafficCard />
        <Tiles />
        <Location />
      </section>
    </div>
  );
}
