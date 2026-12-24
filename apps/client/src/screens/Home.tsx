import { motion } from "motion/react";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, ClipboardPaste, Clock, Eye, EyeOff, Gauge, Layers, ShieldHalf, Signal, SignalHigh, SignalLow, SignalMedium, Sparkles, Timer } from "lucide-react";
import { useEffect, useState } from "react";
import { describeProfile, stripFlag } from "@umbra/xray-config";
import { AnimatedAmount, AnimatedValue } from "../components/AnimatedValue";
import { ThroughputChart } from "../components/Charts";
import { DitherSkeleton } from "../components/Dither";
import { Eclipse, type EclipseView } from "../components/Eclipse";
import { Card, Flag, Pill } from "../components/ui";
import { readClipboard } from "../lib/clipboard";
import { stability } from "../lib/stability";
import { formatBytes, formatDuration, formatDurationWords, gradeLatency, LATENCY_LABEL, maskIp } from "../lib/format";
import { scrollBehavior, useMedia } from "../lib/media";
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
    setNow(Date.now());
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
      <Eclipse view={view} onConnect={() => void connect({ feedback: true })} onDisconnect={() => void disconnect()} />
      <div className="hero__status" aria-live="polite" aria-atomic="true">
        <h1 key={title} className={`hero__title hero__title--${view}`}>{title}</h1>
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

const place = (x: ExitInfo, hide: boolean) => [x.city, x.country].filter(Boolean).join(", ") || (hide ? maskIp(x.ip) : x.ip);

/** Where websites think you are: your real place when unprotected, the server's when protected */
function Whereabouts({ view }: { view: EclipseView }) {
  const exit = useConnection((s) => s.exit);
  const here = useConnection((s) => s.here);
  const loading = useConnection((s) => s.exitLoading);
  const hide = useSettings((s) => s.hideIp);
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
    content = <span className="where__note where__note--bad">No traffic is getting through. Umbra is trying again.</span>;
  } else if (view === "error") {
    key = `error-${error}`;
    content = <span className="where__note where__note--bad">{error ?? "Something went wrong."}</span>;
  } else {
    const protectedNow = view === "connected";
    const busy = view === "connecting" || view === "disconnecting";
    const info = protectedNow ? exit : busy ? null : here;
    key = info ? `${protectedNow ? "out" : "here"}-${info.ip}` : protectedNow && loading ? "loading" : view;
    const checking = protectedNow && loading && !info;
    const label = view === "connecting" ? "Contacting your server…"
      : view === "disconnecting" ? "Closing the connection…"
      : checking || info?.city || info?.country ? "Websites see you in"
      : info ? "The address websites see"
      : protectedNow ? "Websites see your VPN address" : "Websites see your real address";
    content = (
      <span className={`where ${protectedNow ? "where--safe" : "where--exposed"}`}>
        <span className="where__label">{label}</span>
        {info && (
          <span className="where__place">
            {info.countryCode && <Flag code={info.countryCode} size={19} />}
            {place(info, hide)}
          </span>
        )}
        {checking && <DitherSkeleton width={140} height={16} radius={5} />}
      </span>
    );
  }

  return (
    <div className="hero__where">
      <div className="where-content" key={key}>{content}</div>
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
  const click = useMedia("(hover: hover) and (pointer: fine)") ? "Click" : "Tap";
  if (!on || !expert) {
    const hint = view === "connecting" ? `${click} to cancel`
      : view === "disconnecting" ? null
      : view === "unreachable" ? "Choose another server below"
      : on ? `${click} to disconnect`
      : view === "error" ? `${click} to try again`
      : expert ? `${click} the sun or slide the moon across it` : `${click} to connect`;
    return (
      <div className={`vitals-wrap ${expert ? "" : "vitals-wrap--simple"}`}>
        {hint && (view === "unreachable"
          ? <p className="hint">{hint}</p>
          : <label key={hint} className="hint" htmlFor="connection-toggle">{hint}</label>)}
      </div>
    );
  }
  return (
    <div className="vitals-wrap">
      <div className="vitals">
        <Vital icon={<ArrowDown size={15} strokeWidth={2.2} />} label="Download" tone="down">
          <AnimatedAmount value={down} rate className="vital__num" unitClassName="vital__unit" />
        </Vital>
        <Vital icon={<ArrowUp size={15} strokeWidth={2.2} />} label="Upload" tone="up">
          <AnimatedAmount value={up} rate className="vital__num" unitClassName="vital__unit" />
        </Vital>
        <Vital icon={<Timer size={14} />} label="Duration" tone="time">
          <span className="vital__num vital__num--time">{since ? formatDuration(now - since) : "00:00"}</span>
        </Vital>
      </div>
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
  const showCurrent = !auto || !!active;
  const fullName = stripFlag(current.profile.name);
  const suffix = " · " + disguise;
  const name = expert ? (fullName.endsWith(suffix) ? fullName.slice(0, -suffix.length) : fullName) : baseName(fullName);
  const city = current.city && !name.includes(current.city) ? current.city : null;
  const locations = groupServers(servers).length;
  const grade = on && latency != null ? gradeLatency(latency) : null;
  const Strength = grade === "poor" ? SignalLow : grade === "fair" ? SignalMedium : grade === "good" ? SignalHigh : Signal;

  return (
    <motion.button
      type="button"
      className="route"
      onClick={() => go("servers")}
      whileTap={{ scale: 0.97 }}
      transition={{ type: "spring", stiffness: 400, damping: 32 }}
    >
      {showCurrent ? (
        <Flag code={current.countryCode} size={32} />
      ) : (
        <span className="route__auto">
          <Sparkles size={17} />
        </span>
      )}
      <span className="route__text" key={showCurrent ? current.id : "auto"}>
        <span className="route__name">{showCurrent ? name : "Automatic"}</span>
        <span className="route__meta">
          {expert ? (
            showCurrent ? (
              <>
                {auto ? "Automatic · " : ""}
                <span className="route__disguise">{disguise}</span>
                {!auto && city ? ` · ${city}` : ""}
              </>
            ) : (
              `Picks the fastest of your ${list.length} servers`
            )
          ) : // Simple: where, in plain words; speed only when it's a problem
          grade === "poor" || grade === "down" ? (
            "Slow connection · Choose another"
          ) : auto ? (
            locations > 1 ? "Fastest location" : city ?? "Selected location"
          ) : (
            city ?? "Selected location"
          )}
        </span>
      </span>
      {expert && view === "connected" && latency != null && latency >= 0 && (
        <span className={`route__latency route__latency--${grade}`} title="Internet latency through the VPN">
          <Strength aria-hidden size={16} />{Math.round(latency)} ms
        </span>
      )}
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

function ConnectionQuality() {
  const socket = useConnection((s) => s.serverSample);
  const history = useConnection((s) => s.primaryHistory);
  const { jitter, spikes, misses } = stability(history);
  return (
    <Card className="quality" delay={0.16}>
      <div className="quality__row">
        <div>
          <span className="eyebrow">Server ping</span>
          <strong className="num">{socket ? Math.max(1, Math.round(socket.rttUs / 1000)) + " ms" : "—"}</strong>
          <small>{socket ? "TCP round trip" : "No live TCP sample"}</small>
        </div>
        <div>
          <span className="eyebrow">Stability</span>
          <strong className="num">{jitter == null ? "—" : jitter + " ms"} <small>jitter</small></strong>
          <small>{history.length ? spikes + " spikes · " + misses + " missed / " + history.length : "Waiting for checks"}</small>
        </div>
      </div>
      <details>
        <summary>How this is measured</summary>
        <p>Server ping uses the highest smoothed round trip among recently active TCP connections to the server.
          Available on supported VLESS routes with a numeric server address.</p>
        <p>Internet measures a web response through Umbra. Stability uses up to 30 primary checks.
          Jitter is the average change between consecutive replies. A spike is 300 ms or more.
          A missed check can include a successful backup.</p>
        {history.length > 0 && <p>Missed web checks: {misses} of {history.length} ({Math.round(100 * misses / history.length)}%).</p>}
        {socket && <p>TCP retransmissions this session: {socket.retrans.toLocaleString()} across {socket.sent.toLocaleString()} outgoing segments. Retries can indicate loss.
          The exact packet loss rate is unknown.</p>}
      </details>
    </Card>
  );
}

function Details() {
  const tall = useMedia("(max-width: 899px) and (min-height: 840px)");
  const samples = useConnection((s) => s.samples);
  const state = useConnection((s) => s.state);
  const live = state === "connected";
  const pending = state === "connecting" || state === "disconnecting";
  const checking = useConnection((s) => s.exitLoading);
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
  const addr = pending ? null : live ? exit : here;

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
        <ThroughputChart samples={samples} seconds={HISTORY_SECONDS} live={live} height={tall ? 274 : 200} />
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
          <AnimatedAmount value={total} unitClassName="tile__unit" />
        </Tile>
        <Tile
          icon={<Gauge size={15} />}
          label="Internet"
          foot={
            live && latency != null ? (
              <Pill tone={grade === "excellent" || grade === "good" ? "accent" : grade === "fair" ? "warn" : "danger"}>{LATENCY_LABEL[grade]}</Pill>
            ) : (
              <span className="faint">{live ? "Measuring…" : "Not connected"}</span>
            )
          }
        >
          {live && latency != null && latency < 0 ? (
            <span className="num faint">–</span>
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
        <Tile icon={<Clock size={15} />} label="Today" foot={<span className="faint">{today.seconds ? formatDurationWords(today.seconds * 1000) : "0 min"} protected</span>}>
          <AnimatedAmount value={today.up + today.down} unitClassName="tile__unit" />
        </Tile>
      </Card>

      {live && <ConnectionQuality />}
      <Card className="addr" delay={0.2}>
        <div className="addr__text">
          <span className="eyebrow">{live || pending ? "The address websites see" : "Your real address"}</span>
          <span className="addr__ip mono">
            {addr ? (
              <>
                {hideIp ? maskIp(addr.ip) : addr.ip}
                {addr.isp && <span className="faint"> · {addr.isp}</span>}
              </>
            ) : pending || checking ? (
              <DitherSkeleton width={132} height={14} radius={4} />
            ) : (
              <span className="faint">Unavailable</span>
            )}
          </span>
        </div>
        <button
          type="button"
          className="icon-btn"
          disabled={!addr}
          aria-label={hideIp ? "Show IP address" : "Hide IP address"}
          onClick={() => set({ hideIp: !hideIp })}
        >
          {hideIp ? <Eye size={17} /> : <EyeOff size={17} />}
        </button>
      </Card>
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
        {hasServers && expert && (
          <button type="button" className="details-link" aria-controls="details" id="show-details" onClick={() => {
            document.getElementById("back-to-connection")?.focus({ preventScroll: true });
            document.getElementById("details")?.scrollIntoView({ behavior: scrollBehavior() });
          }}>
            Details <ChevronDown size={15} aria-hidden />
          </button>
        )}
      </section>
      {hasServers && expert && (
        <section id="details" className="home__details" aria-label="Details">
          <header className="details-head">
            <h2>Connection details</h2>
            <button type="button" className="icon-btn" id="back-to-connection" aria-label="Back to connection" onClick={() => {
              document.getElementById("show-details")?.focus({ preventScroll: true });
              document.getElementById("main")?.scrollTo({ top: 0, behavior: scrollBehavior() });
            }}>
              <ArrowUp size={19} />
            </button>
          </header>
          <Details />
        </section>
      )}
    </div>
  );
}
