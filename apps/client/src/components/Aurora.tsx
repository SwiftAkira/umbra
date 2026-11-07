import { motion, useReducedMotion } from "motion/react";
import type { EngineState } from "../lib/engine";
import "./Aurora.css";

/**
 * The warm "paper" behind everything: soft pools of light that drift very
 * slowly, a faint accent bloom once the tunnel is up, and a fine grain.
 */
export function Aurora({ state }: { state: EngineState }) {
  const reduce = useReducedMotion();
  const on = state === "connected";
  const busy = state === "connecting" || state === "disconnecting";
  const drift = (x: number[], y: number[], duration: number) =>
    reduce
      ? {}
      : { animate: { x, y }, transition: { duration, repeat: Infinity, repeatType: "mirror" as const, ease: "easeInOut" as const } };

  return (
    <div className="aurora" aria-hidden>
      <motion.div className="aurora__blob aurora__blob--a" {...drift([0, 50, -30], [0, 30, -20], 30)} />
      <motion.div className="aurora__blob aurora__blob--b" {...drift([0, -40, 20], [0, -20, 40], 36)} />
      <motion.div
        className="aurora__blob aurora__blob--accent"
        initial={false}
        animate={{ opacity: on ? 0.28 : busy ? 0.12 : 0, scale: on ? 1 : 0.75 }}
        transition={{ duration: 2.2, ease: [0.16, 1, 0.3, 1] }}
      />
      <div className="aurora__grain" />
    </div>
  );
}
