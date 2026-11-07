import "@fontsource-variable/bricolage-grotesque/standard.css";
import "@fontsource-variable/jetbrains-mono";
import "./styles.css";

import { gsap } from "gsap";
import { CustomEase } from "gsap/CustomEase";
import { DrawSVGPlugin } from "gsap/DrawSVGPlugin";
import { ScrambleTextPlugin } from "gsap/ScrambleTextPlugin";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { SplitText } from "gsap/SplitText";
import Lenis from "lenis";
import { clamp01, dither, flow, reduceMotion, setDevelop, type Field } from "./dither";

gsap.registerPlugin(ScrollTrigger, SplitText, ScrambleTextPlugin, DrawSVGPlugin, CustomEase);
CustomEase.create("umbra", "0.16, 1, 0.3, 1");
gsap.defaults({ ease: "umbra", duration: 1 });

const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector<T>(sel)!;
const $$ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => [...root.querySelectorAll<T>(sel)];
const CLAY: [number, number, number] = [222, 138, 106];
const now = () => performance.now() / 1000;

/* ------------------------------------------------------------------ */
/* Smooth scrolling                                                    */
/* ------------------------------------------------------------------ */

const lenis = reduceMotion ? null : new Lenis({ lerp: 0.09 });
if (lenis) {
  lenis.on("scroll", ScrollTrigger.update);
  gsap.ticker.add((t) => lenis.raf(t * 1000));
  gsap.ticker.lagSmoothing(0);
}

document.addEventListener("click", (e) => {
  const a = (e.target as Element).closest<HTMLAnchorElement>('a[href^="#"]');
  if (!a) return;
  const id = a.getAttribute("href")!;
  const el = id === "#top" ? 0 : document.querySelector<HTMLElement>(id);
  if (el === null) return;
  e.preventDefault();
  if (lenis) lenis.scrollTo(el, { duration: 1.4 });
  else if (el === 0) window.scrollTo({ top: 0, behavior: "smooth" });
  else el.scrollIntoView({ behavior: "smooth" });
});

/* ------------------------------------------------------------------ */
/* Point the main button at the right download                          */
/* ------------------------------------------------------------------ */

type Os = "mac" | "win" | "android" | "linux" | "ios";
function detectOs(): Os {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return "android";
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "ios";
  if (/Mac/.test(ua)) return "mac";
  if (/Win/.test(ua)) return "win";
  if (/Linux|X11|CrOS/.test(ua)) return "linux";
  return "mac";
}
const os = detectOs();
const OS_NAME: Record<Os, string> = { mac: "macOS", win: "Windows", android: "Android", linux: "Linux", ios: "iPhone" };
const yours = document.querySelector<HTMLAnchorElement>(`.dl__card[data-os="${os}"]`);
yours?.classList.add("is-yours");
const cta = $<HTMLAnchorElement>("#cta-download");
$(".btn__label", cta).textContent = os === "ios" ? "Get it for iPhone" : `Download for ${OS_NAME[os]}`;
if (yours && os !== "ios") cta.href = yours.href;

/* ------------------------------------------------------------------ */
/* Hero demo: the app's home screen, live and clickable                  */
/* ------------------------------------------------------------------ */

type DemoState = "off" | "connecting" | "on";
const demo = { state: "off" as DemoState, onAt: 0, since: 0, touched: false };
const demoEl = $(".demo");

// The halo around the button: the same field the app uses
const haloField: Field = (x, y, t) => {
  const dx = x - 0.5;
  const dy = y - 0.5;
  const r = Math.sqrt(dx * dx + dy * dy) * 2;
  const fall = clamp01(1 - r);
  const f2 = fall * fall;
  const n = flow(x * 1.6, y * 1.6, t);
  if (r < 0.5) return 0; // keep the button itself clear
  if (demo.state === "on") {
    const intro = clamp01((t - demo.onAt) / 1.6);
    const rings = 0.5 + 0.5 * Math.sin(r * 22 - t * 2.1);
    return f2 * (0.2 + 0.7 * rings * intro) * (0.7 + 0.5 * n) * 1.5;
  }
  if (demo.state === "connecting") {
    const pulse = 0.5 + 0.5 * Math.sin(t * 5);
    const sweep = 0.5 + 0.5 * Math.sin(Math.atan2(dy, dx) * 2 - t * 3.2);
    return f2 * (0.25 + 0.3 * pulse + 0.3 * sweep) * (0.6 + 0.6 * n) * 1.4;
  }
  return f2 * 0.6 * n;
};
dither($<HTMLCanvasElement>(".orb__halo"), haloField, { cell: 4, rgb: CLAY, alpha: 0.95, fps: 30 });

// A faint field behind the whole hero that wakes up when you connect
const heroField: Field = (x, y, t, aspect) => {
  const cx = innerWidth >= 900 ? 0.72 : 0.5;
  const cy = innerWidth >= 900 ? 0.46 : 0.62;
  const r = Math.hypot((x - cx) * aspect, y - cy) / 0.9;
  if (r > 1) return 0;
  const fall = (1 - r) ** 2;
  const lit = demo.state === "on" ? 0.55 + 0.35 * clamp01((t - demo.onAt) / 2) : 0.4;
  const clear = innerWidth >= 900 ? clamp01((x - 0.4) / 0.2) : clamp01((y - 0.42) / 0.12); // keep the copy readable
  return fall * lit * clear * (0.25 + 0.5 * (0.5 + 0.5 * Math.sin(r * 18 - t * 0.8))) * flow(x * 1.2, y * 1.2, t * 0.4);
};
dither($<HTMLCanvasElement>(".hero__field"), heroField, { cell: 5, rgb: CLAY, alpha: 0.42, fps: 24 });

const title = $(".demo__title");
const sub = $(".demo__sub");
const stateText = $(".demo__state-text");
const orbBtn = $<HTMLButtonElement>(".orb__btn");
const latNum = $(".demo__lat-num");
const city = $(".demo__city");
const placeFlag = $(".demo__place .flag");
const speed = { down: 0, up: 0 };
const downEl = $(".stat__down");
const upEl = $(".stat__up");
const fmt = (v: number) => (v >= 10 ? v.toFixed(0) : v.toFixed(1));
const renderSpeed = () => {
  downEl.textContent = fmt(speed.down);
  upEl.textContent = fmt(speed.up);
};
let statsTimer = 0;
let clockTimer = 0;

function setState(s: DemoState) {
  demo.state = s;
  demoEl.dataset.state = s;
  orbBtn.setAttribute("aria-pressed", String(s === "on"));
  orbBtn.setAttribute("aria-label", s === "on" ? "Disconnect" : "Connect");
  const copy: Record<DemoState, [string, string, string]> = {
    off: ["Not connected", "Tap to connect", "Not protected"],
    connecting: ["Connecting…", "Securing your connection", "Connecting…"],
    on: ["Protected", "00:00", "Protected"],
  };
  const [t, sb, st] = copy[s];
  gsap.fromTo(title, { y: 8, opacity: 0 }, { y: 0, opacity: 1, duration: 0.5, onStart: () => void (title.textContent = t) });
  sub.textContent = sb;
  stateText.textContent = st;
}

function tickStats() {
  const burst = Math.random() < 0.2;
  gsap.to(speed, {
    down: burst ? 12 + Math.random() * 10 : 2 + Math.random() * 5.5,
    up: 0.9 + Math.random() * 1.1,
    duration: 0.9,
    ease: "power2.out",
    onUpdate: renderSpeed,
  });
  latNum.textContent = String(78 + Math.round(Math.random() * 18));
}

function connect() {
  if (demo.state !== "off") return;
  setState("connecting");
  gsap.delayedCall(reduceMotion ? 0 : 1.5, () => {
    if (demo.state !== "connecting") return;
    demo.onAt = now();
    demo.since = Date.now();
    setState("on");
    tickStats();
    statsTimer = window.setInterval(tickStats, 1200);
    clockTimer = window.setInterval(() => {
      const s = Math.floor((Date.now() - demo.since) / 1000);
      sub.textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
    }, 1000);
    gsap.to(city, { duration: 0.8, scrambleText: { text: "Amsterdam, Netherlands", chars: "lowerCase", speed: 0.5 } });
    placeFlag.className = "flag flag--nl";
  });
}

function disconnect() {
  setState("off");
  clearInterval(statsTimer);
  clearInterval(clockTimer);
  gsap.to(speed, { down: 0, up: 0, duration: 0.6, onUpdate: renderSpeed });
  latNum.textContent = "–";
  gsap.to(city, { duration: 0.6, scrambleText: { text: "Shanghai, China", chars: "lowerCase", speed: 0.5 } });
  placeFlag.className = "flag flag--cn";
}

orbBtn.addEventListener("click", () => {
  demo.touched = true;
  gsap.to(".demo__hint", { opacity: 0, duration: 0.3 });
  if (demo.state === "off") connect();
  else disconnect();
});

// The button breathes while it waits
if (!reduceMotion) gsap.to(orbBtn, { scale: 1.035, duration: 2.2, ease: "sine.inOut", yoyo: true, repeat: -1 });

/* ------------------------------------------------------------------ */
/* Intro: an eclipse forms, then the page develops in                   */
/* ------------------------------------------------------------------ */

const heroWords = new SplitText(".hero__title", { type: "words", wordsClass: "word", mask: "words" });

function heroIn() {
  return gsap
    .timeline()
    .from(heroWords.words, { yPercent: 110, duration: 1.1, stagger: 0.045 }, 0)
    .from(".chip", { y: 14, opacity: 0, duration: 0.8 }, 0.1)
    .from(".hero__copy .lead", { y: 16, opacity: 0, duration: 0.9 }, 0.35)
    .from(".hero__cta > *", { y: 16, opacity: 0, duration: 0.9, stagger: 0.08 }, 0.45)
    .from(".hero__platforms", { opacity: 0, duration: 0.9 }, 0.6)
    .from(".demo__card", { y: 40, opacity: 0, scale: 0.97, duration: 1.3 }, 0.15)
    .from(".promises li", { y: 18, opacity: 0, duration: 0.9, stagger: 0.07 }, 0.6)
    .from(".nav__bar", { y: -20, opacity: 0, duration: 1 }, 0.2)
    .add(() => {
      // Show it working once, unless the visitor got there first
      gsap.delayedCall(1.2, () => !demo.touched && connect());
    }, 0.9);
}

function intro() {
  const el = $(".intro");
  if (reduceMotion) {
    el.remove();
    return;
  }
  lenis?.stop();
  const develop = { p: 1 };
  gsap
    .timeline({
      onComplete() {
        el.remove();
        lenis?.start();
      },
    })
    .from(".intro__eclipse", { scale: 0.7, opacity: 0, duration: 0.7 })
    .fromTo(".intro__moon", { attr: { cx: 205, cy: -5 } }, { attr: { cx: 131, cy: 69 }, duration: 0.9 }, 0.05)
    .to(develop, { p: 0, duration: 0.45, ease: "power1.in", onUpdate: () => setDevelop(el, develop.p, 6) }, 0.85)
    .add(heroIn(), 0.9);
}

/* ------------------------------------------------------------------ */
/* Section headings rise word by word                                   */
/* ------------------------------------------------------------------ */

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

/* ------------------------------------------------------------------ */
/* How it gets through (pinned)                                         */
/* ------------------------------------------------------------------ */

const gfwField: Field = (x, y, t) => {
  const band = clamp01(1 - Math.abs(x - 0.5) * 2.1);
  const bricks = 0.5 + 0.5 * Math.sin(y * 64 + Math.floor(x * 6) * 1.7);
  const scanY = ((t * 0.32) % 1.3) - 0.15;
  const scan = Math.exp(-((y - scanY) ** 2) / 0.0035);
  return band * (0.2 + 0.32 * bricks) * (0.7 + 0.45 * flow(x * 4, y * 3, t)) + scan * band * 0.9;
};
dither($<HTMLCanvasElement>(".gfw canvas"), gfwField, { cell: 3, rgb: CLAY, alpha: 0.95, fps: 24 });

{
  const stage = $(".journey__stage");
  const nodes = $$(".node", stage);
  const icons = nodes.map((n) => $(".node__icon, .gfw", n));
  const svg = $<SVGSVGElement>(".journey__line", stage);
  const glow = $<SVGPathElement>(".journey__glow", svg);
  const paths = $$<SVGPathElement>("path", svg);
  const packet = $(".packet", stage);
  const tag = $(".packet__tag", packet);
  const verdict = $(".gfw__verdict");
  const steps = $$(".step");

  const centre = (i: number) => {
    const sr = stage.getBoundingClientRect();
    const r = icons[i]!.getBoundingClientRect();
    return { x: r.left + r.width / 2 - sr.left, y: r.top + r.height / 2 - sr.top };
  };
  const layout = () => {
    const { width, height } = stage.getBoundingClientRect();
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    const d = icons.map((_, i) => centre(i)).map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
    paths.forEach((p) => p.setAttribute("d", d));
  };
  layout();
  ScrollTrigger.addEventListener("refreshInit", layout);
  const at = (i: number) => ({ x: () => centre(i).x, y: () => centre(i).y });

  let step = -1;
  const showStep = (i: number) => {
    if (i === step) return;
    step = i;
    steps.forEach((s, j) => gsap.to(s, { opacity: i === j ? 1 : 0, y: i === j ? 0 : i > j ? -12 : 12, duration: 0.45, overwrite: true }));
  };
  const sync = (t: number) => {
    showStep(t < 1.05 ? 0 : t < 2.45 ? 1 : 2);
    [0, 1.1, 2.4, 3.7].forEach((when, i) => nodes[i]!.classList.toggle("is-lit", t >= when));
  };

  if (reduceMotion) {
    gsap.set(glow, { drawSVG: "100%" });
    gsap.set(packet, { opacity: 0 });
    gsap.set(steps, { opacity: 1, position: "static" });
    nodes.forEach((n) => n.classList.add("is-lit"));
    verdict.textContent = "Looks like normal browsing";
  } else {
    const tl = gsap.timeline({
      defaults: { ease: "none" },
      scrollTrigger: { trigger: ".journey", start: "top top", end: "+=2600", pin: ".journey__pin", scrub: 0.7, invalidateOnRefresh: true },
    });
    tl.set(packet, { ...at(0), opacity: 1 })
      .set(glow, { drawSVG: "0%" })
      .to(glow, { drawSVG: "34%", duration: 1 }, 0.1)
      .to(packet, { ...at(1), duration: 1 }, 0.1)
      .to(tag, { duration: 0.3, scrambleText: { text: "disguised", chars: "lowerCase" } }, 0.3)
      .to(".gfw__scan", { opacity: 1, duration: 0.2 }, 0.9)
      .to(verdict, { duration: 0.5, scrambleText: { text: "Looks like normal browsing", chars: "lowerCase", speed: 0.4 } }, 1.0)
      .to(glow, { drawSVG: "67%", duration: 1 }, 1.45)
      .to(packet, { ...at(2), duration: 1 }, 1.45)
      .to(tag, { duration: 0.3, scrambleText: { text: "unwrapped", chars: "lowerCase" } }, 2.4)
      .to(glow, { drawSVG: "100%", duration: 1 }, 2.75)
      .to(packet, { ...at(3), duration: 1 }, 2.75)
      .to(tag, { duration: 0.3, scrambleText: { text: "instagram.com ✓", chars: "lowerCase" } }, 3.5)
      .to({}, { duration: 0.7 });
    tl.eventCallback("onUpdate", () => sync(tl.time()));
    sync(0);
  }
}

/* ------------------------------------------------------------------ */
/* Failover: one way in gets blocked, Automatic switches                */
/* ------------------------------------------------------------------ */

{
  const rows = Object.fromEntries($$(".srow").map((r) => [r.dataset.row!, r])) as Record<string, HTMLElement>;
  const turboLat = $(".srow__lat span", rows.turbo!);
  const toast = $(".failover .toast");
  rows.turbo!.classList.add("is-use");

  // Classes follow the timeline's position, so it reads right in both directions
  const sync = (t: number) => {
    rows.turbo!.classList.toggle("is-blocked", t >= 0.5);
    rows.turbo!.classList.toggle("is-use", t < 0.85);
    rows.stealth!.classList.toggle("is-use", t >= 0.85);
  };
  const build = (tl: gsap.core.Timeline) => {
    tl.to(turboLat, { duration: 0.35, scrambleText: { text: "blocked", chars: "lowerCase" } }, 0.5)
      .fromTo(toast, { y: 24, opacity: 0 }, { y: 0, opacity: 1, duration: 0.4 }, 0.95)
      .to({}, { duration: 0.6 });
    tl.eventCallback("onUpdate", () => sync(tl.time()));
    sync(0);
    return tl;
  };

  const mm = gsap.matchMedia();
  mm.add({ wide: "(min-width: 900px)", motion: "(prefers-reduced-motion: no-preference)" }, (ctx) => {
    const { wide, motion } = ctx.conditions as { wide: boolean; motion: boolean };
    if (!motion) {
      sync(2);
      gsap.set(toast, { opacity: 1 });
      turboLat.textContent = "blocked";
      return;
    }
    build(
      gsap.timeline(
        wide
          ? { defaults: { ease: "none" }, scrollTrigger: { trigger: ".failover", start: "top top", end: "+=1400", pin: ".failover__pin", scrub: 0.6 } }
          : { scrollTrigger: { trigger: ".servers", start: "top 70%", toggleActions: "play none none reverse" } },
      ),
    );
  });

  if (!reduceMotion) {
    gsap.from(".servers", { y: 50, opacity: 0, duration: 1.1, scrollTrigger: { trigger: ".failover", start: "top 75%", once: true } });
    gsap.from(".methods > div", { y: 16, opacity: 0, duration: 0.8, stagger: 0.08, scrollTrigger: { trigger: ".methods", start: "top 90%", once: true } });
  }
}

/* ------------------------------------------------------------------ */
/* The app: the phone's screen develops into the next one               */
/* ------------------------------------------------------------------ */

{
  const screens = $$<HTMLImageElement>(".phone__screen img");
  const features = $$(".feature");
  let shown = 0;
  let developing: gsap.core.Tween | null = null;
  const show = (i: number) => {
    if (i === shown) return;
    if (developing) {
      developing.progress(1);
      developing = null;
    }
    const prev = screens[shown]!;
    const next = screens[i]!;
    shown = i;
    screens.forEach((s) => (s.style.zIndex = s === next ? "2" : s === prev ? "1" : "0"));
    next.classList.add("is-on");
    setDevelop(next, 0, 3);
    const d = { p: 0 };
    developing = gsap.to(d, {
      p: 1,
      duration: reduceMotion ? 0 : 0.6,
      ease: "power1.out",
      onUpdate: () => setDevelop(next, d.p, 3),
      onComplete: () => {
        setDevelop(next, 1);
        screens.forEach((s) => s !== next && s.classList.remove("is-on"));
        developing = null;
      },
    });
    features.forEach((f, j) => f.classList.toggle("is-active", j === i));
  };
  features[0]!.classList.add("is-active");

  const mm = gsap.matchMedia();
  mm.add("(min-width: 900px)", () => {
    features.forEach((f, i) => ScrollTrigger.create({ trigger: f, start: "top 62%", end: "bottom 38%", onToggle: (s) => s.isActive && show(i) }));
  });
  mm.add("(max-width: 899px)", () => {
    let timer = 0;
    const st = ScrollTrigger.create({
      trigger: ".app__device",
      start: "top 85%",
      end: "bottom 15%",
      onToggle: (s) => {
        clearInterval(timer);
        if (s.isActive) timer = window.setInterval(() => show((shown + 1) % screens.length), 2600);
      },
    });
    return () => {
      clearInterval(timer);
      st.kill();
    };
  });

  if (!reduceMotion) {
    gsap.from(".phone", { y: 70, opacity: 0, duration: 1.3, scrollTrigger: { trigger: ".app", start: "top 75%", once: true } });
    gsap.from(".tile", { y: 36, opacity: 0, duration: 1, stagger: 0.07, scrollTrigger: { trigger: ".bento", start: "top 85%", once: true } });
    gsap.fromTo(
      ".desk__frame",
      { rotationX: 24, scale: 0.88, y: 50 },
      { rotationX: 0, scale: 1, y: 0, ease: "none", scrollTrigger: { trigger: ".desk", start: "top 95%", end: "top 30%", scrub: 0.6 } },
    );
  }

  $$(".num").forEach((n) => {
    const to = Number(n.dataset.count);
    const o = { v: 0 };
    ScrollTrigger.create({
      trigger: n,
      start: "top 90%",
      once: true,
      onEnter: () => gsap.to(o, { v: to, duration: 1.4, ease: "power3.out", onUpdate: () => (n.textContent = o.v.toFixed(0)) }),
    });
  });
}

/* ------------------------------------------------------------------ */
/* Your server: the install command types itself                         */
/* ------------------------------------------------------------------ */

{
  const cmd = $(".t-cmd");
  const full = cmd.dataset.cmd!;
  const lines = $$(".t-out");
  const copy = $<HTMLButtonElement>(".term__copy");
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(full);
      copy.textContent = "Copied";
    } catch {
      copy.textContent = "Select it";
    }
    setTimeout(() => (copy.textContent = "Copy"), 1800);
  });

  if (reduceMotion) {
    cmd.textContent = full;
  } else {
    gsap.set(lines, { opacity: 0, y: 6 });
    const typed = { n: 0 };
    gsap
      .timeline({ scrollTrigger: { trigger: ".term", start: "top 75%", once: true } })
      .to(typed, { n: full.length, duration: 1.6, ease: "none", onUpdate: () => (cmd.textContent = full.slice(0, Math.round(typed.n))) })
      .to(lines, { opacity: 1, y: 0, duration: 0.5, stagger: 0.3, ease: "power2.out" }, "+=0.35");
  }
}

/* ------------------------------------------------------------------ */
/* Download cards and footer                                              */
/* ------------------------------------------------------------------ */

$$(".dl__card").forEach((card) => {
  card.addEventListener("pointermove", (e) => {
    const r = card.getBoundingClientRect();
    card.style.setProperty("--mx", `${e.clientX - r.left}px`);
    card.style.setProperty("--my", `${e.clientY - r.top}px`);
  });
});
if (!reduceMotion) {
  gsap.from(".dl__card", { y: 40, opacity: 0, duration: 1, stagger: 0.07, scrollTrigger: { trigger: ".dl", start: "top 85%", once: true } });
}

// The footer mark: a quiet eclipse halo behind the wordmark
dither(
  $<HTMLCanvasElement>(".foot__field"),
  (x, y, t, aspect) => {
    const r = Math.hypot((x - 0.5) * aspect * 0.5, y - 0.55) * 2.2;
    if (r > 1) return 0;
    return (1 - r) ** 2 * (0.3 + 0.6 * (0.5 + 0.5 * Math.sin(r * 20 - t * 1.2))) * flow(x, y, t * 0.5);
  },
  { cell: 5, rgb: CLAY, alpha: 0.55, fps: 20 },
);

/* ------------------------------------------------------------------ */

document.fonts.ready.then(() => {
  // Measure each trigger after the pinned sections above it
  ScrollTrigger.sort();
  ScrollTrigger.refresh();
  intro();
});
