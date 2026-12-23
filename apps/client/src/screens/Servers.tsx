import { AnimatePresence, motion } from "motion/react";
import {
  Check,
  ClipboardPaste,
  Copy,
  Link2,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Rss,
  Sparkles,
  Trash2,
  Zap,
} from "lucide-react";
import { useEffect, useState } from "react";
import { describeProfile, stripFlag } from "@umbra/xray-config";
import { Card, EASE_OUT, Flag, Pill, Row, Segmented, Sheet } from "../components/ui";
import { DitherSkeleton } from "../components/Dither";
import { readClipboard, writeClipboard } from "../lib/clipboard";
import { engine, type XrayMetrics } from "../lib/engine";
import { acceptsTcp, checkMode, sessionChecks, tcpChecks, testEndpoints } from "../lib/serverChecks";
import { gradeLatency, LATENCY_LABEL, relativeTime } from "../lib/format";
import { onMetrics, reconnectIfConnected, useConnection, type SessionServer } from "../store/connection";
import { CLOUD, groupServers, useServers, type ServerEntry, type ServerGroup } from "../store/servers";
import { useSettings } from "../store/settings";
import { useAccount } from "../store/account";
import { toast } from "../store/toast";
import { useUi } from "../store/ui";
import "./Servers.css";
import { haptic } from "../lib/haptics";

/* ------------------------------------------------------------------ */

function LatencyBadge({ ms, words = false }: { ms?: number; words?: boolean }) {
  if (ms == null) return null;
  const g = gradeLatency(ms);
  return (
    <span className={`lat lat--${g}`}>
      <span className="lat__dot" />
      {ms < 0 ? "No reply" : words ? LATENCY_LABEL[g] : ms === 0 ? "<1 ms" : `${ms} ms`}
    </span>
  );
}

function Radio({ on }: { on: boolean }) {
  return (
    <span className={`radio ${on ? "radio--on" : ""}`}>
      <AnimatePresence>
        {on && (
          <motion.span
            className="radio__dot"
            initial={{ scale: 0 }}
            animate={{ scale: 1 }}
            exit={{ scale: 0 }}
            transition={{ type: "spring", stiffness: 500, damping: 26 }}
          />
        )}
      </AnimatePresence>
    </span>
  );
}

function useServerChecks(saved: ServerEntry[]) {
  const mode = useConnection((s) => checkMode(s.state, s.caps?.mobile, s.sessionMode));
  const session = useConnection((s) => s.sessionServers);
  const home = useConnection((s) => s.purpose === "normal" ? s.latency : null);
  const [sample, setSample] = useState<{ session: SessionServer[]; obs: XrayMetrics["observatory"] }>();
  const [testing, setTesting] = useState(false);

  const runTest = async () => {
    if (mode !== "tcp") return;
    setTesting(true);
    try {
      const results = await testEndpoints(useServers.getState().servers, engine);
      const now = useConnection.getState();
      if (now.sessionServers !== session || checkMode(now.state, now.caps?.mobile, now.sessionMode) !== "tcp") return;
      for (const [id, ms] of results) useServers.getState().setTcpLatency(id, ms);
    } finally {
      setTesting(false);
    }
  };

  useEffect(() => {
    if (mode === "live" && session.length > 1) {
      return onMetrics((m, current) => {
        if (session === current) setSample({ session, obs: m?.observatory });
      });
    }
    // Older builds saved TCP timings even while a tunnel intercepted them.
    if (mode === "tcp" && saved.some(s => acceptsTcp(s.profile) &&
      (!s.tcpLatency || Date.now() - s.tcpLatency.at > 300_000))) void runTest();
    // Refresh on entry or a change of network mode, not on every result.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, session]);

  const checks = mode === "live"
    ? sessionChecks(session, home, sample?.session === session ? sample.obs : undefined)
    : mode === "tcp" ? tcpChecks(saved) : new Map<string, number>();
  return { checks, mode, testing: testing && mode === "tcp", runTest };
}

function select(id: string | "auto") {
  const st = useServers.getState();
  if (st.selected === id) return;
  haptic("selection");
  st.select(id);
  if (["connecting", "connected"].includes(useConnection.getState().state)) {
    toast({ kind: "info", title: "Switching server…" });
    void reconnectIfConnected();
  }
}

/* ------------------------------------------------------------------ */

export function Servers() {
  const servers = useServers((s) => s.servers);
  const { checks, mode, testing, runTest } = useServerChecks(servers);
  const subs = useServers((s) => s.subscriptions);
  const selected = useServers((s) => s.selected);
  const openAdd = useUi((s) => s.openAdd);
  const openDetails = useUi((s) => s.openDetails);
  const expert = useSettings((s) => s.expert);
  const groups = groupServers(servers, checks);
  const selectedGroup = groups.find(g => "group:" + g.key === selected);
  const canTest = mode === "tcp" && servers.some(s => acceptsTcp(s.profile));
  const checkHint = mode === "live"
    ? "Live VPN checks for active routes"
    : canTest ? "TCP connection time · UDP routes excluded" : "Server checks unavailable";

  return (
    <div className="page">
      <header className="page__head">
        <div>
          <h1 className="page__title">{expert ? "Servers" : "Locations"}</h1>
          <p className="page__sub">
            {!servers.length
              ? "Nothing here yet"
              : expert
                ? checkHint
                : selected === "auto" ? "Umbra picks the fastest location" : "Choose where to connect"}
          </p>
        </div>
        <div className="page__actions">
          {canTest && expert && (
            <button type="button" className="btn btn--ghost" aria-label="Test servers" onClick={runTest} disabled={testing}>
              <motion.span
                animate={testing ? { rotate: 360 } : { rotate: 0 }}
                transition={testing ? { repeat: Infinity, duration: 0.9, ease: "linear" } : { duration: 0 }}
                style={{ display: "inline-flex" }}
              >
                <RefreshCw size={16} />
              </motion.span>
              <span className="hide-sm">Test</span>
            </button>
          )}
          {(expert || servers.length === 0) && (
            <button type="button" className="btn btn--primary" onClick={() => openAdd()}>
              <Plus size={18} /> Add
            </button>
          )}
        </div>
      </header>

      {servers.length === 0 ? (
        <EmptyServers />
      ) : (
        <>
          {(expert ? servers.length : groups.length) > 1 && (
            <motion.button
              type="button"
              className={`auto glass ${selected === "auto" ? "auto--on" : ""}`}
              aria-pressed={selected === "auto"}
              onClick={() => select("auto")}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.28, ease: EASE_OUT }}
              whileTap={{ scale: 0.985 }}
            >
              <span className="auto__icon">
                <Sparkles size={20} />
              </span>
              <span className="auto__text">
                <span className="auto__title">Automatic</span>
                <span className="auto__hint">
                  {expert
                    ? "Uses the fastest server and switches if it stops responding."
                    : "Switches to another location if needed."}
                </span>
              </span>
              <Radio on={selected === "auto"} />
            </motion.button>
          )}

          {expert && selectedGroup && selectedGroup.entries.length > 1 && (
            <p className="page__sub">Using {selectedGroup.name} with automatic connection selection.</p>
          )}
          {!expert ? (
            <SimpleList groups={groups} selected={selected} testing={testing} />
          ) : (
            <Card className="list">
              <motion.ul
                className="slist"
                initial="hidden"
                animate="show"
                variants={{ show: { transition: { staggerChildren: 0.015 } } }}
              >
                <AnimatePresence initial={false}>
                  {servers.map((s) => {
                    const d = describeProfile(s.profile);
                    const name = stripFlag(s.profile.name);
                    const suffix = " · " + d.label;
                    const on = selected === s.id || servers.length === 1 ||
                      (selectedGroup?.entries.length === 1 && selectedGroup.entries[0]!.id === s.id);
                    return (
                      <motion.li
                        key={s.id}
                        layout
                        variants={{ hidden: { opacity: 0, y: 10 }, show: { opacity: 1, y: 0 } }}
                        exit={{ opacity: 0, x: -30, transition: { duration: 0.2 } }}
                        className={`srow ${on ? "srow--on" : ""}`}
                      >
                        <button type="button" className="srow__main" aria-pressed={on} onClick={() => select(s.id)}>
                          <Flag code={s.countryCode} size={34} />
                          <span className="srow__text">
                            <span className="srow__name">{name.endsWith(suffix) ? name.slice(0, -suffix.length) : name}</span>
                            <span className="srow__meta">
                              <Pill tone={d.label === "Turbo" ? "warn" : d.label.startsWith("Stealth") ? "accent" : "neutral"}>
                                {d.label}
                              </Pill>
                              {s.subscriptionId === CLOUD && <Pill>Cloud</Pill>}
                              {s.city && !name.includes(s.city) && <span className="faint">{s.city}</span>}
                            </span>
                          </span>
                          {testing ? <DitherSkeleton width={52} height={14} radius={4} /> : <LatencyBadge ms={checks.get(s.id)} />}
                          <Radio on={on} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`More about ${s.profile.name}`}
                          onClick={() => openDetails(s.id)}
                        >
                          <MoreHorizontal size={18} />
                        </button>
                      </motion.li>
                    );
                  })}
                </AnimatePresence>
              </motion.ul>
            </Card>
          )}

          {expert && subs.length > 0 && <Subscriptions />}
          {!expert && (
            <button type="button" className="firstrun__alt servers__add" onClick={() => openAdd()}>
              Add your own server
            </button>
          )}
        </>
      )}
      <ServerDetails />
    </div>
  );
}

/** Simple mode: one row per location; picking one lets Umbra choose how to connect to it */
function SimpleList({ groups, selected, testing }: { groups: ServerGroup[]; selected: string; testing: boolean }) {
  const openDetails = useUi((s) => s.openDetails);
  return (
    <Card className="list">
      <motion.ul className="slist" initial="hidden" animate="show" variants={{ show: { transition: { staggerChildren: 0.015 } } }}>
        <AnimatePresence initial={false}>
          {groups.map((g) => {
            const id = `group:${g.key}`;
            const on = selected === id || (groups.length === 1 && selected === "auto") || g.entries.some(s => s.id === selected);
            return (
              <motion.li
                key={g.key}
                layout
                variants={{ hidden: { opacity: 0, y: 10 }, show: { opacity: 1, y: 0 } }}
                exit={{ opacity: 0, x: -30, transition: { duration: 0.2 } }}
                className={`srow ${on ? "srow--on" : ""}`}
              >
                <button type="button" className="srow__main" aria-pressed={on} onClick={() => select(id)}>
                  <Flag code={g.countryCode} size={34} />
                  <span className="srow__text">
                    <span className="srow__name">{g.name}</span>
                    {g.city && !g.name.includes(g.city) && <span className="srow__meta faint">{g.city}</span>}
                  </span>
                  {/* Only mention speed when it's a problem */}
                  {!testing && g.latency !== undefined && (g.latency < 0 || gradeLatency(g.latency) === "poor") && (
                    <LatencyBadge ms={g.latency} words />
                  )}
                  <Radio on={on} />
                </button>
                {!g.cloud && (
                  <button type="button" className="icon-btn" aria-label={`More about ${g.name}`} onClick={() => openDetails(id)}>
                    <MoreHorizontal size={18} />
                  </button>
                )}
              </motion.li>
            );
          })}
        </AnimatePresence>
      </motion.ul>
    </Card>
  );
}

function EmptyServers() {
  const openAdd = useUi((s) => s.openAdd);
  const openCloud = useUi((s) => s.openCloud);
  const cloud = useAccount((s) => s.apiUrl.trim() !== "");
  const signedIn = useAccount((s) => s.token !== null);
  return (
    <motion.div
      className="empty glass"
      initial={{ opacity: 0, scale: 0.985 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.3, ease: EASE_OUT }}
    >
      <div className="empty__art" aria-hidden>
        {[0, 1, 2].map((i) => (
          <motion.span
            key={i}
            className="empty__ring"
            animate={{ scale: [0.6, 1.4], opacity: [0.5, 0] }}
            transition={{ duration: 2.8, repeat: Infinity, delay: i * 0.9, ease: "easeOut" }}
          />
        ))}
        <span className="empty__core">
          <Link2 size={26} />
        </span>
      </div>
      <h2>Add your first server</h2>
      <p className="muted">
        {cloud
          ? "Get Umbra Cloud and your servers appear here by themselves. Or run the Umbra installer on your own computer or server and paste the link it shows."
          : "Paste the links from the Umbra server installer."}
      </p>
      <div className="empty__actions">
        {cloud && (
          <button type="button" className="btn btn--primary" onClick={() => openCloud(signedIn ? "plans" : "welcome")}>
            <Sparkles size={18} /> {signedIn ? "Choose a plan" : "Get Umbra Cloud"}
          </button>
        )}
        <button type="button" className={`btn ${cloud ? "btn--ghost" : "btn--primary"}`} onClick={() => openAdd()}>
          <ClipboardPaste size={18} /> Paste a link
        </button>
      </div>
    </motion.div>
  );
}

function Subscriptions() {
  const subs = useServers((s) => s.subscriptions);
  const [busy, setBusy] = useState<string | null>(null);
  const refresh = async (id: string) => {
    setBusy(id);
    await refreshSubscription(id);
    setBusy(null);
  };
  return (
    <Card title="Subscriptions" className="subs">
      {subs.map((s) => (
        <Row
          key={s.id}
          icon={<Rss size={17} />}
          title={s.name}
          hint={s.error ? <span style={{ color: "var(--danger)" }}>{s.error}</span> : s.updatedAt ? `Updated ${relativeTime(s.updatedAt)}` : "Never updated"}
        >
          <button type="button" className="icon-btn" aria-label="Refresh" onClick={() => refresh(s.id)} disabled={busy === s.id}>
            <motion.span
              animate={busy === s.id ? { rotate: 360 } : { rotate: 0 }}
              transition={busy === s.id ? { repeat: Infinity, duration: 0.9, ease: "linear" } : { duration: 0 }}
              style={{ display: "inline-flex" }}
            >
              <RefreshCw size={16} />
            </motion.span>
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Remove subscription"
            onClick={() => useServers.getState().removeSubscription(s.id)}
          >
            <Trash2 size={16} />
          </button>
        </Row>
      ))}
    </Card>
  );
}

export async function refreshSubscription(id: string): Promise<boolean> {
  const st = useServers.getState();
  const sub = st.subscriptions.find((s) => s.id === id);
  if (!sub) return false;
  try {
    const viaTunnel = useConnection.getState().state === "connected";
    const res = await engine.httpGet(sub.url, 15000, !viaTunnel);
    if (res.status < 200 || res.status >= 300) throw new Error(`Server answered ${res.status}`);
    const { count } = st.replaceSubscriptionServers(id, res.body);
    if (!count) throw new Error("No usable servers found. Your saved servers are unchanged.");
    st.updateSubscription(id, { updatedAt: Date.now(), error: null });
    toast({ kind: "success", title: `${sub.name} updated`, body: `${count} server${count > 1 ? "s" : ""}` });
    return true;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    st.updateSubscription(id, { error: msg });
    toast({ kind: "error", title: "Couldn't update subscription", body: msg });
    return false;
  }
}

/* ------------------------------------------------------------------ */

export function AddServerSheet() {
  const open = useUi((s) => s.addOpen);
  const openAdd = useUi((s) => s.openAdd);
  const go = useUi((s) => s.go);
  const expert = useSettings((s) => s.expert);
  const [tabChoice, setTab] = useState<"link" | "sub">("link");
  // Subscriptions are an Expert thing
  const tab = expert ? tabChoice : "link";
  const [text, setText] = useState("");
  const [url, setUrl] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const close = () => {
    openAdd(false);
    setErrors([]);
  };

  const addText = (value: string) => {
    const { added, errors } = useServers.getState().addFromText(value);
    if (added.length) {
      toast({
        kind: "success",
        title: added.length === 1 ? "Server added" : `${added.length} servers added`,
        body: added.length > 1 ? "Automatic mode will use the fastest one." : stripFlag(added[0]!.profile.name),
      });
      setText("");
      close();
      go("home");
    } else {
      setErrors(errors.length ? errors : ["Nothing to import"]);
    }
  };

  const paste = async () => {
    try {
      const clip = (await readClipboard()).trim();
      if (!clip) return setErrors(["Your clipboard is empty"]);
      setText(clip);
      if (clip.includes("://")) addText(clip);
    } catch {
      setErrors(["Couldn't read the clipboard – paste into the box instead"]);
    }
  };

  const addSub = async () => {
    try {
      new URL(url);
    } catch {
      return setErrors(["That isn't a valid web address"]);
    }
    setBusy(true);
    const sub = useServers.getState().addSubscription(url.trim());
    const ok = await refreshSubscription(sub.id);
    setBusy(false);
    if (ok) {
      setUrl("");
      close();
    } else {
      useServers.getState().removeSubscription(sub.id);
      setErrors(["Couldn't load that subscription"]);
    }
  };

  return (
    <Sheet open={open} onClose={close} title="Add a server">
      <div className="add">
        {expert && (
          <Segmented
            value={tab}
            onChange={(v) => {
              setTab(v);
              setErrors([]);
            }}
            options={[
              { value: "link", label: "Server link" },
              { value: "sub", label: "Subscription" },
            ]}
          />
        )}
        <AnimatePresence mode="wait" initial={false}>
          {tab === "link" ? (
            <motion.div
              key="link"
              className="add__pane"
              initial={{ opacity: 0, x: -16 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 16 }}
              transition={{ duration: 0.22 }}
            >
              <button type="button" className="paste" onClick={paste}>
                <span className="paste__icon">
                  <ClipboardPaste size={22} />
                </span>
                <span>
                  <span className="paste__title">Paste from clipboard</span>
                  <span className="paste__hint">Copy the link your installer printed, then tap here</span>
                </span>
              </button>
              <div className="add__or">
                <span>or type it</span>
              </div>
              <textarea
                className="field"
                placeholder="vless://… , hysteria2://… — one or more links"
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  setErrors([]);
                }}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
              />
              <button type="button" className="btn btn--primary btn--block" disabled={!text.trim()} onClick={() => addText(text)}>
                <Check size={18} /> Add server
              </button>
            </motion.div>
          ) : (
            <motion.div
              key="sub"
              className="add__pane"
              initial={{ opacity: 0, x: 16 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -16 }}
              transition={{ duration: 0.22 }}
            >
              <p className="muted" style={{ margin: 0, fontSize: 13.5 }}>
                A subscription is a web address that lists several servers. The app keeps them up to date.
              </p>
              <input
                className="field"
                type="url"
                inputMode="url"
                placeholder="https://…"
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setErrors([]);
                }}
                spellCheck={false}
                autoCapitalize="off"
              />
              <button type="button" className="btn btn--primary btn--block" disabled={!url.trim() || busy} onClick={addSub}>
                {busy ? "Loading…" : "Add subscription"}
              </button>
            </motion.div>
          )}
        </AnimatePresence>
        <AnimatePresence>
          {errors.length > 0 && (
            <motion.ul
              className="add__errors"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
            >
              {errors.map((e, i) => (
                <li key={i}>{e}</li>
              ))}
            </motion.ul>
          )}
        </AnimatePresence>
      </div>
    </Sheet>
  );
}

/* ------------------------------------------------------------------ */

function ServerDetails() {
  const id = useUi((s) => s.detailsId);
  const servers = useServers((s) => s.servers);
  if (id?.startsWith("group:")) return <LocationDetails id={id} servers={servers} />;
  return <EntryDetails />;
}

/** Simple mode: a location, all its ways in */
function LocationDetails({ id, servers }: { id: string; servers: ServerEntry[] }) {
  const openDetails = useUi((s) => s.openDetails);
  const group = groupServers(servers).find((g) => `group:${g.key}` === id);
  const [confirm, setConfirm] = useState(false);
  const close = () => {
    openDetails(null);
    setConfirm(false);
  };
  const ways = group ? [...new Set(group.entries.map((e) => describeProfile(e.profile).label))] : [];
  return (
    <Sheet open={!!group} onClose={close} title="Location">
      {group && (
        <div className="details">
          <div className="details__hero">
            <Flag code={group.countryCode} size={52} />
            <span className="details__name">{group.name}</span>
            <span className="muted" style={{ fontSize: 13 }}>
              {ways.length > 1
                ? `${ways.length} ways to connect (${ways.join(", ")}). Umbra uses whichever gets through, and switches by itself if one is blocked.`
                : `Connects with ${ways[0]}.`}
            </span>
          </div>
          {group.cloud ? (
            <Row icon={<Zap size={17} />} title="From your Umbra Cloud account" hint="Kept up to date for you. To see every connection type separately, switch Settings to Expert." />
          ) : (
            <>
              <Row
                icon={<Copy size={17} />}
                title="Copy links"
                hint="Share this server with a friend (all its connection types)"
                onClick={async () => {
                  await writeClipboard(group.entries.map((e) => e.link).join("\n"));
                  toast({ kind: "success", title: "Links copied" });
                }}
              />
              <Row
                icon={<Trash2 size={17} />}
                title={confirm ? "Tap again to remove" : "Remove server"}
                onClick={() => {
                  if (!confirm) return setConfirm(true);
                  useServers.getState().removeGroup(group.key);
                  close();
                }}
              />
            </>
          )}
        </div>
      )}
    </Sheet>
  );
}

function EntryDetails() {
  const id = useUi((s) => s.detailsId);
  const openDetails = useUi((s) => s.openDetails);
  const server = useServers((s) => s.servers.find((x) => x.id === id));
  const [name, setName] = useState("");
  const [confirm, setConfirm] = useState(false);
  const close = () => {
    openDetails(null);
    setConfirm(false);
  };
  const d = server ? describeProfile(server.profile) : null;

  return (
    <Sheet open={!!server} onClose={close} title="Server details">
      {server && d && (
        <div className="details">
          <div className="details__hero">
            <Flag code={server.countryCode} size={52} />
            <input
              className="details__name"
              defaultValue={server.profile.name}
              key={server.id}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => name.trim() && useServers.getState().rename(server.id, name.trim())}
              aria-label="Server name"
            />
            <span className="muted" style={{ fontSize: 13 }}>
              {d.hint}
            </span>
          </div>
          <Row icon={<Zap size={17} />} title={d.label} hint={d.technical} />
          {server.subscriptionId === CLOUD ? (
            // These links carry this device's own credentials: not for sharing, and they come back on refresh
            <Row icon={<Zap size={17} />} title="From your Umbra Cloud account" hint="Kept up to date for you" />
          ) : (
            <>
              <Row
                icon={<Copy size={17} />}
                title="Copy link"
                hint="Share this server with a friend"
                onClick={async () => {
                  await writeClipboard(server.link);
                  toast({ kind: "success", title: "Link copied" });
                }}
              />
              <Row
                icon={<Trash2 size={17} />}
                title={confirm ? "Tap again to remove" : "Remove server"}
                onClick={() => {
                  if (!confirm) return setConfirm(true);
                  useServers.getState().remove(server.id);
                  close();
                }}
              />
            </>
          )}
          <p className="details__addr mono faint">
            {server.profile.address}:{server.profile.port} · added {relativeTime(server.addedAt)}
          </p>
        </div>
      )}
    </Sheet>
  );
}
