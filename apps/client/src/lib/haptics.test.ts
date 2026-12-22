import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSettings } from "../store/settings";
import { haptic, setHapticsAvailable } from "./haptics";

vi.hoisted(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
});

const send = vi.fn().mockResolvedValue(null);
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke: send } });
  vi.stubGlobal("document", { hidden: false });
  useSettings.setState({ haptics: true });
  setHapticsAvailable(true);
});

afterEach(() => {
  setHapticsAvailable(false);
  vi.unstubAllGlobals();
  vi.useRealTimers();
  send.mockClear();
});

it("keeps background results, disabled feedback, desktop and browser previews silent", () => {
  vi.stubGlobal("document", { hidden: true });
  haptic("success");
  vi.stubGlobal("document", { hidden: false });
  useSettings.setState({ haptics: false });
  haptic("toggleOff");
  useSettings.setState({ haptics: true });
  setHapticsAvailable(false);
  haptic("selection");
  setHapticsAvailable(true);
  vi.stubGlobal("window", {});
  haptic("medium");
  expect(send).not.toHaveBeenCalled();
});

it("sends the direction, ignores duplicate results and never queues delayed replays", () => {
  haptic("toggleOn");
  vi.advanceTimersByTime(150);
  haptic("toggleOff");
  vi.advanceTimersByTime(150);
  haptic("success");
  haptic("success");
  vi.advanceTimersByTime(500);
  expect(send.mock.calls.map(args => args.slice(0, 2))).toEqual(["toggleOn", "toggleOff", "success"].map(kind => [
    "plugin:vpn|haptic", { options: { kind } },
  ]));
});

it("bounds quick chart sweeps without delaying the next deliberate action", () => {
  for (let i = 0; i < 30; i++) {
    haptic("tick");
    vi.advanceTimersByTime(5);
  }
  expect(send).toHaveBeenCalledTimes(3);
  haptic("thresholdOn");
  expect(send.mock.lastCall?.[1]).toEqual({ options: { kind: "thresholdOn" } });
  vi.runAllTimers();
  expect(send).toHaveBeenCalledTimes(4);
});

it("keeps the UI usable when the native haptic fails", async () => {
  send.mockRejectedValueOnce(new Error("unavailable"));
  haptic("medium");
  await vi.advanceTimersByTimeAsync(300);
  haptic("success");
  expect(send).toHaveBeenCalledTimes(2);
});
