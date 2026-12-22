import { invoke } from "@tauri-apps/api/core";
import { useSettings } from "../store/settings";
import { isTauri } from "./engine/tauri";

/**
 * Haptic feedback on phones (Taptic Engine on iPhone, the system haptics on
 * Android). Fire-and-forget; does nothing on desktop, in the browser preview,
 * or when the user turned haptics off in Settings.
 */
export type HapticKind =
  | "light" | "medium" | "heavy"
  | "selection" | "tick"
  | "toggleOn" | "toggleOff" | "thresholdOn" | "thresholdOff"
  | "success" | "warning" | "error";

let available = false;
let last: { kind: HapticKind; at: number } | undefined;

/** Called once the engine reports it's running on a phone. */
export function setHapticsAvailable(on: boolean) {
  available = on;
  last = undefined;
}

export function hapticsAvailable() {
  return available;
}

export function haptic(kind: HapticKind = "light") {
  if (!available || !useSettings.getState().haptics || !isTauri() || document.hidden) return;
  // Drop surplus events instead of queuing vibrations after the finger has moved on.
  // A fast sweep over a month's data can cross several bars per frame.
  const at = performance.now();
  if (last) {
    const gap = at - last.at;
    if (kind === "tick" && gap < 65) return;
    if (kind === last.kind && gap < (kind === "success" || kind === "error" ? 250 : 40)) return;
  }
  last = { kind, at };
  void invoke("plugin:vpn|haptic", { options: { kind } }).catch(() => {});
}
