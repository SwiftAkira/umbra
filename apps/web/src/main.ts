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
const BASE = import.meta.env.BASE_URL;
const CLAY: [number, number, number] = [222, 138, 106];

/* ------------------------------------------------------------------ */
/* Smooth scrolling                                                    */
/* ------------------------------------------------------------------ */

const lenis = reduceMotion ? null : new Lenis({ lerp: 0.085, wheelMultiplier: 0.95 });
if (lenis) {
  lenis.on("scroll", ScrollTrigger.update);
  gsap.ticker.add((t) => lenis.raf(t * 1000));
  gsap.ticker.lagSmoothing(0);
}

function scrollToTarget(target: Element | number) {
  if (lenis) lenis.scrollTo(target as HTMLElement | number, { duration: 1.5 });
  else if (typeof target === "number") window.scrollTo({ top: target, behavior: "smooth" });
  else target.scrollIntoView({ behavior: "smooth" });
}

document.addEventListener("click", (e) => {
  const a = (e.target as Element).closest<HTMLAnchorElement>('a[href^="#"]');
  if (!a) return;
  const id = a.getAttribute("href")!;
  const el = id === "#top" ? 0 : document.querySelector(id);
  if (el === null) return;
  e.preventDefault();
  scrollToTarget(el);
});

/* ------------------------------------------------------------------ */
/* Which device is this? Point the main button at the right download   */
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
/* Hero: dithered eclipse halo + a drifting wall of app screens         */
/* ------------------------------------------------------------------ */

const mouse = { x: 0.68, y: 0.42, tx: 0.68, ty: 0.42 };
const fade = { intro: 0, scroll: 1 }; // the halo fades in with the intro and out as the hero leaves
window.addEventListener("pointermove", (e) => {
  mouse.tx = 0.6 + (e.clientX / innerWidth - 0.5) * 0.12;
  mouse.ty = 0.42 + (e.clientY / innerHeight - 0.5) * 0.1;
});
gsap.ticker.add(() => {
  mouse.x += (mouse.tx - mouse.x) * 0.04;
  mouse.y += (mouse.ty - mouse.y) * 0.04;
});

const heroField: Field = (x, y, t, aspect) => {
  const dx = (x - mouse.x) * aspect;
  const dy = y - mouse.y;
  const r = Math.sqrt(dx * dx + dy * dy) / 0.62;
  if (r > 1.25) return 0;
  const fall = clamp01(1 - r / 1.25);
  const rings = 0.5 + 0.5 * Math.sin(r * 30 - t * 1.4);
  let v = fall * fall * (0.08 + 0.72 * rings) * (0.6 + 0.55 * flow(x * 1.3, y * 1.3, t * 0.5));
  if (r < 0.46) v *= clamp01((r - 0.38) / 0.08); // the umbra: a dark core
  return v * fade.intro * fade.scroll;
};
dither($<HTMLCanvasElement>(".hero__dither"), heroField, { cell: 5, rgb: CLAY, alpha: 0.6, fps: 30 });

const SHOTS = ["p-home", "p-servers", "p-usage", "p-settings", "p-off"];
$$(".wall__col").forEach((col, i) => {
  const seq = [...SHOTS.slice(i % SHOTS.length), ...SHOTS.slice(0, i % SHOTS.length)];
  col.innerHTML = [...seq, ...seq]
    .map((n) => `<figure class="shot"><img src="${BASE}shots/${n}.webp" alt="" decoding="async" /></figure>`)
    .join("");
  if (!reduceMotion) {
    gsap.fromTo(
      col,
      { yPercent: i % 2 ? -50 : 0 },
      { yPercent: i % 2 ? 0 : -50, duration: 46 + i * 7, ease: "none", repeat: -1 },
    );
  }
});

gsap.set(".wall__plane", { rotationX: 30, rotationY: -8, rotationZ: -16 });

// The wall leans towards the pointer a little
if (!reduceMotion && matchMedia("(pointer: fine)").matches) {
  const rx = gsap.quickTo(".wall__plane", "rotationX", { duration: 1.2 });
  const ry = gsap.quickTo(".wall__plane", "rotationY", { duration: 1.2 });
  window.addEventListener("pointermove", (e) => {
    rx(30 - (e.clientY / innerHeight - 0.5) * 6);
    ry(-8 + (e.clientX / innerWidth - 0.5) * 8);
  });
}

/* ------------------------------------------------------------------ */
/* Intro: an eclipse forms, then the page develops in                   */
/* ------------------------------------------------------------------ */

const heroSplit = new SplitText(".hero__line", { type: "chars", charsClass: "char", mask: "chars" });

function heroIn() {
  const tl = gsap.timeline();
  tl.to(fade, { intro: 1, duration: 1.6 }, 0)
    .from(heroSplit.chars, { yPercent: 115, duration: 1.1, stagger: 0.028 }, 0.05)
    .from(".chip", { y: 16, opacity: 0, duration: 0.8 }, 0.25)
    .from(".hero__lead", { y: 18, opacity: 0, duration: 0.9 }, 0.45)
    .from(".hero__cta > *", { y: 18, opacity: 0, duration: 0.9, stagger: 0.08 }, 0.55)
    .from(".hero__platforms li", { y: 10, opacity: 0, duration: 0.7, stagger: 0.05 }, 0.7)
    .from(".wall", { opacity: 0, scale: 0.92, duration: 1.8 }, 0)
    .from(".nav__pill", { y: -24, opacity: 0, duration: 1 }, 0.3)
    .from(".hero__scroll", { opacity: 0, duration: 1 }, 1);
  return tl;
}

function intro() {
  const el = $(".intro");
  if (reduceMotion) {
    el.remove();
    fade.intro = 1;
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
    .from(".intro__eclipse", { scale: 0.6, opacity: 0, duration: 0.9 })
    .fromTo(".intro__moon", { attr: { cx: 205, cy: -5 } }, { attr: { cx: 131, cy: 69 }, duration: 1.1 }, 0.05)
    .to(".intro__eclipse", { scale: 1.12, duration: 0.5, ease: "power2.in" }, 1.05)
    .to(develop, { p: 0, duration: 0.55, ease: "power1.in", onUpdate: () => setDevelop(el, develop.p, 6) }, 1.1)
    .add(heroIn(), 1.15);
}

/* ------------------------------------------------------------------ */
/* Nav: live section counter + scroll progress                          */
/* ------------------------------------------------------------------ */

let currentSection = 0;
$$("[data-label]").forEach((sec, i) => {
  ScrollTrigger.create({
    trigger: sec,
    start: "top 55%",
    end: "bottom 55%",
    onToggle(self) {
      if (!self.isActive || currentSection === i) return;
      currentSection = i;
      gsap.to(".nav__num", { duration: 0.5, scrambleText: { text: String(i + 1).padStart(2, "0"), chars: "0123456789", speed: 0.7 } });
      gsap.to(".nav__label", { duration: 0.7, scrambleText: { text: sec.dataset.label!, chars: "upperAndLowerCase", speed: 0.6 } });
    },
  });
});
gsap.to(".nav__progress", { scaleX: 1, ease: "none", scrollTrigger: { start: 0, end: "max", scrub: 0.2 } });

/* ------------------------------------------------------------------ */
/* Hero leaves: content lifts away, the wall tips back                  */
/* ------------------------------------------------------------------ */

if (!reduceMotion) {
  gsap
    .timeline({ scrollTrigger: { trigger: ".hero", start: "top top", end: "bottom top", scrub: true } })
    .to(".hero__content", { yPercent: -18, opacity: 0, ease: "none" }, 0)
    .to(".wall", { yPercent: 12, opacity: 0.25, ease: "none" }, 0)
    .to(fade, { scroll: 0.15, ease: "none" }, 0);
}

/* ------------------------------------------------------------------ */
/* Big headings: characters rise out of their lines                     */
/* ------------------------------------------------------------------ */

$$(".reveal").forEach((h) => {
  const s = new SplitText(h, { type: "words,chars", wordsClass: "word", charsClass: "char", mask: "words" });
  if (reduceMotion) return;
  gsap.from(s.chars, {
    yPercent: 110,
    duration: 1,
    stagger: 0.018,
    scrollTrigger: { trigger: h, start: "top 85%", once: true },
  });
});
$$(".eyebrow").forEach((e) => {
  if (reduceMotion || e.closest(".hero")) return;
  gsap.from(e, { opacity: 0, x: -12, duration: 0.8, scrollTrigger: { trigger: e, start: "top 90%", once: true } });
});

/* ------------------------------------------------------------------ */
/* Marquee: speeds up and flips direction with your scrolling            */
/* ------------------------------------------------------------------ */

{
  const track = $(".marquee__track");
  track.innerHTML += track.innerHTML;
  if (!reduceMotion) {
    const loop = gsap.to(track, { xPercent: -50, ease: "none", duration: 30, repeat: -1 });
    let dir = 1;
    ScrollTrigger.create({
      trigger: ".marquee",
      start: "top bottom",
      end: "bottom top",
      onUpdate(self) {
        dir = self.direction;
        const boost = Math.min(Math.abs(self.getVelocity()) / 260, 6);
        gsap.to(loop, { timeScale: dir * (1 + boost), duration: 0.25, overwrite: true });
        gsap.to(loop, { timeScale: dir, duration: 1.4, delay: 0.25 });
        gsap.to(".marquee__track span", { skewX: -dir * Math.min(boost * 2.5, 12), duration: 0.25, overwrite: true });
        gsap.to(".marquee__track span", { skewX: 0, duration: 1, delay: 0.25 });
      },
    });
  }
}

/* ------------------------------------------------------------------ */
/* 02 · How it gets through (pinned journey)                            */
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
  const icons = $$(".node", stage).map((n) => $(".node__icon, .gfw", n));
  const svg = $<SVGSVGElement>(".journey__line", stage);
  const path = $<SVGPathElement>(".journey__glow", svg);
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
    const pts = icons.map((_, i) => centre(i));
    const d = pts.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
    paths.forEach((p) => p.setAttribute("d", d));
  };
  layout();
  ScrollTrigger.addEventListener("refreshInit", layout);

  const at = (i: number) => ({ x: () => centre(i).x, y: () => centre(i).y });
  const nodes = $$(".node", stage);
  let step = -1;
  const showStep = (i: number) => {
    if (i === step) return;
    step = i;
    steps.forEach((s, j) =>
      gsap.to(s, { opacity: i === j ? 1 : 0, y: i === j ? 0 : i > j ? -14 : 14, duration: 0.45, overwrite: true }),
    );
  };
  // Which caption shows and which nodes are lit, from where the packet is on its way
  const sync = (t: number) => {
    showStep(t < 1.05 ? 0 : t < 2.45 ? 1 : 2);
    [0, 1.1, 2.4, 3.7].forEach((when, i) => nodes[i]!.classList.toggle("is-lit", t >= when));
  };

  if (reduceMotion) {
    gsap.set(path, { drawSVG: "100%" });
    gsap.set(packet, { ...at(3), opacity: 0 });
    gsap.set(steps, { opacity: 1, position: "static" });
    $$(".node").forEach((n) => n.classList.add("is-lit"));
    verdict.textContent = "Allowed: looks like a visit to microsoft.com";
  } else {
    const tl = gsap.timeline({
      defaults: { ease: "none" },
      scrollTrigger: {
        trigger: ".journey",
        start: "top top",
        end: "+=2800",
        pin: ".journey__pin",
        scrub: 0.7,
        invalidateOnRefresh: true,
      },
    });
    tl.set(packet, { ...at(0), opacity: 1 })
      .set(path, { drawSVG: "0%" })
      .to(path, { drawSVG: "34%", duration: 1 }, 0.1)
      .to(packet, { ...at(1), duration: 1 }, 0.1)
      .to(tag, { duration: 0.3, scrambleText: { text: "disguised", chars: "lowerCase" } }, 0.3)
      .to(".gfw__scan", { opacity: 1, duration: 0.2 }, 0.9)
      .to(verdict, { duration: 0.5, scrambleText: { text: "Looks like microsoft.com: allowed", chars: "lowerCase", speed: 0.4 } }, 1.0)
      .to(path, { drawSVG: "67%", duration: 1 }, 1.45)
      .to(packet, { ...at(2), duration: 1 }, 1.45)
      .to(tag, { duration: 0.3, scrambleText: { text: "unwrapped", chars: "lowerCase" } }, 2.4)
      .to(path, { drawSVG: "100%", duration: 1 }, 2.75)
      .to(packet, { ...at(3), duration: 1 }, 2.75)
      .to(tag, { duration: 0.3, scrambleText: { text: "instagram.com ✓", chars: "lowerCase" } }, 3.5)
      .to({}, { duration: 0.7 });
    tl.eventCallback("onUpdate", () => sync(tl.time()));
    sync(0);
  }
}

/* ------------------------------------------------------------------ */
/* 03 · Methods: a horizontal run of cards with giant numbers           */
/* ------------------------------------------------------------------ */

const ARTS: Record<string, Field> = {
  // A real website's handshake, rippling out
  stealth: (x, y, t, a) => {
    const r = Math.hypot((x - 0.18) * a, y - 0.6);
    return clamp01(1.1 - r * 0.9) * (0.5 + 0.5 * Math.sin(r * 22 - t * 2.4)) * (0.7 + 0.4 * flow(x, y, t));
  },
  // HTTP/2 frames streaming in lanes
  xhttp: (x, y, t) => {
    const lane = Math.floor(x * 14);
    const speed = 0.18 + (lane % 4) * 0.07;
    const frame = Math.sin((y + t * speed + lane * 0.41) * 15) > 0.55 ? 0.95 : 0.1;
    return frame * (0.55 + 0.45 * Math.sin(lane * 1.3 + t * 0.5)) * clamp01(1.2 - Math.abs(x - 0.5) * 1.2);
  },
  // Fast diagonal streaks
  turbo: (x, y, t, a) => {
    const s = 0.5 + 0.5 * Math.sin((x * a * 2.4 - y * 1.6) * 9 - t * 7);
    return s * s * clamp01(1.25 - Math.hypot((x - 0.5) * a * 0.6, y - 0.5) * 1.6);
  },
  // A sweep checking the three routes
  auto: (x, y, t, a) => {
    const dx = (x - 0.5) * a;
    const dy = y - 0.5;
    const r = Math.hypot(dx, dy);
    const ang = Math.atan2(dy, dx);
    const sweep = (((ang - t * 1.3) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    const trail = Math.exp(-sweep * 1.6);
    const ring = [0.16, 0.28, 0.4].reduce((m, rr) => Math.max(m, Math.exp(-((r - rr) ** 2) / 0.0006)), 0);
    return r < 0.46 ? Math.max(trail * 0.85 * clamp01(1 - r * 1.6), ring * 0.7) : 0;
  },
};
$$<HTMLCanvasElement>(".mcard__art").forEach((c) => dither(c, ARTS[c.dataset.art!]!, { cell: 4, rgb: CLAY, alpha: 0.9, fps: 24 }));

const mm = gsap.matchMedia();
mm.add({ wide: "(min-width: 900px)", motion: "(prefers-reduced-motion: no-preference)" }, (ctx) => {
  const { wide, motion } = ctx.conditions as { wide: boolean; motion: boolean };
  if (!motion) return;
  const track = $(".methods__track");
  const cards = $$(".mcard");
  if (wide) {
    const distance = () => track.scrollWidth - innerWidth + 64;
    const run = gsap.to(track, {
      x: () => -distance(),
      ease: "none",
      scrollTrigger: {
        trigger: ".methods",
        start: "top top",
        end: () => `+=${distance()}`,
        pin: ".methods__pin",
        scrub: 0.6,
        invalidateOnRefresh: true,
      },
    });
    cards.forEach((card) =>
      gsap.fromTo(
        $(".mcard__num", card),
        { xPercent: 45 },
        { xPercent: -25, ease: "none", scrollTrigger: { trigger: card, containerAnimation: run, start: "left right", end: "right left", scrub: true } },
      ),
    );
    // The cards rise in as the section arrives, before the sideways run starts
    gsap.from($$(".mcard__body"), {
      y: 90,
      opacity: 0,
      duration: 1.2,
      stagger: 0.12,
      scrollTrigger: { trigger: ".methods", start: "top 70%", once: true },
    });
  } else {
    cards.forEach((card) =>
      gsap.from(card, { y: 50, opacity: 0, duration: 1, scrollTrigger: { trigger: card, start: "top 88%", once: true } }),
    );
  }
});

/* ------------------------------------------------------------------ */
/* 04 · The app: the phone's screen develops into the next one          */
/* ------------------------------------------------------------------ */

{
  const screens = $$<HTMLImageElement>(".phone__screen img");
  const features = $$(".feature");
  let shown = 0;
  let developing: gsap.core.Tween | null = null;
  const show = (i: number) => {
    if (i === shown) return;
    // Finish any half-developed screen first, so quick scrolling never leaves a blank phone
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

  mm.add("(min-width: 900px)", () => {
    features.forEach((f, i) =>
      ScrollTrigger.create({ trigger: f, start: "top 62%", end: "bottom 38%", onToggle: (s) => s.isActive && show(i) }),
    );
  });
  mm.add("(max-width: 899px)", () => {
    // Phones: no sticky device, so the screen cycles on its own while it's in view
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
    gsap.from(".phone", { y: 80, opacity: 0, rotate: -4, duration: 1.4, scrollTrigger: { trigger: ".app", start: "top 75%", once: true } });
    $$(".tile").forEach((t, i) =>
      gsap.from(t, { y: 40, opacity: 0, duration: 1, delay: i * 0.06, scrollTrigger: { trigger: ".bento", start: "top 85%", once: true } }),
    );
    gsap.fromTo(
      ".desk__frame",
      { rotationX: 32, scale: 0.84, y: 60, clipPath: "inset(10% 6% 0% 6% round 28px)" },
      {
        rotationX: 0,
        scale: 1,
        y: 0,
        clipPath: "inset(0% 0% 0% 0% round 22px)",
        ease: "none",
        scrollTrigger: { trigger: ".desk", start: "top 95%", end: "top 25%", scrub: 0.6 },
      },
    );
  }

  $$(".num").forEach((n) => {
    const to = Number(n.dataset.count);
    const decimals = String(to).includes(".") ? 1 : 0;
    const o = { v: 0 };
    ScrollTrigger.create({
      trigger: n,
      start: "top 90%",
      once: true,
      onEnter: () =>
        gsap.to(o, { v: to, duration: 1.6, ease: "power3.out", onUpdate: () => (n.textContent = o.v.toFixed(decimals)) }),
    });
  });
}

/* ------------------------------------------------------------------ */
/* 05 · Server: the install command types itself                         */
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
      .to(typed, {
        n: full.length,
        duration: 1.6,
        ease: "none",
        onUpdate: () => (cmd.textContent = full.slice(0, Math.round(typed.n))),
      })
      .to(lines, { opacity: 1, y: 0, duration: 0.5, stagger: 0.32, ease: "power2.out" }, "+=0.35");
  }
}

/* ------------------------------------------------------------------ */
/* 06 · Download cards: a light that follows the pointer                 */
/* ------------------------------------------------------------------ */

$$(".dl__card").forEach((card) => {
  card.addEventListener("pointermove", (e) => {
    const r = card.getBoundingClientRect();
    card.style.setProperty("--mx", `${e.clientX - r.left}px`);
    card.style.setProperty("--my", `${e.clientY - r.top}px`);
  });
});
if (!reduceMotion) {
  gsap.from(".dl__card", { y: 50, opacity: 0, duration: 1, stagger: 0.07, scrollTrigger: { trigger: ".dl", start: "top 85%", once: true } });
}

/* ------------------------------------------------------------------ */
/* Footer: the giant wordmark fills with light as you reach the end      */
/* ------------------------------------------------------------------ */

gsap.fromTo(
  ".foot__fill",
  { clipPath: "inset(0 100% 0 0)" },
  { clipPath: "inset(0 0% 0 0)", ease: "none", scrollTrigger: { trigger: ".foot", start: "top 85%", end: "bottom bottom", scrub: 0.5 } },
);

/* ------------------------------------------------------------------ */

document.fonts.ready.then(() => {
  // Triggers were created top-down but the pinned sections below add scroll length;
  // sort them by position so each one is measured after the pins above it.
  ScrollTrigger.sort();
  ScrollTrigger.refresh();
  intro();
});
