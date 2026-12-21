import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { useConnection } from "./connection";
import { useSettings } from "./settings";
import { initUpdates, useUpdates } from "./updates";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../lib/engine/tauri", () => ({ isTauri: () => true, TauriEngine: class {} }));
vi.hoisted(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
});

it("syncs automatic installation even for a previously downloaded APK", async () => {
  vi.useFakeTimers();
  try {
    useConnection.setState({ caps: { platform: "android", mobile: true, modes: ["tun"] } });
    vi.mocked(invoke).mockResolvedValueOnce({ staged: "0.1.8.88" });
    initUpdates(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(useUpdates.getState().status).toBe("ready");
    expect(invoke).toHaveBeenLastCalledWith("plugin:vpn|update_auto", { enabled: true });
    useSettings.getState().set({ autoUpdate: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(invoke).toHaveBeenLastCalledWith("plugin:vpn|update_auto", { enabled: false });
    expect(useUpdates.getState().status).toBe("ready");
    useSettings.getState().reset();
    await vi.advanceTimersByTimeAsync(0);
    expect(invoke).toHaveBeenLastCalledWith("plugin:vpn|update_auto", { enabled: true });
  } finally {
    vi.useRealTimers();
  }
});
