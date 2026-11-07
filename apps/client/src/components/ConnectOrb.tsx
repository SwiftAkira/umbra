import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Power, ShieldCheck } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import type { EngineState } from "../lib/engine";
import { DitherCanvas, makeHaloField } from "./Dither";
import "./ConnectOrb.css";
import { haptic } from "../lib/haptics";

interface Props {
  state: EngineState;
  onToggle: () => void;
  size?: number;
}

const EASE = [0.16, 1, 0.3, 1] as const;
const POINTS = 72;

/** Organic closed shape: a circle gently pushed around by a few slow waves. */
function blobPath(cx: number, cy: number, r: number, t: number, wobble: number) {
  const pts: [number, number][] = [];
  for (let i = 0; i < POINTS; i++) {
    const a = (i / POINTS) * Math.PI * 2;
    const k =
      1 +
      wobble *
        (0.55 * Math.sin(a * 2 + t * 0.9) + 0.35 * Math.sin(a * 3 - t * 0.7 + 1.3) + 0.25 * Math.sin(a * 5 + t * 1.3 + 0.4));
    pts.push([cx + Math.cos(a) * r * k, cy + Math.sin(a) * r * k]);
  }
  // Catmull-Rom → cubic Bézier for a smooth closed path
  let d = `M${pts[0]![0].toFixed(2)},${pts[0]![1].toFixed(2)}`;
  for (let i = 0; i < POINTS; i++) {
    const p0 = pts[(i - 1 + POINTS) % POINTS]!;
    const p1 = pts[i]!;
    const p2 = pts[(i + 1) % POINTS]!;
    const p3 = pts[(i + 2) % POINTS]!;
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += `C${c1x.toFixed(2)},${c1y.toFixed(2)},${c2x.toFixed(2)},${c2y.toFixed(2)},${p2[0].toFixed(2)},${p2[1].toFixed(2)}`;
  }
  return d + "Z";
}

/**
 * The connect button. A soft pebble that sits still when you're offline,
 * breathes and drifts when you're protected, with a dithered light field
 * flowing out behind it.
 */
export function ConnectOrb({ state, onToggle, size = 260 }: Props) {
  const reduce = useReducedMotion();
  const on = state === "connected";
  const busy = state === "connecting" || state === "disconnecting";
  const error = state === "error";
  const label = on ? "Disconnect" : busy ? "Cancel" : "Connect";

  const bodyRef = useRef<SVGPathElement>(null);
  const tintRef = useRef<SVGPathElement>(null);
  const wobble = useRef(0.006);

  // Animate the outline straight on the DOM – no React re-render per frame
  useEffect(() => {
    let raf = 0;
    const target = on ? 0.03 : busy ? 0.045 : 0.006;
    const loop = (now: number) => {
      const t = now / 1000;
      wobble.current += (target - wobble.current) * 0.04;
      const d = blobPath(150, 150, 92, reduce ? 0 : t, reduce ? 0 : wobble.current);
      bodyRef.current?.setAttribute("d", d);
      tintRef.current?.setAttribute("d", d);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [on, busy, reduce]);

  const started = useMemo(() => performance.now() / 1000, [state]); // eslint-disable-line react-hooks/exhaustive-deps
  const field = useMemo(() => makeHaloField(state, started), [state, started]);

  return (
    <div className={`orb orb--${state}`} style={{ width: size, height: size }}>
      <motion.div
        className="orb__halo"
        initial={false}
        animate={{ opacity: on ? 1 : busy ? 0.85 : 0.55 }}
        transition={{ duration: 1.2, ease: EASE }}
      >
        <DitherCanvas
          field={field}
          cell={Math.max(3, Math.round(size / 80))}
          colorVar={on || busy ? "--accent-rgb" : "--oat-rgb"}
          alpha={on ? 0.75 : busy ? 0.6 : 0.28}
          fps={on || busy ? 30 : 12}
        />
      </motion.div>

      <svg className="orb__svg" viewBox="0 0 300 300" aria-hidden>
        <defs>
          <radialGradient id="orb-body" cx="45%" cy="38%" r="70%">
            <stop offset="0%" stopColor="var(--char-600)" />
            <stop offset="100%" stopColor="var(--char-850)" />
          </radialGradient>
          <radialGradient id="orb-tint" cx="50%" cy="45%" r="60%">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.26" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="orb-arc" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="1" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
          </linearGradient>
        </defs>

        <circle cx="150" cy="150" r="122" className="orb__track" />

        <AnimatePresence>
          {busy && (
            <motion.circle
              key="spin"
              cx="150"
              cy="150"
              r="122"
              fill="none"
              stroke="url(#orb-arc)"
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray="150 617"
              style={{ originX: "150px", originY: "150px" }}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1, rotate: 360 }}
              exit={{ opacity: 0 }}
              transition={{ rotate: { duration: 1.6, repeat: Infinity, ease: "linear" }, opacity: { duration: 0.3 } }}
            />
          )}
        </AnimatePresence>

        <motion.circle
          cx="150"
          cy="150"
          r="122"
          fill="none"
          stroke={error ? "var(--danger)" : "var(--accent)"}
          strokeWidth="1.6"
          strokeLinecap="round"
          transform="rotate(-90 150 150)"
          initial={false}
          animate={{ pathLength: on || error ? 1 : 0, opacity: on || error ? 0.9 : 0 }}
          transition={{ duration: on ? 1.4 : 0.5, ease: EASE }}
        />

        <path ref={bodyRef} className="orb__body" fill="url(#orb-body)" />
        <motion.path
          ref={tintRef}
          fill="url(#orb-tint)"
          initial={false}
          animate={{ opacity: on ? 1 : busy ? 0.5 : 0 }}
          transition={{ duration: 1.1, ease: EASE }}
        />
      </svg>

      <motion.button
        type="button"
        className="orb__hit"
        onClick={() => {
          haptic("medium");
          onToggle();
        }}
        aria-label={label}
        aria-pressed={on}
        whileHover={{ scale: 1.025 }}
        whileTap={{ scale: 0.95 }}
        animate={error && !reduce ? { x: [0, -8, 7, -4, 2, 0] } : { x: 0 }}
        transition={error ? { duration: 0.5 } : { type: "spring", stiffness: 260, damping: 20 }}
      >
        <AnimatePresence mode="wait" initial={false}>
          <motion.span
            key={on ? "on" : "off"}
            className="orb__icon"
            initial={{ opacity: 0, scale: 0.6, filter: "blur(6px)" }}
            animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
            exit={{ opacity: 0, scale: 0.6, filter: "blur(6px)" }}
            transition={{ duration: 0.45, ease: EASE }}
          >
            {on ? <ShieldCheck size={size * 0.17} strokeWidth={1.5} /> : <Power size={size * 0.16} strokeWidth={1.5} />}
          </motion.span>
        </AnimatePresence>
      </motion.button>
    </div>
  );
}
