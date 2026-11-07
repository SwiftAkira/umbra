import { $, $$, CLAY, copyText, footerField, gsap, lenis, revealHeadings, ScrollTrigger, SplitText } from "./common";
import "./styles.css";
import { clamp01, dither, flow, reduceMotion, setDevelop, type Field } from "./dither";

const now = () => performance.now() / 1000;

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
if (os === "mac") $(".machelp").classList.add("is-yours");
$$<HTMLButtonElement>("[data-copy]").forEach((b) => b.addEventListener("click", () => copyText(b.dataset.copy!, b)));
const cta = $<HTMLAnchorElement>("#cta-download");
$(".btn__label", cta).textContent = os === "ios" ? "Get it for iPhone" : `Download for ${OS_NAME[os]}`;
if (yours && os !== "ios") cta.href = yours.href;

/* ------------------------------------------------------------------ */
/* Hero demo: the app's home screen, live and clickable                  */
/* ------------------------------------------------------------------ */

type DemoState = "off" | "connecting" | "on";
const demo = { state: "off" as DemoState, onAt: 0, since: 0, touched: false };
const demoEl = $(".demo");

// The eclipse, as in the app: the sun stands in the open until the moon slides
// across it; then a corona rings the dark moon and grows with the traffic.
const VB = 300;
const SUN = 62;
const DIR = { x: 0.8, y: -0.6 };
const REST = SUN * 1.62;
const OAT: [number, number, number] = [236, 231, 220];
const moonP = { p: 0 };
const moonEl = $<SVGCircleElement>(".eclipse__moon");
const placeMoon = () => {
  moonEl.setAttribute("cx", (VB / 2 + DIR.x * REST * (1 - moonP.p)).toFixed(1));
  moonEl.setAttribute("cy", (VB / 2 + DIR.y * REST * (1 - moonP.p)).toFixed(1));
};
const trafficLevel = () => clamp01(Math.log10(1 + (speed.down * 1e6) / 1e4) / Math.log10(1 + 3e7 / 1e4));
const eclipseField: Field = (x, y, t) => {
  const px = x * VB - VB / 2;
  const py = y * VB - VB / 2;
  const r = Math.hypot(px, py) / SUN;
  if (r > 2.15) return 0;
  const a = Math.atan2(py, px);
  const p = clamp01(moonP.p);
  if (demo.state === "off") {
    const n = flow(x * 2.2, y * 2.2, t * 0.25);
    const disc = r < 1 ? (0.62 + 0.28 * (1 - r * r)) * (0.9 + 0.1 * n) : 0;
    const halo = r >= 1 ? Math.exp(-(r - 1) * 4.2) * (0.42 + 0.12 * n) : 0;
    return (disc + halo) * Math.max(0.35, 1 - p);
  }
  if (demo.state === "connecting") {
    const sweep = 0.5 + 0.5 * Math.sin(a * 2 - (t - demo.onAt) * 4.5);
    const ring = r >= 0.97 ? Math.exp(-(r - 1) * 5.5) : r > 0.9 ? 0.5 : 0;
    return ring * (0.3 + 0.6 * sweep) * (0.35 + 0.65 * p) * (0.8 + 0.3 * flow(x * 3, y * 3, t));
  }
  const traffic = trafficLevel();
  const edge = r > 0.98 && r < 1.07 ? 0.95 : 0;
  const reach = 0.2 + 0.34 * traffic;
  const n = flow(Math.cos(a) * 1.4 + t * 0.05, Math.sin(a) * 1.4, t * 0.22);
  const streak = 0.5 + 0.5 * Math.sin(a * 9 + n * 2.6 + t * 0.12);
  const corona = r >= 1 ? Math.exp(-(r - 1) / reach) * (0.38 + 0.62 * streak) * (0.55 + 0.6 * traffic) : 0;
  return Math.max(edge, corona) * (0.92 + 0.08 * Math.sin(t * 1.3)) * (0.25 + 0.75 * p * p);
};
const eclipseLight = dither($<HTMLCanvasElement>(".eclipse__light"), eclipseField, { cell: 3, rgb: OAT, alpha: 0.92, fps: 30 });
placeMoon();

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
const eclipseBtn = $<HTMLButtonElement>(".eclipse");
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
  eclipseBtn.setAttribute("aria-pressed", String(s === "on"));
  eclipseBtn.setAttribute("aria-label", s === "on" ? "Disconnect" : "Connect");
  eclipseLight.rgb = s === "off" ? OAT : CLAY;
  const copy: Record<DemoState, [string, string, string]> = {
    off: ["Not protected", "Tap the sun, or slide the moon across", "Not protected"],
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
  demo.onAt = now();
  setState("connecting");
  gsap.to(moonP, { p: 0.84, duration: reduceMotion ? 0 : 1.4, ease: "power3.out", onUpdate: placeMoon, overwrite: true });
  gsap.delayedCall(reduceMotion ? 0 : 1.5, () => {
    if (demo.state !== "connecting") return;
    demo.onAt = now();
    gsap.to(moonP, { p: 1, duration: reduceMotion ? 0 : 1.1, ease: "elastic.out(1, 0.55)", onUpdate: placeMoon, overwrite: true });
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
  gsap.to(moonP, { p: 0, duration: reduceMotion ? 0 : 0.9, ease: "power3.out", onUpdate: placeMoon, overwrite: true });
  clearInterval(statsTimer);
  clearInterval(clockTimer);
  gsap.to(speed, { down: 0, up: 0, duration: 0.6, onUpdate: renderSpeed });
  latNum.textContent = "–";
  gsap.to(city, { duration: 0.6, scrambleText: { text: "Shanghai, China", chars: "lowerCase", speed: 0.5 } });
  placeFlag.className = "flag flag--cn";
}

// Tap the sun, or slide the moon across it (and back off again)
{
  let drag: { x: number; y: number; p0: number; scale: number; moved: boolean } | null = null;
  let dragged = false; // the click that follows a drag isn't a tap
  const touched = () => {
    demo.touched = true;
    gsap.to(".demo__hint", { opacity: 0, duration: 0.3 });
  };
  eclipseBtn.addEventListener("pointerdown", (e) => {
    const box = eclipseBtn.getBoundingClientRect();
    drag = { x: e.clientX, y: e.clientY, p0: moonP.p, scale: VB / box.width, moved: false };
  });
  eclipseBtn.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = (e.clientX - drag.x) * drag.scale;
    const dy = (e.clientY - drag.y) * drag.scale;
    if (!drag.moved && Math.hypot(dx, dy) < 7) return;
    if (!drag.moved) {
      drag.moved = true;
      eclipseBtn.setPointerCapture(e.pointerId);
      gsap.killTweensOf(moonP);
    }
    moonP.p = Math.min(1.04, Math.max(-0.08, drag.p0 - (dx * DIR.x + dy * DIR.y) / REST));
    placeMoon();
  });
  const release = () => {
    const d = drag;
    drag = null;
    if (!d?.moved) return;
    dragged = true;
    touched();
    const on = demo.state !== "off";
    if (!on && moonP.p > 0.55) connect();
    else if (on && moonP.p < 0.6) disconnect();
    else gsap.to(moonP, { p: on ? 1 : 0, duration: 0.6, ease: "power3.out", onUpdate: placeMoon });
  };
  eclipseBtn.addEventListener("pointerup", release);
  eclipseBtn.addEventListener("pointercancel", release);
  // A tap (or Enter / Space) toggles; a drag already did its thing above
  eclipseBtn.addEventListener("click", () => {
    if (dragged) {
      dragged = false;
      return;
    }
    touched();
    if (demo.state === "off") connect();
    else disconnect();
  });
}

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

revealHeadings();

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
  copy.addEventListener("click", () => copyText(full, copy));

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

footerField();

/* ------------------------------------------------------------------ */

document.fonts.ready.then(() => {
  // Measure each trigger after the pinned sections above it
  ScrollTrigger.sort();
  ScrollTrigger.refresh();
  intro();
});
