import { supportsAdaptiveConnections, validDns } from "@umbra/xray-config";
import { AnimatePresence, motion } from "motion/react";
import {
  Ban,
  ChevronDown,
  SlidersHorizontal,
  Cpu,
  Download,
  EyeOff,
  Laptop,
  MapPin,
  Music2,
  Network,
  Power,
  RefreshCw,
  RotateCcw,
  Route,
  Scale,
  ScrollText,
  Vibrate,
  Waypoints,
  Wifi,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Card, Pill, Row, Segmented, Sheet, Toggle } from "../components/ui";
import { engine } from "../lib/engine";
import { reconnectIfConnected, useConnection } from "../store/connection";
import { DEFAULT_API, setApiAddress, useAccount, validApiAddress } from "../store/account";
import { CloudCard } from "./Cloud";
import { DiagnosticsRow } from "./Diagnostics";
import { AppsRow, SitesRow } from "./Routing";
import { checkForUpdates, installNow, useUpdates } from "../store/updates";
import { formatBytes, relativeTime } from "../lib/format";
import { PUBLIC_REPO } from "../lib/publicRepo";
import { DEFAULT_SETTINGS, useSettings, type Accent, type SettingsState } from "../store/settings";
import { toast } from "../store/toast";
import { activeServers, baseName, useServers } from "../store/servers";
import "./Settings.css";
import { haptic, hapticsAvailable } from "../lib/haptics";

const APP_VERSION = __APP_VERSION__;

const ACCENTS: { id: Accent; label: string; color: string }[] = [
  { id: "clay", label: "Clay", color: "rgb(222 138 106)" },
  { id: "sage", label: "Sage", color: "rgb(160 190 150)" },
  { id: "sky", label: "Sky", color: "rgb(150 182 214)" },
  { id: "sand", label: "Sand", color: "rgb(222 188 128)" },
];

/** Applies a settings change; if connected, reconnects (debounced) so it takes effect. */
function useApply() {
  const set = useSettings((s) => s.set);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  return (patch: Partial<SettingsState>) => {
    set(patch);
    if (timer.current) clearTimeout(timer.current);
    const { state, since } = useConnection.getState();
    // Closing a routing sheet already batches the edits. Apply immediately,
    // before Android can suspend the activity, including on reset.
    if (state === "connecting" || patch.tiktokMode !== undefined || patch.tiktokKeepIp !== undefined
      || patch.excludedApps || patch.proxySites || patch.directSites) {
      void reconnectIfConnected();
      return;
    }
    if (state !== "connected") return;
    timer.current = setTimeout(() => {
      if (useConnection.getState().since !== since) return;
      toast({ kind: "info", title: "Applying changes…" });
      void reconnectIfConnected();
    }, 600);
  };
}

function DnsField({ label, value, local = false, onCommit }: {
  label: string;
  value: string;
  local?: boolean;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState(false);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    const next = draft.trim();
    if (next === value) {
      setDraft(value);
      return;
    }
    if (!validDns(next, local)) {
      setDraft(value);
      setError(true);
      return;
    }
    setError(false);
    onCommit(next);
  };
  return (
    <>
      <span className="row__title">{label}</span>
      <input className="field field--sm mono" aria-label={label} value={draft}
        onChange={(e) => { setDraft(e.target.value); setError(false); }}
        onBlur={commit} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        autoCapitalize="off" spellCheck={false} />
      {error && <span role="alert" className="routing__error">
        {local ? "Use an IP address, IPv4 with a port, or an HTTPS URL with an IP address." : "Use an IP address or an HTTPS URL."} Kept your previous DNS.
      </span>}
    </>
  );
}

function NumberField({ value, onCommit, label }: { value: number; onCommit: (v: number) => void; label: string }) {
  const [v, setV] = useState(String(value));
  useEffect(() => setV(String(value)), [value]);
  return (
    <input
      className="field field--sm mono"
      inputMode="numeric"
      aria-label={label}
      value={v}
      onChange={(e) => setV(e.target.value.replace(/\D/g, ""))}
      onBlur={() => {
        const n = parseInt(v, 10);
        if (n >= 1024 && n < 65536) onCommit(n);
        else setV(String(value));
      }}
    />
  );
}

function TransferRow({ priority }: { priority: boolean }) {
  const entry = useServers((s) => s.servers.find((e) => e.id === s.selected));
  const saved = useSettings((s) => priority ? s.priorityServerId : s.bondServerId);
  const supported = !!entry && !entry.cloudServerId && !entry.profile.flow && supportsAdaptiveConnections(entry.profile);
  const enabled = supported && saved === entry.id;
  const connected = useConnection((s) => s.state === "connected" && s.purpose === "normal");
  const counters = useConnection((s) => s.adaptiveCounters);
  const fallback = useConnection((s) => s.adaptive === "fallback");
  const requested = useConnection((s) => priority ? s.priorityRequested : s.bondRequested);
  const applied = requested || (priority ? counters?.paced : counters?.bonded) !== undefined;
  const prioritySelected = useSettings((s) => supported && entry.id === s.priorityServerId);
  const priorityApplied = useConnection((s) => s.priorityRequested || s.adaptiveCounters?.paced !== undefined);
  const pending = connected && enabled !== applied;
  // Both settings apply on the same reconnect. Show only one action.
  const showReconnect = pending && (priority || prioritySelected === priorityApplied);
  const name = supported ? baseName(entry.profile.name) : "";
  const title = priority ? "Dynamic traffic prioritisation" : "Multi-tunnel bonding";
  const id = priority ? "priority-hint" : "bond-hint";
  const set = useSettings((s) => s.set);
  let hint = "Select a personal Stealth+ server to try this experiment.";
  if (pending) hint = "Reconnect to apply this change. Your VPN will pause briefly.";
  else if (supported) {
    hint = priority
      ? "Keep small requests responsive on " + name + " by pacing large uploads. Uploads can take longer."
      : "Split TCP transfers across three tunnels on " + name + ". Run sudo umbra bond on there first. This can add latency.";
    if (enabled && connected) {
      if (fallback || counters?.fallback) {
        hint = "New connections are using regular Stealth+ while the experiment is paused.";
      } else if (!priority && counters?.misses) {
        hint = counters.paced !== undefined
          ? "Bonding paused. New transfers keep prioritisation. If this persists, check the server relay."
          : "Bonding paused. New transfers use regular Stealth+. If this persists, check the server relay.";
      } else if (priority) {
        hint = counters?.paced === undefined ? "Checking support on " + name + "…"
          : counters.paced ? name + " · " + formatBytes(counters.paced) + " paced · " + (counters.cuts ?? 0) + " rate reductions"
          : name + " · Ready. Small requests go first when uploads get busy.";
      } else if (counters?.bonded) hint = name + " · " + counters.bonded + " bonded so far · " + (counters.drops ?? 0) + " tunnel drops";
      else hint = "Waiting for a TCP transfer on " + name + " to confirm bonding…";
    }
  }
  return (
    <Row icon={priority ? <SlidersHorizontal size={17} /> : <Network size={17} />}
      title={<span className="adaptive-title">{title} <Pill>Experimental</Pill></span>}
      hint={<>
        <span id={id}>{hint}</span>
        {showReconnect && <button type="button" className="btn btn--ghost btn--sm adaptive-apply"
          onClick={() => { haptic("selection"); void reconnectIfConnected(); }}>
          <RefreshCw size={14} aria-hidden /> Reconnect now
        </button>}
      </>}>
      <Toggle label={title + " (experimental)"} describedBy={id} disabled={!supported}
        checked={enabled} onChange={(on) => {
          if (!entry) return;
          const selected = on ? entry.id : null;
          set(priority ? { priorityServerId: selected } : { bondServerId: selected });
        }} />
    </Row>
  );
}

function AdaptiveConnectionsRow() {
  const enabled = useSettings((s) => s.adaptiveConnections === true);
  const expert = useSettings((s) => s.expert);
  const connected = useConnection((s) => s.state === "connected" && s.purpose === "normal");
  const mode = useConnection((s) => s.adaptive);
  const counters = useConnection((s) => s.adaptiveCounters);
  const compatible = useServers((s) => activeServers(s.servers, s.selected).some(({ profile }) => supportsAdaptiveConnections(profile)));
  const bonding = useConnection((s) => s.bondRequested) || counters?.bonded !== undefined;
  const staged = useServers((s) => s.selected);
  const switching = useSettings((s) => !!staged && (s.priorityServerId === staged || s.bondServerId === staged));
  const applied = mode !== null && mode !== "off";
  const priority = useConnection((s) => s.priorityRequested) || counters?.paced !== undefined;
  const pending = !switching && !bonding && !priority && connected && mode !== null && (enabled ? compatible && !applied : applied);
  const total = counters ? counters.shared + counters.reserved : 0;

  let hint = "Try up to four Stealth+ connections to reduce delays during transfers.";
  if (priority && bonding && !counters?.misses && mode !== "fallback") {
    hint = "Bonding and prioritisation share one upload budget. Your adaptive preference is saved.";
  } else if (priority) {
    hint = "Dynamic prioritisation includes adaptive scheduling. Your preference is saved.";
  } else if (bonding) {
    hint = "Paused while multi-tunnel bonding is selected. Your preference is saved.";
  } else if (pending) {
    hint = `Turns ${enabled ? "on" : "off"} next time you connect. Reconnecting now briefly interrupts the VPN.`;
  } else if (enabled) {
    if (connected && (mode === "checking" || !mode)) hint = "Checking the current connection…";
    else if (connected && mode === "fallback") hint = "Using standard connections while adaptive scheduling is paused.";
    else if (connected && mode === "active") hint = "Active on Stealth+. One connection is reserved for small requests under load.";
    else if (connected && mode === "ready") hint = "Ready when Umbra selects a compatible Stealth+ server.";
    else if (!compatible) hint = "Saved for Stealth+. Your current selection uses standard connections.";
    else hint = "Ready for Stealth+. Umbra will use up to four connections as needed.";
  }

  return (
    <Row
      icon={<Waypoints size={17} />}
      title={<span className="adaptive-title">Adaptive connections <Pill>Experimental</Pill></span>}
      hint={
        <>
          <span id="adaptive-hint" aria-live="polite">{hint}</span>
          {pending && (
            <button type="button" className="btn btn--ghost btn--sm adaptive-apply"
              onClick={() => { haptic("selection"); void reconnectIfConnected(); }}>
              <RefreshCw size={14} aria-hidden /> Reconnect now
            </button>
          )}
          {expert && !pending && connected && counters && total > 0 && (
            <span className="adaptive-counts">
              {counters.reserved} of {total} streams used the reserve
              {counters.cooldowns > 0 && ` · ${counters.cooldowns} cooldown${counters.cooldowns === 1 ? "" : "s"}`}
            </span>
          )}
        </>
      }
    >
      <Toggle label="Adaptive connections (experimental)" describedBy="adaptive-hint" disabled={bonding || priority} checked={enabled}
        onChange={(adaptiveConnections) => useSettings.getState().set({ adaptiveConnections })} />
    </Row>
  );
}

function TikTokRows({ apply }: { apply: (patch: Partial<SettingsState>) => void }) {
  const { tiktokMode, tiktokKeepIp, matchExitLocation, set } = useSettings();
  const kept = useConnection((s) => s.keptDestinations);
  const caps = useConnection((s) => s.caps);
  const connected = useConnection((s) => s.state === "connected" && s.purpose === "normal");
  const status = useConnection((s) => s.locationStatus);
  const city = useConnection((s) => s.exit?.city);
  if (!caps) return null;
  const android = caps.platform === "android";
  const setup = "In Developer options → Select mock location app, choose Umbra.";
  const hint = !matchExitLocation ? setup
    : caps.mock ? "Preview only. Location is unchanged."
    : !connected ? "Waiting for a VPN connection. " + setup
    : status === "active" ? "Sending a mock location" + (city ? " near " + city : " near the VPN exit") + "."
    : status === "setup" ? setup
    : status === "disabled" ? "Turn on Location in Android settings."
    : status === "unavailable" ? "No coordinates for this exit. Try another server."
    : status === "error" ? "Check your mock location settings. Turn this off and back on to retry."
    : "Checking VPN location…";
  return <>
    <Row icon={<Music2 size={17} />} title="TikTok mode"
      hint={android
        ? "Route known TikTok sites and apps through the VPN, overriding their direct exceptions. SIM and account region stay the same."
        : "Route known TikTok sites through the VPN, overriding their direct exceptions. Device location stays the same."}>
      <Toggle label="TikTok mode" checked={tiktokMode} onChange={(on) =>
        apply(on ? { tiktokMode: true } : { tiktokMode: false, tiktokKeepIp: false, matchExitLocation: false })} />
    </Row>
    {android && tiktokMode && <Row icon={<Route size={17} />} title="TikTok IP test"
      hint={<span id="destination-hint">Keep the original server IP for known TikTok sites. Changing this reconnects the VPN.
        {tiktokKeepIp && connected && (kept === null
          ? " Waiting for the VPN counter…"
          : ` ${kept} ${kept === 1 ? "match" : "matches"} this session.`)}
      </span>}>
      <Toggle label="TikTok IP test" describedBy="destination-hint" checked={tiktokKeepIp}
        onChange={(on) => apply({ tiktokKeepIp: on })} />
    </Row>}
    {android && tiktokMode && <Row icon={<MapPin size={17} />} title="Match VPN location"
      hint={<span id="location-hint">Changes Android location for all apps while connected, including Maps. Apps can detect mock locations. {hint}</span>}>
      <Toggle label="Match VPN location" describedBy="location-hint" checked={matchExitLocation}
        onChange={(on) => set({ matchExitLocation: on })} />
    </Row>}
  </>;
}

export function Settings() {
  const s = useSettings();
  const apply = useApply();
  const caps = useConnection((x) => x.caps);
  const [advanced, setAdvanced] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const desktop = caps ? !caps.mobile : true;

  return (
    <div className="page">
      <header className="page__head">
        <div>
          <h1 className="page__title">Settings</h1>
        </div>
      </header>

      <CloudCard />

      <Card title="Connection">
        {s.expert && (
          <div className="setting">
            <div className="setting__top">
              <span className="row__icon">
                <Route size={17} />
              </span>
              <span className="row__text">
                <span className="row__title">What goes through the VPN</span>
                <span className="row__hint">
                  {s.routing === "smart"
                    ? "Sites in China connect directly by default. Other sites use the VPN."
                    : s.directSites.length || (caps?.platform === "android" && s.excludedApps.length)
                      ? "All sites use the VPN, except your direct connections."
                      : "All sites use the VPN, including sites in China."}
                </span>
              </span>
            </div>
            <Segmented
              value={s.routing}
              onChange={(routing) => apply({ routing })}
              options={[
                { value: "smart", label: "Smart" },
                { value: "global", label: "Everything" },
              ]}
            />
          </div>
        )}
        <TikTokRows apply={apply} />
        {s.expert && <SitesRow apply={apply} />}
        {caps?.platform === "android" && <AppsRow apply={apply} />}

        {desktop && s.expert && (
          <div className="setting">
            <div className="setting__top">
              <span className="row__icon">
                <Laptop size={17} />
              </span>
              <span className="row__text">
                <span className="row__title">Protection level</span>
                <span className="row__hint">
                  {s.tunnelMode === "proxy"
                    ? "Browsers and most apps are protected. No admin rights needed."
                    : "Every app on this computer is protected, including games and terminals. Needs administrator rights."}
                </span>
              </span>
            </div>
            <Segmented
              value={s.tunnelMode}
              onChange={(tunnelMode) => apply({ tunnelMode })}
              options={[
                { value: "proxy", label: "Apps & browsers" },
                { value: "tun", label: "Whole device" },
              ]}
            />
          </div>
        )}

        {caps?.platform === "macos" && s.tunnelMode === "tun" && (
          <Row
            icon={<Laptop size={17} />}
            title="Approve once per session"
            hint={s.macSession
              ? "After you approve, reconnect or change servers without another prompt until you quit Umbra. No password is saved."
              : "macOS will ask each time you connect. Quit Umbra to end any existing approval. Automatic repairs are paused."}
          >
            <Toggle label="Approve once per session" checked={s.macSession} onChange={(macSession) => apply({ macSession })} />
          </Row>
        )}
        <Row icon={<Ban size={17} />} title="Block ads & trackers">
          <Toggle label="Block ads" checked={s.blockAds} onChange={(blockAds) => apply({ blockAds })} />
        </Row>
        {(caps?.platform === "android" || caps?.platform === "macos") && <><AdaptiveConnectionsRow /><TransferRow priority /><TransferRow priority={false} /></>}
        <Row icon={<Power size={17} />} title="Connect on startup">
          <Toggle label="Auto-connect" checked={s.autoConnect} onChange={(autoConnect) => s.set({ autoConnect })} />
        </Row>
        {s.expert && (
          <Row icon={<EyeOff size={17} />} title="Hide my IP address on screen" hint="Handy when sharing screenshots">
            <Toggle label="Hide IP" checked={s.hideIp} onChange={(hideIp) => s.set({ hideIp })} />
          </Row>
        )}
        {hapticsAvailable() && (
          <Row icon={<Vibrate size={17} />} title="Haptic feedback" hint="Follows system settings">
            <button
              type="button"
              className="btn btn--ghost btn--sm haptic-preview"
              disabled={!s.haptics}
              aria-label="Try connection feedback"
              onClick={() => haptic("success")}
            >
              Try
            </button>
            <Toggle label="Haptic feedback" checked={s.haptics} onChange={(haptics) => s.set({ haptics })} />
          </Row>
        )}
      </Card>

      {s.expert && (
        <Card title="Appearance">
          <div className="swatches" role="radiogroup" aria-label="Accent colour">
            {ACCENTS.map((a) => (
              <button
                key={a.id}
                type="button"
                role="radio"
                aria-checked={s.accent === a.id}
                className={`swatch ${s.accent === a.id ? "swatch--on" : ""}`}
                onClick={() => {
                  if (s.accent !== a.id) haptic("selection");
                  s.set({ accent: a.id });
                }}
              >
                <span className="swatch__chip" style={{ background: a.color }}>
                  {s.accent === a.id && <motion.span layoutId="swatch-ring" className="swatch__ring" />}
                </span>
                <span className="swatch__label">{a.label}</span>
              </button>
            ))}
          </div>
        </Card>
      )}

      {s.expert && (
        <Card className="adv">
          <button type="button" className="adv__toggle" onClick={() => setAdvanced((v) => !v)} aria-expanded={advanced}>
            <span className="card__title">Advanced</span>
            <motion.span animate={{ rotate: advanced ? 180 : 0 }}>
              <ChevronDown size={18} />
            </motion.span>
          </button>
          <AnimatePresence initial={false}>
            {advanced && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
                style={{ overflow: "hidden" }}
              >
                {desktop && (
                  <>
                    <Row icon={<Network size={17} />} title="Local proxy ports" hint="SOCKS / HTTP – for apps that need manual setup">
                      <NumberField label="SOCKS port" value={s.ports.socks} onCommit={(socks) => apply({ ports: { ...s.ports, socks } })} />
                      <NumberField label="HTTP port" value={s.ports.http} onCommit={(http) => apply({ ports: { ...s.ports, http } })} />
                    </Row>
                    <Row icon={<Wifi size={17} />} title="Share with my local network" hint="Let other devices use this computer's proxy">
                      <Toggle label="Allow LAN" checked={s.allowLan} onChange={(allowLan) => apply({ allowLan })} />
                    </Row>
                  </>
                )}
                <div className="setting">
                  <DnsField label="Secure DNS (through the VPN)" value={s.remoteDns} onCommit={(remoteDns) => apply({ remoteDns })} />
                  <DnsField label="Local DNS (for China sites)" value={s.domesticDns} local onCommit={(domesticDns) => apply({ domesticDns })} />
                </div>
                <ApiAddress />
                <Row icon={<ScrollText size={17} />} title="Connection log" hint="Useful when something doesn't work" onClick={() => setLogsOpen(true)} />
                <Row
                  icon={<RotateCcw size={17} />}
                  title="Reset settings"
                  onClick={() => {
                    apply({ ...DEFAULT_SETTINGS, tunnelMode: desktop ? DEFAULT_SETTINGS.tunnelMode : "tun" });
                    toast({ kind: "success", title: "Settings reset" });
                  }}
                />
              </motion.div>
            )}
          </AnimatePresence>
        </Card>
      )}

      <Card title="About & support">
        <Row
          icon={<Cpu size={17} />}
          title="Umbra"
          hint={s.expert ? `App ${APP_VERSION} · Xray core ${caps?.coreVersion ?? "—"}${caps?.mock ? " · preview mode" : ""}` : `Version ${APP_VERSION}`}
        />
        {caps && <DiagnosticsRow caps={caps} />}
        <UpdateRows />
        {s.expert && (
          <Row
            icon={<Scale size={17} />}
            title="License"
            hint="Free for personal use · PolyForm Noncommercial 1.0.0"
            onClick={() => void engine.openUrl(`https://github.com/${PUBLIC_REPO}/blob/main/LICENSE.md`).catch(() => undefined)}
          />
        )}
      </Card>

      <Card className="mode">
        <Row
          icon={<SlidersHorizontal size={17} />}
          title="Expert mode"
          hint={
            s.expert
              ? "Latency, usage and routing controls are visible"
              : s.directSites.length || s.proxySites.length
                ? "Shows technical settings. Your own websites keep applying while it's off"
                : "Show latency, usage and routing controls"
          }
        >
          <Toggle label="Expert mode" checked={s.expert} onChange={(expert) => s.set({ expert })} />
        </Row>
      </Card>

      <LogsSheet open={logsOpen} onClose={() => setLogsOpen(false)} />
    </div>
  );
}

/** Desktop and Android: where updates stand, and whether they happen by themselves */
function UpdateRows() {
  const u = useUpdates();
  const auto = useSettings((s) => s.autoUpdate);
  const set = useSettings((s) => s.set);
  if (u.status === "off") return null;
  const pct = Math.round((u.progress ?? 0) * 100);
  const hint =
    u.status === "checking"
      ? "Checking…"
      : u.status === "available"
        ? `Umbra ${u.version} is available`
        : u.status === "downloading"
          ? `Downloading Umbra ${u.version} · ${pct}%`
          : u.status === "ready"
            ? u.android
              ? `Umbra ${u.version} is ready. It installs a few minutes after you leave Umbra while you're disconnected.`
              : `Umbra ${u.version} is ready. It installs when you quit.`
            : u.status === "installing"
              ? "Installing…"
              : u.checkedAt
                ? `Up to date · checked ${relativeTime(u.checkedAt)}`
                : "Up to date";
  const action =
    u.status === "ready" ? (
      <button type="button" className="btn btn--primary btn--sm" onClick={() => void installNow()}>
        {u.android ? "Install" : "Restart"}
      </button>
    ) : u.status === "available" ? (
      <button type="button" className="btn btn--primary btn--sm" onClick={() => void installNow()}>
        Update
      </button>
    ) : u.status === "idle" || u.status === "error" ? (
      <button type="button" className="btn btn--ghost btn--sm" onClick={() => void checkForUpdates(true)}>
        Check now
      </button>
    ) : null;
  return (
    <>
      <Row icon={<RefreshCw size={17} />} title="Updates" hint={hint}>
        {action}
      </Row>
      <Row
        icon={<Download size={17} />}
        title="Update automatically"
        hint={
          u.android
            ? "Downloads new versions on Wi-Fi and installs them while you're away from Umbra, never while connected"
            : "Downloads new versions in the background and installs them when you quit"
        }
      >
        <Toggle label="Update automatically" checked={auto} onChange={(autoUpdate) => set({ autoUpdate })} />
      </Row>
    </>
  );
}

/** Where Umbra Cloud is: set in each build; changeable for testing against a local or staging API */
function ApiAddress() {
  const apiUrl = useAccount((s) => s.apiUrl);
  const signedIn = useAccount((s) => s.token !== null);
  const [v, setV] = useState(apiUrl);
  useEffect(() => setV(apiUrl), [apiUrl]);
  const commit = () => {
    const next = v.trim().replace(/\/+$/, "");
    if (next === apiUrl) return;
    if (next && next !== DEFAULT_API && !validApiAddress(next)) {
      setV(apiUrl);
      toast({
        kind: "error",
        title: "That isn't an address Umbra can use",
        body: "It has to start with https:// (http:// only works for this computer itself).",
      });
      return;
    }
    if (signedIn) {
      setV(apiUrl);
      toast({ kind: "info", title: "Sign out of Umbra Cloud first", body: "The address can only change while signed out." });
      return;
    }
    setApiAddress(next);
    toast({ kind: "success", title: next ? "Umbra Cloud address saved" : "Umbra Cloud switched off" });
  };
  return (
    <div className="setting">
      <span className="row__title">Umbra Cloud address</span>
      <span className="row__hint">For testing against another account server. Default: {DEFAULT_API || "none in this build"}</span>
      <input
        className="field field--sm mono"
        value={v}
        placeholder="https://…"
        onChange={(e) => setV(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        spellCheck={false}
        autoCapitalize="off"
      />
    </div>
  );
}

function LogsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [lines, setLines] = useState<string[]>([]);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const load = () => engine.logs().then((l) => alive && setLines(l)).catch(() => {});
    load();
    const t = setInterval(load, 2000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [open]);
  return (
    <Sheet open={open} onClose={onClose} title="Connection log">
      <pre className="logs mono">{lines.length ? lines.join("\n") : "Nothing logged yet."}</pre>
    </Sheet>
  );
}
