import { useEffect, useRef, type CSSProperties } from "react";
import { register, type DitherTarget, type Field } from "../lib/dither";
import "./Dither.css";

interface CanvasProps {
  field: Field;
  cell?: number;
  colorVar?: string;
  alpha?: number;
  fps?: number;
  className?: string;
  style?: CSSProperties;
}

/** A canvas painted by an ordered-dither field. */
export function DitherCanvas({
  field,
  cell = 3,
  colorVar = "--oat-rgb",
  alpha = 1,
  fps = 30,
  className = "",
  style,
}: CanvasProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const target = useRef<DitherTarget | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const tg: DitherTarget = {
      canvas,
      cell,
      field,
      colorVar,
      alpha,
      fps,
      last: 0,
      color: [236, 231, 220],
      colorAt: -1e9,
      visible: true,
    };
    target.current = tg;
    return register(tg);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Live-update without re-registering
  useEffect(() => {
    const tg = target.current;
    if (!tg) return;
    tg.field = field;
    tg.alpha = alpha;
    tg.fps = fps;
    tg.cell = cell;
    if (tg.colorVar !== colorVar) {
      tg.colorVar = colorVar;
      tg.colorAt = -1e9;
    }
    tg.last = 0;
  }, [field, alpha, fps, cell, colorVar]);

  return <canvas ref={ref} className={`dither ${className}`} style={style} aria-hidden />;
}

/* ------------------------------------------------------------------ */

/**
 * Skeleton loader: a soft band of dithered "ink" sweeps across the shape.
 */
const skeletonField: Field = (x, y, t, aspect) => {
  const phase = ((t * 0.55) % 1.7) - 0.35;
  const dx = (x - phase) * Math.min(aspect, 6);
  const band = Math.exp(-(dx * dx) / 0.6);
  return 0.14 + 0.5 * band + 0.06 * Math.sin(y * 6 + x * 3);
};

export function DitherSkeleton({
  width = "100%",
  height = 14,
  radius = 6,
  className = "",
}: {
  width?: number | string;
  height?: number | string;
  radius?: number;
  className?: string;
}) {
  return (
    <span className={`skel ${className}`} style={{ width, height, borderRadius: radius }} role="status" aria-label="Loading">
      <DitherCanvas field={skeletonField} cell={2} alpha={0.32} fps={24} />
    </span>
  );
}
