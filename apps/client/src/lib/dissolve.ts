import { useLayoutEffect, type RefObject } from "react";
import { BAYER8 } from "./dither";

/**
 * Ordered-dither "develop" effect: an element appears through an 8×8 Bayer
 * pattern that fills in cell by cell, like a print coming out of the tray.
 *
 * It works as a CSS mask, so whatever is behind the element (the aurora,
 * cards, charts) shows through untouched. The 17 mask tiles are tiny PNGs
 * generated once at device resolution, so the pixels stay crisp.
 */

const STEPS = 16;
const CELL = 3; // CSS px per dither cell
let tiles: string[] | null = null;

function makeTiles(): string[] {
  const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
  const px = CELL * dpr;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 8 * px;
  const ctx = canvas.getContext("2d");
  if (!ctx) return [];
  const out: string[] = [];
  for (let s = 0; s <= STEPS; s++) {
    const level = s / STEPS;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#000";
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        if (BAYER8[(y << 3) | x]! < level) ctx.fillRect(x * px, y * px, px, px);
      }
    }
    out.push(`url(${canvas.toDataURL()})`);
  }
  return out;
}

function setMask(el: HTMLElement, image: string | null) {
  const s = el.style as CSSStyleDeclaration & { webkitMaskImage: string; webkitMaskSize: string };
  if (image === null) {
    s.maskImage = s.webkitMaskImage = "";
    s.maskSize = s.webkitMaskSize = "";
    return;
  }
  const size = `${8 * CELL}px ${8 * CELL}px`;
  s.maskImage = s.webkitMaskImage = image;
  s.maskSize = s.webkitMaskSize = size;
}

const reduceMotion = () =>
  typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Dither-dissolves the element in when it mounts. */
export function useDitherReveal(ref: RefObject<HTMLElement | null>, duration = 320) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || reduceMotion()) return;
    tiles ??= makeTiles();
    const steps = tiles;
    if (steps.length !== STEPS + 1) return;

    setMask(el, steps[0]!); // hidden before the first paint
    const start = performance.now();
    let raf = 0;
    let shown = -1;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - (1 - p) * (1 - p); // ease-out: fills in quickly, settles gently
      const step = Math.min(STEPS, Math.round(eased * STEPS));
      if (step !== shown) {
        shown = step;
        setMask(el, step >= STEPS ? null : steps[step]!);
      }
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      setMask(el, null);
    };
  }, [ref, duration]);
}
