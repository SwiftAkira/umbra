import { onBackButtonPress } from "@tauri-apps/api/app";
import type { PluginListener } from "@tauri-apps/api/core";
import { isTauri } from "./engine/tauri";

/**
 * Android's back button or gesture closes the sheet on top, as in other apps, instead of sending
 * Umbra to the background with the sheet still open (and what was changed in it not applied).
 * A back-button listener takes Back over completely, so there is one only while a sheet is open;
 * with none open, Back does what it always did.
 */
const open: (() => void)[] = [];
let listening: Promise<PluginListener | null> | null = null;

const onAndroid = () => isTauri() && /Android/i.test(navigator.userAgent);

/** Call when a sheet opens; call what it returns when it closes */
export function closeOnBack(close: () => void): () => void {
  open.push(close);
  if (!listening && onAndroid()) listening = onBackButtonPress(() => open.at(-1)?.()).catch(() => null);
  return () => {
    const i = open.lastIndexOf(close);
    if (i >= 0) open.splice(i, 1);
    if (!open.length && listening) {
      const l = listening;
      listening = null;
      void l.then((x) => x?.unregister()).catch(() => undefined);
    }
  };
}
