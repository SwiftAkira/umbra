import { MockEngine } from "./mock";
import { TauriEngine, isTauri } from "./tauri";
import type { VpnEngine } from "./types";

export * from "./types";

/** Real engine inside the app, simulated engine in a plain browser tab. */
export const engine: VpnEngine = isTauri() ? new TauriEngine() : new MockEngine();
