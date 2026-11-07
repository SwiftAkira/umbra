import { animate, motion, useMotionValue, useReducedMotion, useTransform, type AnimationPlaybackControls } from "motion/react";
import { useEffect, useMemo, useRef } from "react";
import { clamp01, flow, type Field } from "../lib/dither";
import { haptic } from "../lib/haptics";
import { useConnection } from "../store/connection";
import { DitherCanvas } from "./Dither";
import "./Eclipse.css";

/** What the eclipse shows: the engine's state, plus "connected but nothing gets through" and "no servers yet" */
export type EclipseView =
  | "empty"
  | "disconnected"
  | "connecting"
  | "connected"
  | "unreachable"
  | "disconnecting"
  | "error";

interface Props {
  view: EclipseView;
  onConnect: () => void;
  onDisconnect: () => void;
}

// Geometry in a 300×300 box. The sun sits in the middle; the moon rests up and to
// the right, just biting into it, and slides over it to connect (total eclipse = protected).
const VB = 300;
const C = VB / 2;
const R = 62;
const MOON_R = R * 1.035;
const DIR = { x: 0.8, y: -0.6 };
const REST = R * 1.62;

/** How far the moon has travelled across the sun (0 = resting, 1 = totality) for each view */
const POSITION: Record<EclipseView, number> = {
  empty: -0.18,
  disconnected: 0,
  error: 0,
  connecting: 0.84,
  connected: 1,
  unreachable: 1,
  disconnecting: 0.3,
};

const LIT = new Set<EclipseView>(["connecting", "connected", "unreachable"]);

/** 0..1 from bytes/s on a log scale: ~10 KB/s → 0, ~30 MB/s → 1 */
const level = (bps: number) => clamp01(Math.log10(1 + bps / 1e4) / Math.log10(1 + 3e7 / 1e4));

/** Cheap per-cell hash for twinkles */
const hash = (a: number, b: number, c: number) => {
  const h = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453;
  return h - Math.floor(h);
};

/**
 * The connect control. Unprotected, the sun stands in the open; slide the moon
 * across it (or tap) and it becomes a total eclipse: you're in the umbra. The
 * corona that rings the dark moon grows and brightens with your live traffic.
 */
export function Eclipse({ view, onConnect, onDisconnect }: Props) {
  const reduce = useReducedMotion();
  const p = useMotionValue(POSITION[view]);
  const cx = useTransform(p, (v) => C + DIR.x * REST * (1 - v));
  const cy = useTransform(p, (v) => C + DIR.y * REST * (1 - v));

  // Everything the light field needs, read every frame without re-rendering
  const live = useRef({ view, p: POSITION[view], down: 0, up: 0, since: performance.now() / 1000 });
  useEffect(() => {
    live.current.view = view;
    live.current.since = performance.now() / 1000;
  }, [view]);
  useEffect(() => p.on("change", (v) => void (live.current.p = v)), [p]);
  useEffect(() => {
    // Smooth the traffic level so the corona swells and settles instead of jumping
    let raf = 0;
    const loop = () => {
      const { speed } = useConnection.getState();
      const k = live.current;
      k.down += (level(speed.down) - k.down) * 0.06;
      k.up += (level(speed.up) - k.up) * 0.06;
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Glide the moon to where the current state says it belongs
  const drag = useRef<{ x: number; y: number; p0: number; scale: number; moved: boolean; tick: number } | null>(null);
  const anim = useRef<AnimationPlaybackControls | null>(null);
  useEffect(() => {
    if (drag.current?.moved) return;
    anim.current?.stop();
    const to = POSITION[view];
    anim.current = reduce
      ? animate(p, to, { duration: 0 })
      : view === "connecting"
        ? animate(p, to, { duration: 1.4, ease: [0.22, 1, 0.36, 1] })
        : animate(p, to, { type: "spring", stiffness: view === "connected" ? 90 : 140, damping: view === "connected" ? 14 : 20 });
  }, [view, p, reduce]);

  const field = useMemo<Field>(() => makeField(live), []);
  const lit = LIT.has(view);
  const tone = view === "unreachable" || view === "error" ? "--danger-rgb" : lit ? "--accent-rgb" : "--oat-rgb";
  const on = view === "connected" || view === "unreachable";
  const busy = view === "connecting" || view === "disconnecting";
  const label = on ? "Disconnect" : busy ? "Cancel" : "Connect";

  const settle = () => {
    anim.current?.stop();
    anim.current = animate(p, POSITION[live.current.view], { type: "spring", stiffness: 160, damping: 20 });
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (view === "empty" || e.button !== 0) return;
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    anim.current?.stop();
    drag.current = { x: e.clientX, y: e.clientY, p0: p.get(), scale: VB / box.width, moved: false, tick: Math.floor(p.get() * 5) };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = (e.clientX - d.x) * d.scale;
    const dy = (e.clientY - d.y) * d.scale;
    if (!d.moved && Math.hypot(dx, dy) < 7) return;
    if (!d.moved) {
      d.moved = true;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    }
    // Only movement along the moon's path counts: towards the sun's centre is "more eclipse"
    const along = -(dx * DIR.x + dy * DIR.y) / REST;
    const next = Math.min(1.04, Math.max(-0.08, d.p0 + along));
    p.set(next);
    const tick = Math.floor(clamp01(next) * 5);
    if (tick !== d.tick) {
      d.tick = tick;
      haptic("selection");
    }
  };
  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (!d.moved) {
      haptic("medium");
      if (on || view === "connecting") onDisconnect();
      else onConnect();
      return;
    }
    const at = p.get();
    if (!on && view !== "connecting" && at > 0.55) {
      haptic("medium");
      onConnect();
    } else if ((on || view === "connecting") && at < 0.6) {
      haptic("medium");
      onDisconnect();
    } else settle();
  };

  return (
    <div
      className={`eclipse eclipse--${view}`}
      role="button"
      tabIndex={view === "empty" ? -1 : 0}
      aria-label={label}
      aria-pressed={on}
      aria-disabled={view === "empty"}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        drag.current = null;
        settle();
      }}
      onKeyDown={(e) => {
        if (view === "empty" || (e.key !== "Enter" && e.key !== " ")) return;
        e.preventDefault();
        haptic("medium");
        if (on || view === "connecting") onDisconnect();
        else onConnect();
      }}
    >
      <DitherCanvas
        className="eclipse__light"
        field={field}
        cell={3}
        colorVar={tone}
        alpha={view === "empty" ? 0.5 : 0.92}
        fps={reduce ? 0 : lit || busy ? 30 : 14}
      />
      <svg className="eclipse__svg" viewBox={`0 0 ${VB} ${VB}`} aria-hidden>
        <defs>
          <radialGradient id="eclipse-moon" cx="40%" cy="38%" r="72%">
            <stop offset="0%" stopColor="var(--char-850)" />
            <stop offset="100%" stopColor="var(--char-1000)" />
          </radialGradient>
        </defs>
        <motion.circle className="eclipse__moon" cx={cx} cy={cy} r={MOON_R} fill="url(#eclipse-moon)" />
        <motion.circle className="eclipse__rim" cx={cx} cy={cy} r={MOON_R} fill="none" />
      </svg>
    </div>
  );
}

/** The light: a dithered sun in the open, or a corona around the moon */
function makeField(live: React.RefObject<{ view: EclipseView; p: number; down: number; up: number; since: number }>): Field {
  return (x, y, t) => {
    const k = live.current!;
    const px = x * VB - C;
    const py = y * VB - C;
    const r = Math.hypot(px, py) / R; // 1 = the sun's edge
    if (r > 2.15) return 0;
    const a = Math.atan2(py, px);
    const p = clamp01(k.p);

    switch (k.view) {
      case "empty":
      case "disconnected":
      case "error":
      case "disconnecting": {
        // Daylight: a bright disc with a soft halo. Fades out as the moon covers it.
        const n = flow(x * 2.2, y * 2.2, t * 0.25);
        const disc = r < 1 ? (0.62 + 0.28 * (1 - r * r)) * (0.9 + 0.1 * n) : 0;
        const halo = r >= 1 ? Math.exp(-(r - 1) * 4.2) * (0.42 + 0.12 * n) : 0;
        const fade = k.view === "disconnecting" ? Math.max(0.35, 1 - p) : 1;
        return (disc + halo) * fade;
      }
      case "connecting": {
        // The corona gathers as the moon slides in, with a sweep running round it
        const since = t - k.since;
        const sweep = 0.5 + 0.5 * Math.sin(a * 2 - since * 4.5);
        const ring = r >= 0.97 ? Math.exp(-(r - 1) * 5.5) : r > 0.9 ? 0.5 : 0;
        return ring * (0.3 + 0.6 * sweep) * (0.35 + 0.65 * p) * (0.8 + 0.3 * flow(x * 3, y * 3, t));
      }
      case "connected":
      case "unreachable": {
        const dead = k.view === "unreachable";
        const traffic = dead ? 0.05 : k.down;
        // Thin bright chromosphere right at the moon's edge
        const edge = r > 0.98 && r < 1.07 ? 0.95 : 0;
        // Streamers: longer and brighter with more traffic, slowly turning
        const reach = 0.2 + 0.34 * traffic;
        const n = flow(Math.cos(a) * 1.4 + t * 0.05, Math.sin(a) * 1.4, t * 0.22);
        const streak = 0.5 + 0.5 * Math.sin(a * 9 + n * 2.6 + t * 0.12);
        const corona = r >= 1 ? Math.exp(-(r - 1) / reach) * (0.38 + 0.62 * streak) * (0.55 + 0.6 * traffic) : 0;
        // Upload twinkles near the rim
        const sparkle =
          r > 1.05 && r < 1.55 && hash(Math.floor(px / 5), Math.floor(py / 5), Math.floor(t * 7)) < k.up * 0.07 ? 1 : 0;
        let v = Math.max(edge, corona, sparkle) * (0.92 + 0.08 * Math.sin(t * 1.3));
        if (dead) v *= Math.sin(t * 19 + a * 3) > 0.2 ? 0.75 : 0.15; // sputtering
        // While the moon is still settling, the corona grows in with it
        return v * (0.25 + 0.75 * p * p);
      }
    }
  };
}
