import { clamp01, flow } from "./dither";

export type EclipseView = "empty" | "disconnected" | "connecting" | "connected" | "unreachable" | "disconnecting" | "error";

// The moon travels down and left, from a partial eclipse to totality.
export const SIZE = 300;
export const RADIUS = 62;
export const OFFSET = RADIUS * 1.62;
export const DIR = { x: 0.8, y: -0.6 };
export const POSITION: Record<EclipseView, number> = {
  empty: -0.18,
  disconnected: 0,
  error: 0,
  connecting: 0.85,
  connected: 1,
  unreachable: 1,
  disconnecting: 0.24,
};

/** Don't pull the moon backwards when a finger has already passed the waiting position. */
export function targetPosition(view: EclipseView, from: EclipseView, current: number) {
  if (view === "disconnecting") return Math.min(POSITION.disconnecting, clamp01(current));
  if (view === "connecting" && (from === "disconnected" || from === "error")) {
    return Math.max(POSITION.connecting, clamp01(current));
  }
  return POSITION[view];
}

export function travel(dx: number, dy: number) {
  return -(dx * DIR.x + dy * DIR.y) / OFFSET;
}

/** A vertical scroll or small movement during a connection mustn't toggle the VPN.
 * Once armed, allow about 6px of finger jitter before releasing the detent. */
export function commitsDrag(dx: number, dy: number, position: number, closing: boolean, armed = false) {
  const distance = Math.hypot(dx, dy);
  const along = travel(dx, dy) * OFFSET * (closing ? -1 : 1);
  const margin = armed ? 0.06 : 0;
  return along >= Math.max(armed ? 12 : 18, distance * (armed ? 0.65 : 0.68))
    && (closing ? position < 0.6 + margin : position > 0.55 - margin);
}

/** Logarithmic response, from 10 KB/s up to 30 MB/s. */
const level = (bps: number) => clamp01(Math.log1p(Math.max(0, bps) / 1e4) / Math.log1p(3000));

/**
 * The same field is used for taps, interactive drags and engine transitions.
 * The visible sun stays lit until the moon actually covers it. Its halo
 * gradually becomes a corona, with a single outward pulse at totality.
 */
export function eclipseLight() {
  let lastFrame = 0;
  let down = 0;
  let up = 0;

  return (time: number, position: number, view: EclipseView, elapsed: number, speed: { down: number; up: number }) => {
    const p = clamp01(position);
    const coverage = p * p * (3 - 2 * p);
    const connected = view === "connected";
    const pending = view === "connecting";
    const stalled = view === "unreachable";
    // Smooth by elapsed time, independent of screen refresh rate.
    const blend = lastFrame ? 1 - Math.exp(-4 * Math.max(0, time - lastFrame)) : 1;
    lastFrame = time;
    down += ((connected ? level(speed.down) : 0) - down) * blend;
    up += ((connected ? level(speed.up) : 0) - up) * blend;
    const reach = 0.22 + 0.28 * down;
    const shimmer = 0.96 + 0.04 * Math.sin(time * 1.3);
    const pulse = connected && elapsed < 0.92 ? 1 - elapsed / 0.92 : 0;
    const front = 1.01 + 1.08 * (1 - pulse);
    const scale = SIZE / RADIUS;

    return (x: number, y: number) => {
      const px = (x - 0.5) * scale;
      const py = (y - 0.5) * scale;
      const r2 = px * px + py * py;
      if (r2 > 4.41) return 0;
      if (r2 < 1) {
        if (p === 1) return 0;
        return (0.65 + 0.26 * (1 - r2)) * (0.92 + 0.08 * flow(x * 2.2, y * 2.2, time * 0.25));
      }

      const r = Math.sqrt(r2);
      const d = r - 1;
      const halo = 0.46 * Math.exp(-d * 4.5);
      if (!coverage) return halo;

      const a = Math.atan2(py, px);
      // Broad, slow rays. Traffic stretches the rays and lifts individual highlights.
      const streak = 0.5 + 0.5 * Math.sin(a * 9 + 1.25 * Math.sin(a * 4 - time * 0.34) + time * 0.23);
      const ray = (0.43 + 0.57 * streak) * (0.52 + 0.5 * down) * Math.exp(-d / reach);
      const sparkle = up * 0.15 * (1 - d / 1.1) * Math.max(0, Math.sin(232 * px + 157 * py + time * 2.8)) ** 8;
      const edge = 0.98 * Math.exp(-Math.max(0, d - 0.055) * 23);
      const sweep = pending && Number.isFinite(elapsed) ? 0.5 + 0.44 * Math.cos(a - elapsed * 4.8) : 1;
      const wave = pulse ? 0.44 * pulse * Math.exp(-70 * (r - front) ** 2) : 0;
      const corona = Math.min(1, Math.max(edge, ray + sparkle) * shimmer * sweep + wave);
      return halo * (1 - coverage) + corona * coverage * (stalled ? 0.55 : 1);
    };
  };
}
