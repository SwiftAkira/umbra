export interface Pt {
  x: number;
  y: number;
}

/**
 * Monotone cubic interpolation (Fritsch–Carlson) as an SVG path.
 * Smooth like a spline, but never overshoots – so a speed graph never dips below zero.
 */
export function monotonePath(points: Pt[]): string {
  const n = points.length;
  if (n === 0) return "";
  const p0 = points[0]!;
  if (n === 1) return `M${p0.x},${p0.y}`;
  if (n === 2) return `M${p0.x},${p0.y}L${points[1]!.x},${points[1]!.y}`;

  const dx: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    dx[i] = b.x - a.x;
    slope[i] = dx[i] === 0 ? 0 : (b.y - a.y) / dx[i]!;
  }
  const m: number[] = new Array(n).fill(0);
  m[0] = slope[0]!;
  m[n - 1] = slope[n - 2]!;
  for (let i = 1; i < n - 1; i++) {
    const s0 = slope[i - 1]!;
    const s1 = slope[i]!;
    if (s0 * s1 <= 0) {
      m[i] = 0;
    } else {
      const w1 = 2 * dx[i]! + dx[i - 1]!;
      const w2 = dx[i]! + 2 * dx[i - 1]!;
      m[i] = (w1 + w2) / (w1 / s0 + w2 / s1);
    }
  }

  let d = `M${p0.x.toFixed(2)},${p0.y.toFixed(2)}`;
  for (let i = 0; i < n - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const h = dx[i]! / 3;
    const c1x = a.x + h;
    const c1y = a.y + m[i]! * h;
    const c2x = b.x - h;
    const c2y = b.y - m[i + 1]! * h;
    d += `C${c1x.toFixed(2)},${c1y.toFixed(2)},${c2x.toFixed(2)},${c2y.toFixed(2)},${b.x.toFixed(2)},${b.y.toFixed(2)}`;
  }
  return d;
}

/** Rounds a max value up to a "nice" axis ceiling (1, 2, 5 × 10^n bytes/s) */
export function niceCeil(v: number): number {
  if (v <= 0) return 1024 * 64;
  const exp = Math.floor(Math.log10(v));
  const base = 10 ** exp;
  const f = v / base;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
  return nice * base;
}
