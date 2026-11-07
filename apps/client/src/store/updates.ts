import type { Update } from "@tauri-apps/plugin-updater";
import { create } from "zustand";
import { isTauri } from "../lib/engine/tauri";
import { rememberToReconnect } from "../lib/relaunch";
import { disconnect, useConnection } from "./connection";
import { useSettings } from "./settings";
import { toast } from "./toast";

/**
 * Updates the way Wave does them: look for a new version in the background,
 * download it quietly, then either restart into it when you click, or install
 * it when you quit. Desktop only, and only in builds signed for updates.
 */
export type UpdateStatus =
  | "off" // this build can't update itself (phones, or no update signing key)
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
}

export const useUpdates = create<UpdatesState>()(() => ({
  status: "off",
  version: null,
  progress: null,
  error: null,
  checkedAt: null,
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
  if (mobile) return;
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
