import { it, expect } from "vitest";
import { stability } from "./stability";

it("separates spikes, misses and jitter without bridging missed probes", () => {
  expect(stability([])).toEqual({ jitter: null, misses: 0, spikes: 0 });
  expect(stability([81, -1, 301])).toEqual({ jitter: null, misses: 1, spikes: 1 });
  expect(stability([99, 101, -1, 300, 295, 298])).toEqual({ jitter: 3, misses: 1, spikes: 1 });
});
