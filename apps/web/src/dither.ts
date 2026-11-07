/**
 * Ordered dithering, the same 8×8 Bayer look as the Umbra app.
 *
 * A field returns an intensity 0..1 for each cell; the cell lights up when it
 * beats the Bayer threshold. Canvases are drawn at cell resolution and scaled
 * up with crisp pixels, and only animate while they're on screen.
 */

const RAW = [
  0, 48, 12, 60, 3, 51, 15, 63, 32, 16, 44, 28, 35, 19, 47, 31, 8, 56, 4, 52, 11, 59, 7, 55, 40, 24, 36, 20, 43, 27, 39,
  23, 2, 50, 14, 62, 1, 49, 13, 61, 34, 18, 46, 30, 33, 17, 45, 29, 10, 58, 6, 54, 9, 57, 5, 53, 42, 26, 38, 22, 41, 25,
  37, 21,
];
export const BAYER = Float32Array.from(RAW, (v) => (v + 0.5) / 64);

/** x, y in 0..1, t in seconds, aspect = width / height */
export type Field = (x: number, y: number, t: number, aspect: number) => number;

interface Target {
  canvas: HTMLCanvasElement;
  field: Field;
  cell: number;
  rgb: [number, number, number];
  alpha: number;
  fps: number;
  last: number;
  visible: boolean;
  image?: ImageData;
}

const targets = new Set<Target>();
let raf = 0;
export const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

function draw(tg: Target, now: number) {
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
  tg.image ??= ctx.createImageData(cols, rows);
  const d = tg.image.data;
  const [r, g, b] = tg.rgb;
  const a = Math.round(255 * tg.alpha);
  const t = now / 1000;
  const aspect = cols / rows;
  let i = 0;
  for (let y = 0; y < rows; y++) {
    const ny = (y + 0.5) / rows;
    const by = (y & 7) << 3;
    for (let x = 0; x < cols; x++) {
      const on = tg.field((x + 0.5) / cols, ny, t, aspect) > BAYER[by | (x & 7)]!;
      d[i] = r;
      d[i + 1] = g;
      d[i + 2] = b;
      d[i + 3] = on ? a : 0;
      i += 4;
    }
  }
  ctx.putImageData(tg.image, 0, 0);
}

function loop(now: number) {
  raf = 0;
  for (const tg of targets) {
    if (!tg.visible) continue;
    if (reduceMotion || tg.fps === 0) {
      if (!tg.last) {
        draw(tg, now);
        tg.last = now;
      }
    } else if (now - tg.last >= 1000 / tg.fps) {
      draw(tg, now);
      tg.last = now;
    }
  }
  if (targets.size && !document.hidden) raf = requestAnimationFrame(loop);
}

function kick() {
  if (!raf && targets.size && !document.hidden) raf = requestAnimationFrame(loop);
}
document.addEventListener("visibilitychange", kick);

export function dither(
  canvas: HTMLCanvasElement,
  field: Field,
  opts: { cell?: number; rgb?: [number, number, number]; alpha?: number; fps?: number } = {},
) {
  const tg: Target = {
    canvas,
    field,
    cell: opts.cell ?? 4,
    rgb: opts.rgb ?? [222, 138, 106],
    alpha: opts.alpha ?? 1,
    fps: opts.fps ?? 30,
    last: 0,
    visible: true,
  };
  targets.add(tg);
  new IntersectionObserver(([e]) => {
    tg.visible = !!e?.isIntersecting;
    if (tg.visible) {
      tg.last = 0;
      kick();
    }
  }).observe(canvas);
  kick();
  return tg;
}

/* ------------------------------------------------------------------ */

export const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Smooth, cheap "flow" noise from layered sines */
export function flow(x: number, y: number, t: number) {
  return (
    0.5 +
    0.22 * Math.sin(x * 5.1 + t * 0.6 + Math.sin(y * 2.3 - t * 0.35)) +
    0.18 * Math.sin(y * 4.3 - t * 0.45 + Math.sin(x * 3.7 + t * 0.25)) +
    0.1 * Math.sin((x + y) * 9 + t * 0.9)
  );
}

/* ------------------------------------------------------------------ */
/* Dither "develop" reveal (CSS mask stepping through Bayer levels)    */
/* ------------------------------------------------------------------ */

const STEPS = 16;
let tiles: string[] | null = null;

function makeTiles(cell: number) {
  const dpr = Math.max(1, Math.round(devicePixelRatio || 1));
  const px = cell * dpr;
  const c = document.createElement("canvas");
  c.width = c.height = 8 * px;
  const ctx = c.getContext("2d")!;
  const out: string[] = [];
  for (let s = 0; s <= STEPS; s++) {
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = "#000";
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) if (BAYER[(y << 3) | x]! < s / STEPS) ctx.fillRect(x * px, y * px, px, px);
    out.push(`url(${c.toDataURL()})`);
  }
  return out;
}

/** Sets the element's dither mask; p = 0 (hidden) … 1 (fully shown, mask removed). */
export function setDevelop(el: HTMLElement, p: number, cell = 4) {
  tiles ??= makeTiles(cell);
  const s = el.style as CSSStyleDeclaration & { webkitMaskImage: string; webkitMaskSize: string };
  if (p >= 1) {
    s.maskImage = s.webkitMaskImage = "";
    return;
  }
  const img = tiles[Math.max(0, Math.min(STEPS, Math.round(p * STEPS)))]!;
  s.maskImage = s.webkitMaskImage = img;
  s.maskSize = s.webkitMaskSize = `${8 * cell}px ${8 * cell}px`;
}
