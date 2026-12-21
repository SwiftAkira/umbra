import { invoke } from "@tauri-apps/api/core";
import type { Update } from "@tauri-apps/plugin-updater";
import { create } from "zustand";
import { engine } from "../lib/engine";
import { isTauri } from "../lib/engine/tauri";
import { rememberToReconnect } from "../lib/relaunch";
import { ANDROID_FEED, isNewerVersion, parseAndroidFeed, type AndroidRelease } from "../lib/updateFeed";
import { connect, disconnect, useConnection } from "./connection";
import { useSettings } from "./settings";
import { toast } from "./toast";

/**
 * Updates the way Wave does them: look for a new version in the background,
 * download it quietly, then either restart into it when you click, or install
 * it when you quit. On desktop through Tauri's signed updater (builds signed for
 * updates only); on Android through the plugin's own updater (AppUpdates.kt),
 * which installs while you're not using Umbra and never while connected.
 */
export type UpdateStatus =
  | "off" // this build can't update itself (iPhone, or no update signing key)
  | "idle"
  | "checking"
  | "available" // found, not downloaded yet (automatic updates are off)
  | "downloading"
  | "ready" // downloaded: installs on quit, or on "Restart"
  | "installing"
  | "error";

interface UpdatesState {
  status: UpdateStatus;
  version: string | null;
  progress: number | null;
  error: string | null;
  checkedAt: number | null;
  /** Android's updater: installs while you're away instead of on quit */
  android: boolean;
}

export const useUpdates = create<UpdatesState>()(() => ({
  status: "off",
  version: null,
  progress: null,
  error: null,
  checkedAt: null,
  android: false,
}));

const set = useUpdates.setState;
const get = useUpdates.getState;

const FIRST_CHECK_MS = 20_000;
const EVERY_MS = 6 * 60 * 60_000;

let pending: Update | null = null;
let downloaded = false;
let preview = false;

export function initUpdates(mobile: boolean) {
  if (!isTauri()) {
    // Browser preview: ?update shows what a downloaded update looks like
    if (new URLSearchParams(location.search).has("update")) {
      preview = true;
      set({ status: "ready", version: "0.2.0", progress: 1, checkedAt: Date.now() });
    }
    return;
  }
  if (mobile) {
    if (useConnection.getState().caps?.platform === "android") void initAndroid();
    return;
  }
  set({ status: "idle" });
  setTimeout(() => void checkForUpdates(), FIRST_CHECK_MS);
  setInterval(() => void checkForUpdates(), EVERY_MS);
  void installOnQuit();
}

/** Builds without the update signing key don't have the updater at all */
const unavailable = (e: unknown) => /not found|not allowed|unknown|plugin/i.test(String(e));

export async function checkForUpdates(manual = false) {
  const s = get().status;
  if (s === "off" || s === "checking" || s === "downloading" || s === "installing" || s === "ready") return;
  if (get().android) return checkAndroid(manual);
  set({ status: "checking", error: null });
  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const update = await check();
    set({ checkedAt: Date.now() });
    if (!update) {
      set({ status: "idle" });
      if (manual) toast({ kind: "success", title: "Umbra is up to date" });
      return;
    }
    pending = update;
    downloaded = false;
    set({ status: "available", version: update.version });
    if (manual || useSettings.getState().autoUpdate) await download();
  } catch (e) {
    if (unavailable(e)) return set({ status: "off" });
    set({ status: "idle", error: String(e) });
    if (manual) toast({ kind: "error", title: "Couldn't check for updates", body: "Check your connection and try again." });
  }
}

async function download() {
  if (!pending) return;
  set({ status: "downloading", progress: 0 });
  let total = 0;
  let got = 0;
  try {
    await pending.download((ev) => {
      if (ev.event === "Started") total = ev.data.contentLength ?? 0;
      else if (ev.event === "Progress") {
        got += ev.data.chunkLength;
        if (total) set({ progress: Math.min(1, got / total) });
      }
    });
    downloaded = true;
    set({ status: "ready", progress: 1 });
    toast({
      kind: "success",
      title: `Umbra ${pending.version} is ready`,
      body: "It installs when you quit Umbra, or restart now from the sidebar or Settings.",
    });
  } catch (e) {
    set({ status: "available", error: String(e), progress: null });
  }
}

/** Install now and start the new version. Disconnects first, and reconnects after. */
export async function installNow() {
  if (preview) {
    toast({ kind: "info", title: "Preview", body: "The app would now restart into the new version." });
    return;
  }
  if (get().android) return installAndroid();
  if (!pending) return;
  const was = useConnection.getState().state;
  set({ status: "installing" });
  try {
    if (was === "connected" || was === "connecting") {
      rememberToReconnect();
      await disconnect();
    }
    if (downloaded) await pending.install();
    else await pending.downloadAndInstall();
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
  } catch (e) {
    set({ status: downloaded ? "ready" : "available", error: String(e) });
    toast({ kind: "error", title: "Couldn't install the update", body: "Download the new version from the website instead." });
  }
}

/** Like Wave: a downloaded update installs itself when you quit */
async function installOnQuit() {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().onCloseRequested(async (event) => {
    if (get().status !== "ready" || !pending || !downloaded || !useSettings.getState().autoUpdate) return;
    event.preventDefault();
    set({ status: "installing" });
    try {
      await disconnect();
      await pending.install();
    } catch (e) {
      console.warn("installing the update on quit failed", e);
    }
    const { exit } = await import("@tauri-apps/plugin-process");
    await exit(0);
  });
}

/* ------------------------------------------------------------------ */
/* Android: the release's android-update.json, AppUpdates.kt does the rest */
/* ------------------------------------------------------------------ */

interface AndroidUpdateState {
  installed: string;
  staged: string | null;
  progress: number | null;
  error: string | null;
  unmetered: boolean;
}

const androidState = () => invoke<AndroidUpdateState>("plugin:vpn|update_status");

let release: AndroidRelease | null = null;
let reconnectAfter = false;
let installWatch: ReturnType<typeof setInterval> | null = null;

// Serialize toggles so a slower native call can't undo the last choice.
let preferenceWrite = Promise.resolve();
function syncAutomatic(enabled: boolean) {
  preferenceWrite = preferenceWrite
    .then(() => invoke<void>("plugin:vpn|update_auto", { enabled }))
    .catch(() => {
      toast({ kind: "error", title: "Couldn't sync automatic updates with Android", body: "Reopen Umbra to retry." });
    });
}

async function initAndroid() {
  let st: AndroidUpdateState;
  try {
    st = await androidState();
  } catch {
    return; // a build without self-updates
  }
  syncAutomatic(useSettings.getState().autoUpdate);
  useSettings.subscribe((current, previous) => {
    if (current.autoUpdate !== previous.autoUpdate) syncAutomatic(current.autoUpdate);
  });
  set(st.staged ? { android: true, status: "ready", version: st.staged, progress: 1 } : { android: true, status: "idle" });
  setTimeout(() => void checkForUpdates(), FIRST_CHECK_MS);
  setInterval(() => void checkForUpdates(), EVERY_MS);
}

async function checkAndroid(manual: boolean) {
  set({ status: "checking", error: null });
  try {
    // Through the tunnel while connected, so it also works where GitHub is blocked
    const r = await engine.httpGet(ANDROID_FEED, 15_000);
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    const found = parseAndroidFeed(r.body);
    set({ checkedAt: Date.now() });
    if (!found || !isNewerVersion(found.version, __APP_VERSION__)) {
      set({ status: "idle" });
      if (manual) toast({ kind: "success", title: "Umbra is up to date" });
      return;
    }
    release = found;
    set({ status: "available", version: found.version });
    // Like Wave: by itself only on Wi-Fi; when you ask, on any connection
    if (manual || (useSettings.getState().autoUpdate && (await androidState()).unmetered)) await downloadAndroid();
  } catch (e) {
    set({ status: "idle", error: String(e) });
    if (manual) toast({ kind: "error", title: "Couldn't check for updates", body: "Check your connection and try again." });
  }
}

async function downloadAndroid() {
  const r = release;
  if (!r) return;
  set({ status: "downloading", progress: 0 });
  const poll = setInterval(() => {
    androidState()
      .then((st) => st.progress != null && set({ progress: st.progress }))
      .catch(() => {});
  }, 1000);
  try {
    await invoke("plugin:vpn|update_download", {
      options: { url: r.url, sha256: r.sha256, version: r.version, auto: useSettings.getState().autoUpdate },
    });
    set({ status: "ready", progress: 1 });
    toast({
      kind: "success",
      title: `Umbra ${r.version} is ready`,
      body: useSettings.getState().autoUpdate
        ? "It installs a few minutes after you leave Umbra while you're disconnected, or tap Update ready."
        : "Tap Update ready to install it.",
    });
  } catch (e) {
    set({ status: "available", error: String(e), progress: null });
  } finally {
    clearInterval(poll);
  }
}

/** Install now: disconnects first (installing ends the app); the VPN comes back by itself after */
async function installAndroid() {
  if (get().status === "available") await downloadAndroid();
  if (get().status !== "ready") return;
  const was = useConnection.getState().state;
  reconnectAfter = was === "connected" || was === "connecting";
  set({ status: "installing" });
  try {
    if (reconnectAfter) await disconnect();
    if (useConnection.getState().state !== "disconnected" && useConnection.getState().state !== "error") {
      throw new Error("Wait for the VPN to disconnect before installing");
    }
    await invoke("plugin:vpn|update_install", { options: { reconnect: reconnectAfter } });
    // Android asks "Update Umbra?" (the first time), then the new version replaces this one.
    // If we're still here, it was cancelled or failed; the plugin says so.
    let seconds = 0;
    if (installWatch) clearInterval(installWatch);
    installWatch = setInterval(() => {
      seconds++;
      androidState()
        .then((st) => {
          if (st.error) installFailed(st.error);
          else if (seconds > 600) installFailed(null);
        })
        .catch(() => {});
    }, 1000);
  } catch (e) {
    installFailed(String(e));
  }
}

function installFailed(error: string | null) {
  if (installWatch) clearInterval(installWatch);
  installWatch = null;
  set({ status: "ready", error });
  toast({ kind: "error", title: "Umbra wasn't updated", body: "Tap Update ready to try again." });
  if (reconnectAfter) {
    reconnectAfter = false;
    void connect();
  }
}
