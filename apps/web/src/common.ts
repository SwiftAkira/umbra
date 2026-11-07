/**
 * What every page shares: GSAP setup, smooth scrolling, rising headings and
 * the footer's dithered mark.
 */
import "@fontsource-variable/bricolage-grotesque/standard.css";
import "@fontsource-variable/jetbrains-mono";
import "./base.css";

import { gsap } from "gsap";
import { CustomEase } from "gsap/CustomEase";
import { DrawSVGPlugin } from "gsap/DrawSVGPlugin";
import { ScrambleTextPlugin } from "gsap/ScrambleTextPlugin";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { SplitText } from "gsap/SplitText";
import Lenis from "lenis";
import { dither, flow, reduceMotion } from "./dither";

gsap.registerPlugin(ScrollTrigger, SplitText, ScrambleTextPlugin, DrawSVGPlugin, CustomEase);
CustomEase.create("umbra", "0.16, 1, 0.3, 1");
gsap.defaults({ ease: "umbra", duration: 1 });

export { gsap, ScrollTrigger, SplitText };

export const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector<T>(sel)!;
export const $$ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => [
  ...root.querySelectorAll<T>(sel),
];
export const CLAY: [number, number, number] = [222, 138, 106];

/* ------------------------------------------------------------------ */
/* Smooth scrolling, and in-page links that use it                      */
/* ------------------------------------------------------------------ */

export const lenis = reduceMotion ? null : new Lenis({ lerp: 0.09 });
if (lenis) {
  lenis.on("scroll", ScrollTrigger.update);
  gsap.ticker.add((t) => lenis.raf(t * 1000));
  gsap.ticker.lagSmoothing(0);
}

// Where an element sits in the page, ignoring transforms (a section that is
// still sliding in would otherwise be measured mid-animation)
const pageTop = (el: HTMLElement) => {
  let y = 0;
  for (let n: HTMLElement | null = el; n; n = n.offsetParent as HTMLElement | null) y += n.offsetTop;
  return y;
};

/** Scrolls to an element (or the top), leaving room for the floating nav */
export function scrollToEl(el: HTMLElement | 0, offset = 0) {
  const top = el === 0 ? 0 : Math.max(0, pageTop(el) + offset);
  if (lenis) lenis.scrollTo(top, { duration: 1.4 });
  else window.scrollTo({ top, behavior: "smooth" });
}

document.addEventListener("click", (e) => {
  const a = (e.target as Element).closest<HTMLAnchorElement>('a[href^="#"]');
  if (!a) return;
  const id = a.getAttribute("href")!;
  const el = id === "#top" ? 0 : document.querySelector<HTMLElement>(id);
  if (el === null) return;
  e.preventDefault();
  scrollToEl(el, Number(a.dataset.offset ?? 0));
});

/* ------------------------------------------------------------------ */
/* Section headings rise word by word                                   */
/* ------------------------------------------------------------------ */

export function revealHeadings() {
  $$(".reveal").forEach((h) => {
    const s = new SplitText(h, { type: "words", wordsClass: "word", mask: "words" });
    if (reduceMotion) return;
    gsap.from(s.words, { yPercent: 110, duration: 1, stagger: 0.05, scrollTrigger: { trigger: h, start: "top 85%", once: true } });
  });
  if (!reduceMotion) {
    $$(".eyebrow").forEach((e) =>
      gsap.from(e, { opacity: 0, y: 10, duration: 0.8, scrollTrigger: { trigger: e, start: "top 90%", once: true } }),
    );
  }
}

/* ------------------------------------------------------------------ */
/* Copy buttons                                                         */
/* ------------------------------------------------------------------ */

export async function copyText(text: string, button: HTMLElement, label = "Copy") {
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Copied";
    button.classList.add("is-copied");
  } catch {
    button.textContent = "Select it";
  }
  setTimeout(() => {
    button.textContent = label;
    button.classList.remove("is-copied");
  }, 1800);
}

/* ------------------------------------------------------------------ */
/* The footer mark: a quiet eclipse halo behind the wordmark            */
/* ------------------------------------------------------------------ */

export function footerField() {
  const c = document.querySelector<HTMLCanvasElement>(".foot__field");
  if (!c) return;
  dither(
    c,
    (x, y, t, aspect) => {
      const r = Math.hypot((x - 0.5) * aspect * 0.5, y - 0.55) * 2.2;
      if (r > 1) return 0;
      return (1 - r) ** 2 * (0.3 + 0.6 * (0.5 + 0.5 * Math.sin(r * 20 - t * 1.2))) * flow(x, y, t * 0.5);
    },
    { cell: 5, rgb: CLAY, alpha: 0.55, fps: 20 },
  );
}
