import { invoke } from "@tauri-apps/api/core";
import { useSettings } from "../store/settings";

/**
 * Haptic feedback on phones (Taptic Engine on iPhone, the system haptics on
 * Android). Fire-and-forget; does nothing on desktop, in the browser preview,
 * or when the user turned haptics off in Settings.
 */
export type HapticKind = "light" | "medium" | "heavy" | "selection" | "success" | "warning" | "error";

let available = false;

/** Called once the engine reports it's running on a phone. */
export function setHapticsAvailable(on: boolean) {
  available = on;
}

export function hapticsAvailable() {
  return available;
}

export function haptic(kind: HapticKind = "light") {
  if (!available || !useSettings.getState().haptics) return;
  void invoke("plugin:vpn|haptic", { options: { kind } }).catch(() => {});
}
