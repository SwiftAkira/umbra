import { AnimatePresence, motion } from "motion/react";
import { ArrowDown, ArrowUp, ChevronRight, ClipboardPaste, Clock, Eye, EyeOff, Gauge, Layers, ShieldHalf, Sparkles, Timer } from "lucide-react";
import { useEffect, useState } from "react";
import { describeProfile, stripFlag } from "@umbra/xray-config";
import { AnimatedValue } from "../components/AnimatedValue";
import { ThroughputChart } from "../components/Charts";
import { DitherSkeleton } from "../components/Dither";
import { Eclipse, type EclipseView } from "../components/Eclipse";
import { Card, EASE_OUT, Flag, Pill } from "../components/ui";
import { readClipboard } from "../lib/clipboard";
import { formatBytes, formatDuration, gradeLatency, LATENCY_LABEL, maskIp, splitBytes, splitSpeed } from "../lib/format";
import { haptic } from "../lib/haptics";
import type { ExitInfo } from "../lib/exitInfo";
import { crackdownOn, crackdownSentence } from "../lib/account/crackdown";
import { useCrackdown } from "../store/crackdown";
import { connect, disconnect, HISTORY_SECONDS, useConnection } from "../store/connection";
import { activeServers, baseName, groupServers, useServers } from "../store/servers";
import { useAccount } from "../store/account";
import { useSettings } from "../store/settings";
import { toast } from "../store/toast";
import { useUi } from "../store/ui";
import { lastDays, sumDays, useUsage } from "../store/usage";
import "./Home.css";

const TITLE: Record<EclipseView, string> = {
  empty: "Add your server",
  disconnected: "Not protected",
  connecting: "Connecting…",
  connected: "Protected",
  unreachable: "Server not answering",
  disconnecting: "Disconnecting…",
  error: "Couldn't connect",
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

function useView(): EclipseView {
  const hasServers = useServers((s) => s.servers.length > 0);
  const state = useConnection((s) => s.state);
  const reachable = useConnection((s) => s.reachable);
  if (!hasServers && (state === "disconnected" || state === "error")) return "empty";
  // Connected on this device, but nothing gets through to the server
  if (state === "connected" && reachable === false) return "unreachable";
  return state;
}

/* ------------------------------------------------------------------ */
/* The hero: the eclipse, and the three things you want to know         */
/* ------------------------------------------------------------------ */

function Hero() {
  const view = useView();
  const cloud = useAccount((s) => s.apiUrl.trim() !== "");
  const signup = useConnection((s) => s.purpose === "onboarding");
  const title = view === "empty" && cloud ? "Get started" : view === "connected" && signup ? "Sign-up connection" : TITLE[view];
  return (
    <div className={`hero hero--${view}`}>
      <Eclipse view={view} onConnect={() => void connect()} onDisconnect={() => void disconnect()} />
      <div className="hero__status">
        <AnimatePresence mode="wait" initial={false}>
          <motion.h1
            key={title}
            className={`hero__title hero__title--${view}`}
            initial={{ opacity: 0, y: 10, filter: "blur(6px)" }}
            animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
            exit={{ opacity: 0, y: -10, filter: "blur(6px)" }}
            transition={{ duration: 0.32, ease: EASE_OUT }}
          >
            {title}
          </motion.h1>
        </AnimatePresence>
        <Whereabouts view={view} />
      </div>
      {view === "empty" ? (
        <FirstRun />
      ) : (
        <>
          <Vitals view={view} />
          <Route view={view} />
          <CrackdownNote />
        </>
      )}
    </div>
  );
}

/** Crackdown mode: one calm sentence on what's going on and that Umbra handles it */
function CrackdownNote() {
  const crackdown = useCrackdown((s) => s.crackdown);
  const now = useNow(crackdown !== null); // so it goes away when the time is up
  if (!crackdownOn(crackdown, now)) return null;
  return (
    <p className="crackdown" role="status">
      <ShieldHalf size={15} aria-hidden />
      <span>{crackdownSentence(crackdown)}</span>
    </p>
  );
}

const place = (x: ExitInfo) => [x.city, x.country].filter(Boolean).join(", ") || x.ip;

/** Where websites think you are: your real place when unprotected, the server's when protected */
function Whereabouts({ view }: { view: EclipseView }) {
  const exit = useConnection((s) => s.exit);
  const here = useConnection((s) => s.here);
  const loading = useConnection((s) => s.exitLoading);
  const error = useConnection((s) => s.error);
  const cloud = useAccount((s) => s.apiUrl.trim() !== "");
  const signup = useConnection((s) => s.purpose === "onboarding");

  let content: React.ReactNode;
  let key: string;
  if (view === "empty") {
    key = "empty";
    content = (
      <span className="where__note">
        {cloud
          ? "Umbra Cloud's servers keep working where VPNs are blocked. Or use your own server."
          : "Paste the links your server printed, and you're ready to go."}
      </span>
    );
  } else if (signup && (view === "connected" || view === "connecting")) {
    key = "signup";
    content = (
      <span className="where__note">
        Through a sign-up server: only Umbra's own pages work, just enough to sign up and pay. Your own servers take over
        once they're ready.
      </span>
    );
  } else if (view === "unreachable") {
    key = "unreachable";
    content = <span className="where__note where__note--bad">Nothing gets through the VPN. Is the server on, and can this network reach it?</span>;
  } else if (view === "error") {
    key = `error-${error}`;
    content = <span className="where__note where__note--bad">{error ?? "Something went wrong."}</span>;
  } else {
    const protectedNow = view === "connected";
    const info = protectedNow ? exit : view === "connecting" ? null : here;
    key = info ? `${protectedNow ? "out" : "here"}-${info.ip}` : protectedNow && loading ? "loading" : view;
    content = (
      <span className={`where ${protectedNow ? "where--safe" : "where--exposed"}`}>
        <span className="where__label">{view === "connecting" ? "Moving you to your server…" : "Websites see you in"}</span>
        {view === "connecting" ? null : info ? (
          <span className="where__place">
            <Flag code={info.countryCode} size={18} />
            {place(info)}
          </span>
        ) : protectedNow && loading ? (
          <DitherSkeleton width={140} height={16} radius={5} />
        ) : (
          <span className="where__place where__place--unknown">{protectedNow ? "your server's location" : "your real location"}</span>
        )}
      </span>
    );
  }

  return (
    <div className="hero__where">
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={key}
          initial={{ opacity: 0, y: 6, filter: "blur(4px)" }}
          animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
          exit={{ opacity: 0, y: -6, filter: "blur(4px)" }}
          transition={{ duration: 0.3, ease: EASE_OUT }}
        >
          {content}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

/** Live speeds and session time while protected; a hint while not */
function Vitals({ view }: { view: EclipseView }) {
  const down = useConnection((s) => s.speed.down);
  const up = useConnection((s) => s.speed.up);
  const since = useConnection((s) => s.since);
  const expert = useSettings((s) => s.expert);
  // Unreachable: nothing really moves, so no speeds; it switches back by itself
  const on = view === "connected";
  const now = useNow(on && expert);
  // Simple: no numbers at all, just a word on what to do (nothing, once connected)
  if (!expert) {
    const hint =
      view === "connecting"
        ? "Connecting…"
        : view === "unreachable"
          ? "Trying again by itself"
          : view === "disconnected" || view === "error"
            ? "Tap to connect"
            : null;
    return (
      <div className="vitals-wrap vitals-wrap--simple">
        <AnimatePresence mode="wait" initial={false}>
          {hint && (
            <motion.p key={hint} className="hint" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.3 }}>
              {hint}
            </motion.p>
          )}
        </AnimatePresence>
      </div>
    );
  }

  return (
    <div className="vitals-wrap">
      <AnimatePresence mode="wait" initial={false}>
        {on ? (
          <motion.div
            key="on"
            className="vitals"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.35, ease: EASE_OUT }}
          >
            <Vital icon={<ArrowDown size={14} strokeWidth={2.4} />} label="Download" tone="down">
              <AnimatedValue className="vital__num" value={down} format={(v) => splitSpeed(v).value} />
              <AnimatedValue className="vital__unit" value={down} format={(v) => splitSpeed(v).unit} stiffness={400} />
            </Vital>
            <Vital icon={<ArrowUp size={14} strokeWidth={2.4} />} label="Upload" tone="up">
              <AnimatedValue className="vital__num" value={up} format={(v) => splitSpeed(v).value} />
              <AnimatedValue className="vital__unit" value={up} format={(v) => splitSpeed(v).unit} stiffness={400} />
            </Vital>
            <Vital icon={<Timer size={14} strokeWidth={2.2} />} label="Protected for" tone="time">
              <span className="vital__num vital__num--time">{since ? formatDuration(now - since) : "00:00"}</span>
            </Vital>
          </motion.div>
        ) : (
          <motion.p
            key={view}
            className="hint"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.3 }}
          >
            {view === "connecting"
              ? "Finding the fastest way through"
              : view === "disconnecting"
                ? "Stepping out of the shadow"
                : view === "unreachable"
                  ? "Umbra keeps trying, and picks up again by itself"
                  : "Tap the sun, or slide the moon across it"}
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  );
}

function Vital({ icon, label, tone, children }: { icon: React.ReactNode; label: string; tone: string; children: React.ReactNode }) {
  return (
    <div className={`vital vital--${tone}`} role="group" aria-label={label}>
      <span className="vital__label">
        {icon}
        {label}
      </span>
      <span className="vital__value">{children}</span>
    </div>
  );
}

/** Which server, which disguise, how fast: tap to choose */
function Route({ view }: { view: EclipseView }) {
  const servers = useServers((s) => s.servers);
  const selected = useServers((s) => s.selected);
  const activeTag = useConnection((s) => s.activeTag);
  const sessionServers = useConnection((s) => s.sessionServers);
  const latency = useConnection((s) => s.latency);
  const go = useUi((s) => s.go);
  const expert = useSettings((s) => s.expert);

  const list = activeServers(servers, selected);
  const auto = selected === "auto" && list.length > 1;
  const on = view === "connected" || view === "unreachable";
  // A new selection can still be pending. Use the actual tunnel's server
  // whenever we know it, including a manual selection or a location group.
  const active = on && sessionServers.length === 1 ? sessionServers[0] :
    on && activeTag ? sessionServers.find((x) => x.tag === activeTag) : undefined;
  const current = active ? servers.find((s) => s.id === active.serverId) : list[0];
  if (!current) return null;
  const disguise = describeProfile(current.profile).label;
  const showCurrent = !auto || (on && activeTag);
  const locations = groupServers(servers).length;
  const quality = on && latency != null ? LATENCY_LABEL[gradeLatency(latency)] : null;

  return (
    <motion.button
      type="button"
      className="route"
      onClick={() => {
        haptic("selection");
        go("servers");
      }}
      whileTap={{ scale: 0.97 }}
      layout
      transition={{ type: "spring", stiffness: 400, damping: 32 }}
    >
      {showCurrent ? (
        <Flag code={current.countryCode} size={24} />
      ) : (
        <span className="route__auto">
          <Sparkles size={15} />
        </span>
      )}
      <span className="route__text">
        <span className="route__name">{showCurrent ? (expert ? stripFlag(current.profile.name) : baseName(current.profile.name)) : "Automatic"}</span>
        <span className="route__meta">
          {expert ? (
            showCurrent ? (
              <>
                {auto ? "Automatic · " : ""}
                <span className="route__disguise">{disguise}</span>
                {on && latency != null && latency >= 0 ? ` · ${Math.round(latency)} ms` : current.city ? ` · ${current.city}` : ""}
              </>
            ) : (
              `Picks the fastest of your ${list.length} servers`
            )
          ) : // Simple: where, in plain words; speed only when it's a problem
          quality === "Slow" || quality === "Unreachable" ? (
            "Slow right now: tap to choose another"
          ) : auto ? (
            locations > 1 ? "Fastest location" : "Your location"
          ) : (
            "Your location"
          )}
        </span>
      </span>
      <ChevronRight size={18} className="route__chev" />
    </motion.button>
  );
}

/** No servers yet: Umbra Cloud (when this build has it), or one tap pastes the installer's links */
function FirstRun() {
  const openAdd = useUi((s) => s.openAdd);
  const openCloud = useUi((s) => s.openCloud);
  const cloud = useAccount((s) => s.apiUrl.trim() !== "");
  const signedIn = useAccount((s) => s.token !== null);
  const [busy, setBusy] = useState(false);

  const paste = async () => {
    setBusy(true);
    let clip = "";
    try {
      clip = (await readClipboard()).trim();
    } catch {
      /* no clipboard access: fall through to the sheet */
    }
    setBusy(false);
    if (!clip.includes("://")) {
      openAdd();
      if (clip) toast({ kind: "info", title: "That isn't a server link", body: "Copy the lines starting with vless:// or hysteria2://" });
      return;
    }
    const { added, errors } = useServers.getState().addFromText(clip);
    if (!added.length) {
      openAdd();
      toast({ kind: "error", title: "Couldn't add that", body: errors[0] ?? "Paste it into the box instead." });
      return;
    }
    haptic("success");
    toast({
      kind: "success",
      title: added.length === 1 ? "Server added" : `${added.length} servers added`,
      body: added.length > 1 ? "Automatic mode will use the fastest one." : stripFlag(added[0]!.profile.name),
    });
  };

  if (cloud) {
    return (
      <div className="firstrun">
        <motion.button
          type="button"
          className="btn btn--primary firstrun__paste"
          onClick={() => openCloud(signedIn ? "plans" : "welcome")}
          whileTap={{ scale: 0.97 }}
        >
          <Sparkles size={18} />
          {signedIn ? "Choose a plan" : "Get Umbra Cloud"}
        </motion.button>
        <button type="button" className="btn btn--ghost firstrun__paste" onClick={() => void paste()} disabled={busy}>
          <ClipboardPaste size={18} />
          Paste your own server's links
        </button>
        {!signedIn && (
          <button type="button" className="firstrun__alt" onClick={() => openCloud("signin")}>
            Sign in with an account number
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="firstrun">
      <motion.button
        type="button"
        className="btn btn--primary firstrun__paste"
        onClick={() => void paste()}
        whileTap={{ scale: 0.97 }}
        disabled={busy}
      >
        <ClipboardPaste size={18} />
        Paste server links
      </motion.button>
      <button type="button" className="firstrun__alt" onClick={() => openAdd()}>
        Type them in, or add a subscription
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Details: below the fold on phones, beside the eclipse on desktops    */
/* ------------------------------------------------------------------ */

function Tile({ icon, label, children, foot }: { icon: React.ReactNode; label: string; children: React.ReactNode; foot?: React.ReactNode }) {
  return (
    <div className="tile">
      <div className="tile__label">
        {icon}
        <span>{label}</span>
      </div>
      <div className="tile__value">{children}</div>
      {foot && <div className="tile__foot">{foot}</div>}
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

function Details() {
  const expert = useSettings((s) => s.expert);
  const samples = useConnection((s) => s.samples);
  const live = useConnection((s) => s.state === "connected");
  const session = useConnection((s) => s.session);
  const latency = useConnection((s) => s.latency);
  const history = useConnection((s) => s.latencyHistory);
  const exit = useConnection((s) => s.exit);
  const here = useConnection((s) => s.here);
  const hideIp = useSettings((s) => s.hideIp);
  const set = useSettings((s) => s.set);
  const days = useUsage((s) => s.days);
  const today = sumDays(days, lastDays(1));
  const grade = gradeLatency(live ? latency : null);
  const total = session.up + session.down;
  const addr = live ? exit : here;

  return (
    <div className="details">
      <Card
        className="traffic"
        delay={0.08}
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

      <Card className="facts" delay={0.14}>
        <Tile
          icon={<Layers size={15} />}
          label="This session"
          foot={
            <>
              <span className="dot dot--down" /> {formatBytes(session.down)} <span className="dot dot--up" /> {formatBytes(session.up)}
            </>
          }
        >
          <AnimatedValue className="num" value={total} format={(v) => splitBytes(v).value} />
          <span className="tile__unit">{splitBytes(total).unit}</span>
        </Tile>
        <Tile
          icon={<Gauge size={15} />}
          label={expert ? "Latency" : "Connection"}
          foot={
            !expert && live && latency != null ? (
              <span className="faint">{latency < 0 ? "Not answering" : "Response time"}</span>
            ) : live && latency != null ? (
              <Pill tone={grade === "excellent" || grade === "good" ? "accent" : grade === "fair" ? "warn" : "danger"}>{LATENCY_LABEL[grade]}</Pill>
            ) : (
              <span className="faint">{live ? "Measuring…" : "Not connected"}</span>
            )
          }
        >
          {live && latency != null && !expert ? (
            <span className={`num tile__word tile__word--${grade}`}>{LATENCY_LABEL[grade]}</span>
          ) : live && latency != null ? (
            <>
              <AnimatedValue className="num" value={latency} format={(v) => Math.round(v).toString()} />
              <span className="tile__unit">ms</span>
            </>
          ) : live ? (
            <DitherSkeleton width={70} height={26} radius={7} />
          ) : (
            <span className="num faint">–</span>
          )}
          <LatencyBars values={history} />
        </Tile>
        <Tile icon={<Clock size={15} />} label="Today" foot={<span className="faint">{Math.round(today.seconds / 60)} min protected</span>}>
          <AnimatedValue className="num" value={today.up + today.down} format={(v) => splitBytes(v).value} />
          <span className="tile__unit">{splitBytes(today.up + today.down).unit}</span>
        </Tile>
      </Card>

      {addr && (
        <Card className="addr" delay={0.2}>
          <div className="addr__text">
            <span className="eyebrow">{live ? "The address websites see" : "Your real address"}</span>
            <span className="addr__ip mono">
              {hideIp ? maskIp(addr.ip) : addr.ip}
              {addr.isp ? <span className="faint"> · {addr.isp}</span> : null}
            </span>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label={hideIp ? "Show IP address" : "Hide IP address"}
            onClick={() => set({ hideIp: !hideIp })}
          >
            {hideIp ? <Eye size={17} /> : <EyeOff size={17} />}
          </button>
        </Card>
      )}
    </div>
  );
}

export function Home() {
  const hasServers = useServers((s) => s.servers.length > 0);
  const expert = useSettings((s) => s.expert);
  return (
    <div className={`home ${hasServers ? "" : "home--empty"} ${expert ? "" : "home--simple"}`}>
      <section className="home__hero">
        <Hero />
      </section>
      {hasServers && expert && (
        <section className="home__details" aria-label="Details">
          <Details />
        </section>
      )}
    </div>
  );
}
