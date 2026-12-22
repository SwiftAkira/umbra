import { AnimatePresence, motion, useInView } from "motion/react";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { monotonePath, niceCeil } from "../lib/chart";
import { useReducedMotion } from "../lib/media";
import { formatSpeed } from "../lib/format";
import type { SpeedSample } from "../store/connection";
import "./Charts.css";

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.round(e!.contentRect.width)));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** Pads/clips a series to exactly n points so animated paths keep the same shape */
function windowed(values: number[], n: number) {
  const out = values.slice(-n);
  while (out.length < n) out.unshift(0);
  return out;
}

const PATH_TRANSITION = { duration: 0.85, ease: "linear" as const };

/**
 * Halftone fill: a grid of tiny square "ink" dots that thins out towards the
 * bottom of the chart – the printed, dithered look instead of a soft gradient.
 * Use with fill="url(#<id>-dots)" mask="url(#<id>-mask)".
 */
function Halftone({
  id,
  color,
  width,
  height,
  strength,
  dot = 1.5,
}: {
  id: string;
  color: string;
  width: number;
  height: number;
  strength: number;
  dot?: number;
}) {
  return (
    <>
      <pattern id={`${id}-dots`} width="3" height="3" patternUnits="userSpaceOnUse">
        <rect width={dot} height={dot} fill={color} />
      </pattern>
      <linearGradient id={`${id}-fade`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#fff" stopOpacity={strength} />
        <stop offset="60%" stopColor="#fff" stopOpacity={strength * 0.35} />
        <stop offset="100%" stopColor="#fff" stopOpacity="0" />
      </linearGradient>
      <mask id={`${id}-mask`} maskUnits="userSpaceOnUse" x="0" y="0" width={width} height={height}>
        <rect x="0" y="0" width={width} height={height} fill={`url(#${id}-fade)`} />
      </mask>
    </>
  );
}

/* ------------------------------------------------------------------ */

interface SparkProps {
  values: number[];
  points?: number;
  color: string;
  height?: number;
  active?: boolean;
}

export function Sparkline({ values, points = 30, color, height = 44, active = true }: SparkProps) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const visible = useInView(ref);
  const pathTransition = useReducedMotion() || !visible ? { duration: 0 } : PATH_TRANSITION;
  const gid = useId().replace(/[^a-zA-Z0-9-]/g, "");
  const { line, area } = useMemo(() => {
    if (!w) return { line: "", area: "" };
    const v = windowed(values, points);
    const max = Math.max(...v, 1) * 1.2;
    const step = w / (points - 1);
    const pts = v.map((y, i) => ({ x: i * step, y: height - 2 - (y / max) * (height - 6) }));
    const l = monotonePath(pts);
    return { line: l, area: `${l}L${w},${height}L0,${height}Z` };
  }, [values, points, w, height]);

  return (
    <div ref={ref} className="spark" style={{ height, opacity: active ? 1 : 0.35 }}>
      {w > 0 && (
        <svg width={w} height={height} viewBox={`0 0 ${w} ${height}`} aria-hidden>
          <defs>
            <Halftone id={gid} color={color} width={w} height={height} strength={0.75} />
          </defs>
          <motion.path
            initial={false}
            animate={{ d: area }}
            transition={pathTransition}
            fill={`url(#${gid}-dots)`}
            mask={`url(#${gid}-mask)`}
          />
          <motion.path
            initial={false}
            animate={{ d: line }}
            transition={pathTransition}
            fill="none"
            stroke={color}
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
        </svg>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */

interface ThroughputProps {
  samples: SpeedSample[];
  seconds: number;
  height?: number;
  live: boolean;
}

const PAD = { top: 12, right: 8, bottom: 22, left: 8 };

export function ThroughputChart({ samples, seconds, height = 200, live }: ThroughputProps) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const visible = useInView(ref);
  const pathTransition = useReducedMotion() || !visible ? { duration: 0 } : PATH_TRANSITION;
  const [hover, setHover] = useState<number | null>(null);
  const gDown = useId().replace(/[^a-zA-Z0-9-]/g, "");
  const gUp = useId().replace(/[^a-zA-Z0-9-]/g, "");

  const model = useMemo(() => {
    if (!w) return null;
    const down = windowed(
      samples.map((s) => s.down),
      seconds,
    );
    const up = windowed(
      samples.map((s) => s.up),
      seconds,
    );
    const max = niceCeil(Math.max(...down, ...up, 64 * 1024) * 1.1);
    const iw = w - PAD.left - PAD.right;
    const ih = height - PAD.top - PAD.bottom;
    const step = iw / (seconds - 1);
    const toPts = (v: number[]) => v.map((y, i) => ({ x: PAD.left + i * step, y: PAD.top + ih - (y / max) * ih }));
    const downLine = monotonePath(toPts(down));
    const upLine = monotonePath(toPts(up));
    const base = PAD.top + ih;
    return {
      down,
      up,
      max,
      step,
      ih,
      downLine,
      upLine,
      downArea: `${downLine}L${PAD.left + iw},${base}L${PAD.left},${base}Z`,
      upArea: `${upLine}L${PAD.left + iw},${base}L${PAD.left},${base}Z`,
    };
  }, [samples, seconds, w, height]);

  const onMove = (e: React.PointerEvent) => {
    if (!model) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const i = Math.round((e.clientX - rect.left - PAD.left) / model.step);
    setHover(Math.max(0, Math.min(seconds - 1, i)));
  };

  const hx = model && hover != null ? PAD.left + hover * model.step : 0;
  const filled = Math.min(samples.length, seconds);
  const hoverValid = hover != null && hover >= seconds - filled;

  return (
    <div
      ref={ref}
      className="tchart"
      style={{ height }}
      onPointerMove={onMove}
      onPointerLeave={() => setHover(null)}
      onPointerDown={onMove}
    >
      {model && (
        <svg width={w} height={height} viewBox={`0 0 ${w} ${height}`} role="img" aria-label="Live traffic graph">
          <defs>
            <Halftone id={gDown} color="var(--series-down)" width={w} height={height} strength={0.9} />
            <Halftone id={gUp} color="var(--series-up)" width={w} height={height} strength={0.45} dot={1} />
          </defs>

          {[0, 0.5, 1].map((f) => {
            const y = PAD.top + model.ih * (1 - f);
            return (
              <g key={f}>
                <line x1={PAD.left} x2={w - PAD.right} y1={y} y2={y} className="tchart__grid" />
                {f > 0 && (
                  <text x={w - PAD.right} y={y - 5} textAnchor="end" className="tchart__label">
                    {formatSpeed(model.max * f)}
                  </text>
                )}
              </g>
            );
          })}
          <text x={PAD.left} y={height - 6} className="tchart__label">
            {seconds}s ago
          </text>
          <text x={w - PAD.right} y={height - 6} textAnchor="end" className="tchart__label">
            now
          </text>

          <motion.path
            initial={false}
            animate={{ d: model.upArea }}
            transition={pathTransition}
            fill={`url(#${gUp}-dots)`}
            mask={`url(#${gUp}-mask)`}
          />
          <motion.path
            initial={false}
            animate={{ d: model.upLine }}
            transition={pathTransition}
            fill="none"
            stroke="var(--series-up)"
            strokeWidth="1.5"
            strokeOpacity="0.85"
          />
          <motion.path
            initial={false}
            animate={{ d: model.downArea }}
            transition={pathTransition}
            fill={`url(#${gDown}-dots)`}
            mask={`url(#${gDown}-mask)`}
          />
          <motion.path
            initial={false}
            animate={{ d: model.downLine }}
            transition={pathTransition}
            fill="none"
            stroke="var(--series-down)"
            strokeWidth="2"
            className={live ? "tchart__live" : undefined}
          />

          {live && (
            <motion.circle
              r="4"
              cx={w - PAD.right}
              initial={false}
              animate={{ cy: PAD.top + model.ih - ((model.down.at(-1) ?? 0) / model.max) * model.ih }}
              transition={pathTransition}
              className="tchart__dot"
            />
          )}

          <AnimatePresence>
            {hoverValid && (
              <motion.g key="hover" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                <line x1={hx} x2={hx} y1={PAD.top} y2={PAD.top + model.ih} className="tchart__cursor" />
              </motion.g>
            )}
          </AnimatePresence>
        </svg>
      )}

      <AnimatePresence>
        {model && hoverValid && hover != null && (
          <motion.div
            className="tchart__tip glass"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0, x: Math.min(Math.max(hx - 70, 0), w - 150) }}
            exit={{ opacity: 0 }}
            transition={{ type: "spring", stiffness: 500, damping: 40 }}
          >
            <div className="tchart__tiprow">
              <span className="dot dot--down" /> {formatSpeed(model.down[hover] ?? 0)}
            </div>
            <div className="tchart__tiprow">
              <span className="dot dot--up" /> {formatSpeed(model.up[hover] ?? 0)}
            </div>
            <div className="faint" style={{ fontSize: 11 }}>
              {seconds - 1 - hover === 0 ? "now" : `${seconds - 1 - hover}s ago`}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
