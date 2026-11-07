/**
 * Tiny ordered-dithering engine.
 *
 * A "field" function returns an intensity 0..1 for every cell; each cell is
 * lit when its intensity beats the 8×8 Bayer threshold at that position.
 * The result is drawn at low resolution and scaled up with crisp pixels,
 * which gives the soft, printed, halftone look.
 */

const BAYER8_RAW = [
  0, 48, 12, 60, 3, 51, 15, 63, 32, 16, 44, 28, 35, 19, 47, 31, 8, 56, 4, 52, 11, 59, 7, 55, 40, 24, 36, 20, 43, 27, 39,
  23, 2, 50, 14, 62, 1, 49, 13, 61, 34, 18, 46, 30, 33, 17, 45, 29, 10, 58, 6, 54, 9, 57, 5, 53, 42, 26, 38, 22, 41, 25,
  37, 21,
];
export const BAYER8 = Float32Array.from(BAYER8_RAW, (v) => (v + 0.5) / 64);

export type Field = (x: number, y: number, t: number, aspect: number) => number;

export interface DitherTarget {
  canvas: HTMLCanvasElement;
  cell: number;
  field: Field;
  /** "r g b" – read from a CSS custom property each second */
  colorVar: string;
  alpha: number;
  /** Lower = cheaper. 0 = draw once. */
  fps: number;
  last: number;
  color: [number, number, number];
  colorAt: number;
  visible: boolean;
  image?: ImageData;
}

const targets = new Set<DitherTarget>();
let raf = 0;
const reduceMotion = () =>
  typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

function readColor(el: HTMLElement, cssVar: string): [number, number, number] {
  const raw = getComputedStyle(el).getPropertyValue(cssVar).trim();
  const parts = raw.split(/[\s,]+/).map(Number);
  return parts.length >= 3 && parts.every((n) => Number.isFinite(n))
    ? [parts[0]!, parts[1]!, parts[2]!]
    : [236, 231, 220];
}

export function draw(tg: DitherTarget, now: number) {
  const { canvas, cell } = tg;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  const cols = Math.max(1, Math.ceil(w / cell));
  const rows = Math.max(1, Math.ceil(h / cell));
  if (canvas.width !== cols || canvas.height !== rows) {
    canvas.width = cols;
    canvas.height = rows;
    tg.image = undefined;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  if (!tg.image) tg.image = ctx.createImageData(cols, rows);
  if (now - tg.colorAt > 1000) {
    tg.color = readColor(canvas, tg.colorVar);
    tg.colorAt = now;
  }
  const data = tg.image.data;
  const [r, g, b] = tg.color;
  const a = Math.round(255 * tg.alpha);
  const t = now / 1000;
  const aspect = cols / rows;
  let i = 0;
  for (let y = 0; y < rows; y++) {
    const ny = (y + 0.5) / rows;
    const by = (y & 7) << 3;
    for (let x = 0; x < cols; x++) {
      const v = tg.field((x + 0.5) / cols, ny, t, aspect);
      const on = v > BAYER8[by | (x & 7)]!;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = on ? a : 0;
      i += 4;
    }
  }
  ctx.putImageData(tg.image, 0, 0);
}

function loop(now: number) {
  raf = 0;
  const still = reduceMotion();
  for (const tg of targets) {
    if (!tg.visible) continue;
    if (tg.fps === 0 || still) {
      if (tg.last === 0) {
        draw(tg, now);
        tg.last = now;
      }
      continue;
    }
    if (now - tg.last >= 1000 / tg.fps) {
      draw(tg, now);
      tg.last = now;
    }
  }
  if (targets.size && !document.hidden) raf = requestAnimationFrame(loop);
}

function kick() {
  if (!raf && targets.size && !document.hidden) raf = requestAnimationFrame(loop);
}

if (typeof document !== "undefined") document.addEventListener("visibilitychange", kick);

export function register(tg: DitherTarget): () => void {
  targets.add(tg);
  const io = new IntersectionObserver(([e]) => {
    tg.visible = !!e?.isIntersecting;
    if (tg.visible) kick();
  });
  io.observe(tg.canvas);
  kick();
  return () => {
    io.disconnect();
    targets.delete(tg);
  };
}

/* ------------------------------------------------------------------ */
/* field helpers                                                      */
/* ------------------------------------------------------------------ */

export const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Cheap smooth "flow" noise from layered sines – no lookup tables, no allocation */
export function flow(x: number, y: number, t: number) {
  return (
    0.5 +
    0.22 * Math.sin(x * 5.1 + t * 0.6 + Math.sin(y * 2.3 - t * 0.35)) +
    0.18 * Math.sin(y * 4.3 - t * 0.45 + Math.sin(x * 3.7 + t * 0.25)) +
    0.1 * Math.sin((x + y) * 9.0 + t * 0.9)
  );
}
