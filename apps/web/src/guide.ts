/**
 * The setup guide: pick where the server lives, fill in your details once,
 * tick steps off. Everything is remembered in this browser only.
 */
import { $, $$, CLAY, copyText, footerField, gsap, revealHeadings, scrollToEl, ScrollTrigger, SplitText } from "./common";
import "./guide.css";
import { clamp01, dither, flow, reduceMotion, setDevelop, type Field } from "./dither";
import { renderRouter, ROUTERS } from "./routers";

type Path = "pc" | "pi" | "vps";
interface Saved {
  path: Path;
  user: string;
  ip: string;
  done: number[];
  checks: number[];
  router: string;
}

const KEY = "umbra-setup-v1";
const STEPS = 6;
const fresh = (): Saved => ({ path: "pc", user: "", ip: "", done: [], checks: [], router: "" });

function load(): Saved {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return fresh();
    const v = JSON.parse(raw) as Partial<Saved>;
    return {
      path: v.path === "pi" || v.path === "vps" ? v.path : "pc",
      user: typeof v.user === "string" ? v.user.slice(0, 32) : "",
      ip: typeof v.ip === "string" ? v.ip.slice(0, 45) : "",
      done: Array.isArray(v.done) ? v.done.filter((n) => Number.isInteger(n) && n >= 1 && n <= STEPS) : [],
      checks: Array.isArray(v.checks) ? v.checks.filter((n) => Number.isInteger(n)) : [],
      router: ROUTERS.some((r) => r.id === v.router) ? v.router! : "",
    };
  } catch {
    return fresh();
  }
}
const state = load();
const save = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* private mode: it just won't be remembered */
  }
};

const steps = $$("article.gstep");
const railLinks = $$<HTMLAnchorElement>(".rail__list a");
// The short title from the progress rail, in the version for the chosen path
const titleOf = (i: number) => {
  const spans = $$(":scope > span:not(.rail__num)", railLinks[i]!);
  const v = spans.find((s) => !s.dataset.only || s.dataset.only.split(" ").includes(state.path));
  return v!.textContent!.trim();
};

/* ------------------------------------------------------------------ */
/* Where the server lives                                               */
/* ------------------------------------------------------------------ */

const pathButtons = $$<HTMLButtonElement>(".path");
const placeholders: Record<Path, { user: string; ip: string }> = {
  pc: { user: "yourname", ip: "192.168.1.50" },
  pi: { user: "yourname", ip: "192.168.1.50" },
  vps: { user: "root", ip: "203.0.113.7" },
};

function setPath(p: Path, animate = false) {
  state.path = p;
  document.body.dataset.path = p;
  pathButtons.forEach((b) => b.setAttribute("aria-checked", String(b.dataset.value === p)));
  userInput.placeholder = placeholders[p].user;
  ipInput.placeholder = placeholders[p].ip;
  fill();
  progress();
  save();
  if (animate && !reduceMotion) {
    // The steps develop into their new version
    const d = { p: 0 };
    const body = $(".steps");
    gsap.to(d, { p: 1, duration: 0.55, ease: "power1.out", onUpdate: () => setDevelop(body, d.p, 4), onComplete: () => setDevelop(body, 1) });
  }
  ScrollTrigger.refresh();
}

pathButtons.forEach((b) =>
  b.addEventListener("click", () => {
    if (b.dataset.value === state.path) return;
    setPath(b.dataset.value as Path, true);
  }),
);
// Arrow keys move between the choices, like any radio group
$(".paths").addEventListener("keydown", (e) => {
  const i = pathButtons.findIndex((b) => b.dataset.value === state.path);
  const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
  if (!d) return;
  e.preventDefault();
  const next = pathButtons[(i + d + pathButtons.length) % pathButtons.length]!;
  next.focus();
  setPath(next.dataset.value as Path, true);
});

/* ------------------------------------------------------------------ */
/* Your details, filled into every command                              */
/* ------------------------------------------------------------------ */

const userInput = $<HTMLInputElement>("#f-user");
const ipInput = $<HTMLInputElement>("#f-ip");
const ipWarn = $(".field__warn");
userInput.value = state.user;
ipInput.value = state.ip;

const isPrivate = (ip: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
const isIPv4 = (ip: string) => /^(\d{1,3}\.){3}\d{1,3}$/.test(ip) && ip.split(".").every((n) => Number(n) <= 255);

function fill() {
  const ipValue = state.ip || placeholders[state.path].ip;
  const values = {
    user: state.user || placeholders[state.path].user,
    ip: ipValue,
    last: ipValue.split(".").pop() || ipValue, // some routers only want the last number
  };
  const filled = { user: !!state.user, ip: !!state.ip, last: !!state.ip };
  $$("[data-fill]").forEach((el) => {
    const k = el.dataset.fill as keyof typeof values;
    el.textContent = values[k];
    el.classList.toggle("is-filled", filled[k]);
  });

  let warn = "";
  const ip = state.ip;
  if (ip && !isIPv4(ip) && !ip.includes(":")) warn = "That doesn't look like an IP address yet. It's four numbers with dots, like 192.168.1.50.";
  else if (ip && isIPv4(ip) && state.path !== "vps" && !isPrivate(ip))
    warn = "That looks like a public address. The local one usually starts with 192.168., 10. or 172.";
  else if (ip && isIPv4(ip) && state.path === "vps" && isPrivate(ip))
    warn = "That's a private address. Use the public IP your provider shows for the server.";
  ipWarn.textContent = warn;
  ipWarn.hidden = !warn;
}

const clean = {
  user: (v: string) => v.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 32),
  ip: (v: string) => v.replace(/[^0-9A-Fa-f.:]/g, "").slice(0, 45),
};
userInput.addEventListener("input", () => {
  const v = clean.user(userInput.value);
  if (v !== userInput.value) userInput.value = v;
  state.user = v;
  fill();
  save();
});
ipInput.addEventListener("input", () => {
  const v = clean.ip(ipInput.value);
  if (v !== ipInput.value) ipInput.value = v;
  state.ip = v;
  fill();
  save();
});

/* ------------------------------------------------------------------ */
/* Which router: the exact clicks for that one                           */
/* ------------------------------------------------------------------ */

const routerList = $(".routers");
const routerPanel = $(".rpanel");
routerList.innerHTML = ROUTERS.map(
  (r) =>
    `<button class="rpick" type="button" role="radio" aria-checked="false" data-router="${r.id}"><b>${r.label ?? r.name}</b><small>${r.covers}</small></button>`,
).join("");
const routerButtons = $$<HTMLButtonElement>(".rpick", routerList);

function setRouter(id: string, user = false) {
  state.router = id;
  routerButtons.forEach((b) => b.setAttribute("aria-checked", String(b.dataset.router === id)));
  const r = ROUTERS.find((x) => x.id === id);
  routerPanel.innerHTML = r ? renderRouter(r) : "";
  routerPanel.classList.remove("rpanel-enter");
  if (user && r && !reduceMotion) {
    void routerPanel.offsetWidth; // restart the animation
    routerPanel.classList.add("rpanel-enter");
  }
  fill();
  save();
  ScrollTrigger.refresh();
}
routerButtons.forEach((b) => b.addEventListener("click", () => setRouter(b.dataset.router!, true)));
routerList.addEventListener("keydown", (e) => {
  const i = routerButtons.findIndex((b) => b.dataset.router === state.router);
  const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
  if (!d) return;
  e.preventDefault();
  const next = routerButtons[(Math.max(i, 0) + d + routerButtons.length) % routerButtons.length]!;
  next.focus();
  setRouter(next.dataset.router!, true);
});

/* ------------------------------------------------------------------ */
/* Copy buttons                                                          */
/* ------------------------------------------------------------------ */

$$(".code").forEach((block) => {
  const btn = $<HTMLButtonElement>(".code__copy", block);
  btn.addEventListener("click", () => copyText($("pre", block).textContent!.trim(), btn));
});
$$(".cmd").forEach((row) => {
  const code = $("code", row);
  row.setAttribute("role", "button");
  row.tabIndex = 0;
  row.setAttribute("aria-label", `Copy ${code.textContent}`);
  const go = () => {
    const tip = row.querySelector<HTMLElement>(".cmd__copied") ?? row.appendChild(Object.assign(document.createElement("b"), { className: "cmd__copied" }));
    copyText(code.textContent!.trim(), tip, "");
    row.classList.add("is-copied");
    setTimeout(() => row.classList.remove("is-copied"), 1800);
  };
  row.addEventListener("click", go);
  row.addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), go()));
});

/* ------------------------------------------------------------------ */
/* Progress                                                              */
/* ------------------------------------------------------------------ */

const count = $(".rail__count");
const bar = $(".rail__bar i");
const pill = $<HTMLAnchorElement>(".mpill");
const pillN = $(".mpill__n");
const pillTitle = $(".mpill__title");
const pillArc = $<SVGCircleElement>(".mpill__arc");
const finish = $(".finish");
let wasComplete = state.done.length === STEPS;

function progress() {
  const n = state.done.length;
  count.textContent = `${n} of ${STEPS}`;
  gsap.to(bar, { scaleX: n / STEPS, duration: 0.8 });
  steps.forEach((s, i) => {
    const on = state.done.includes(i + 1);
    s.classList.toggle("is-done", on);
    $(".done__label", s).textContent = on ? "Done" : "Mark as done";
    $(".done", s).setAttribute("aria-pressed", String(on));
    railLinks[i]!.classList.toggle("is-done", on);
  });

  const next = Array.from({ length: STEPS }, (_, i) => i + 1).find((i) => !state.done.includes(i));
  pillN.textContent = `${n}/${STEPS}`;
  gsap.to(pillArc, { strokeDashoffset: 94.25 * (1 - n / STEPS), duration: 0.8 });
  if (next) {
    pill.href = `#s${next}`;
    pillTitle.textContent = titleOf(next - 1);
    pill.querySelector("small")!.textContent = n ? "Next" : "Start here";
  } else {
    pill.href = "#after";
    pillTitle.textContent = "All done. What's next";
    pill.querySelector("small")!.textContent = "Finished";
  }

  const complete = n === STEPS;
  finish.classList.toggle("is-on", complete);
  if (complete && !wasComplete) celebrate();
  wasComplete = complete;
}

function setDone(stepNo: number, on: boolean) {
  const has = state.done.includes(stepNo);
  if (on === has) return;
  state.done = on ? [...state.done, stepNo].sort((a, b) => a - b) : state.done.filter((n) => n !== stepNo);
  save();
  progress();
}

steps.forEach((s, i) => {
  const btn = $<HTMLButtonElement>(".done", s);
  btn.addEventListener("click", () => {
    const stepNo = i + 1;
    const on = !state.done.includes(stepNo);
    setDone(stepNo, on);
    if (!on) return;
    if (!reduceMotion) {
      gsap.fromTo($(".gstep__num", s), { scale: 0.7 }, { scale: 1, duration: 0.7, ease: "back.out(2.4)" });
      gsap.fromTo($(".gstep__num svg path", s), { drawSVG: "0%" }, { drawSVG: "100%", duration: 0.5, ease: "power2.out" });
    }
    // Then on to the next step that isn't done yet
    const next = steps.find((_, j) => j > i && !state.done.includes(j + 1));
    if (next) gsap.delayedCall(reduceMotion ? 0 : 0.55, () => scrollToEl(next, -100));
    else if (state.done.length === STEPS) gsap.delayedCall(reduceMotion ? 0 : 0.55, () => scrollToEl(finish, -140));
  });
});

$(".rail__reset").addEventListener("click", () => {
  if (!confirm("Clear your progress and details on this page?")) return;
  Object.assign(state, fresh(), { path: state.path });
  setRouter("");
  userInput.value = "";
  ipInput.value = "";
  $$<HTMLInputElement>("[data-check]").forEach((c) => (c.checked = false));
  save();
  fill();
  progress();
});

// Step 6's checklist ticks the step off by itself
const checks = $$<HTMLInputElement>("[data-check]");
checks.forEach((c) => {
  c.checked = state.checks.includes(Number(c.dataset.check));
  c.addEventListener("change", () => {
    const n = Number(c.dataset.check);
    state.checks = c.checked ? [...new Set([...state.checks, n])] : state.checks.filter((x) => x !== n);
    save();
    if (checks.every((x) => x.checked)) setDone(6, true);
  });
});

/* ------------------------------------------------------------------ */
/* Which step you're on                                                  */
/* ------------------------------------------------------------------ */

// A link to one of the fixes opens it
document.addEventListener("click", (e) => {
  const id = (e.target as Element).closest<HTMLAnchorElement>('a[href^="#"]')?.getAttribute("href");
  const target = id && id.length > 1 ? document.querySelector(id) : null;
  if (target instanceof HTMLDetailsElement) target.open = true;
});

let current = -1;
const setCurrent = (i: number) => {
  current = i;
  railLinks.forEach((a, j) => a.classList.toggle("is-current", i === j));
};
steps.forEach((s, i) =>
  ScrollTrigger.create({
    trigger: s,
    start: "top 45%",
    end: "bottom 45%",
    // Leaving a step only clears it if no other step has taken over
    onToggle: (st) => (st.isActive ? setCurrent(i) : current === i && setCurrent(-1)),
  }),
);
// The phone pill shows while you're in the steps
ScrollTrigger.create({
  trigger: ".guide",
  start: "top 70%",
  end: "bottom 60%",
  onToggle: (st) => pill.classList.toggle("is-on", st.isActive),
});

/* ------------------------------------------------------------------ */
/* Motion                                                                */
/* ------------------------------------------------------------------ */

// A quiet eclipse to the right of the heading
const heroField: Field = (x, y, t, aspect) => {
  const wide = innerWidth >= 900;
  const cx = wide ? 0.8 : 0.85;
  const cy = wide ? 0.45 : 0.2;
  const r = Math.hypot((x - cx) * aspect, y - cy) / (wide ? 0.85 : 0.7);
  if (r > 1) return 0;
  const clear = wide ? clamp01((x - 0.5) / 0.2) : clamp01((y - 0.02) / 0.1) * clamp01((x - 0.35) / 0.3);
  return (1 - r) ** 2 * clear * (0.3 + 0.5 * (0.5 + 0.5 * Math.sin(r * 18 - t * 0.8))) * flow(x * 1.2, y * 1.2, t * 0.4);
};
dither($<HTMLCanvasElement>(".ghero__field"), heroField, { cell: 5, rgb: CLAY, alpha: 0.42, fps: 24 });

// "You have your own VPN": an eclipse rising under the words, with a ring
// that sweeps across the card the moment the last step is ticked
let burstAt = -10;
const finishField: Field = (x, y, t, aspect) => {
  const r = Math.hypot((x - 0.5) * aspect * 0.42, y - 1.18) * 1.15;
  const since = t - burstAt;
  const wave = since < 3 ? Math.exp(-((r - since * 0.75) ** 2) / 0.008) * (1 - since / 3) : 0;
  const keepClear = clamp01((y - 0.5) / 0.25); // the words sit in the top half
  if (r > 1 && wave < 0.01) return 0;
  const base = clamp01(1 - r) ** 1.6 * (0.35 + 0.5 * (0.5 + 0.5 * Math.sin(r * 18 - t * 1.1))) * flow(x, y, t * 0.5);
  return (base * 1.4 + wave * 0.9) * keepClear;
};
dither($<HTMLCanvasElement>(".finish__field"), finishField, { cell: 4, rgb: CLAY, alpha: 0.6, fps: 30 });

function celebrate() {
  burstAt = performance.now() / 1000;
  if (reduceMotion) return;
  const d = { p: 0 };
  gsap.to(d, { p: 1, duration: 0.8, ease: "power1.out", onUpdate: () => setDevelop(finish, d.p, 4), onComplete: () => setDevelop(finish, 1) });
}

// A stand-in QR code (it isn't real, so there's nothing to scan by accident)
{
  const c = $<HTMLCanvasElement>(".qr");
  const ctx = c.getContext("2d")!;
  const N = 25;
  ctx.fillStyle = "#f3eee4";
  const finder = (fx: number, fy: number) => {
    ctx.fillRect(fx, fy, 7, 7);
    ctx.clearRect(fx + 1, fy + 1, 5, 5);
    ctx.fillRect(fx + 2, fy + 2, 3, 3);
  };
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const inFinder = (x < 8 && y < 8) || (x > N - 9 && y < 8) || (x < 8 && y > N - 9);
      if (rand() < 0.5 && !inFinder) ctx.fillRect(x, y, 1, 1);
    }
  finder(0, 0);
  finder(N - 7, 0);
  finder(0, N - 7);
}

if (!reduceMotion) {
  const words = new SplitText(".ghero__title", { type: "words", wordsClass: "word", mask: "words" });
  gsap
    .timeline({ delay: 0.1 })
    .from(".nav__bar", { y: -20, opacity: 0, duration: 1 }, 0)
    .from(".ghero .eyebrow", { y: 10, opacity: 0, duration: 0.8 }, 0.05)
    .from(words.words, { yPercent: 110, duration: 1.1, stagger: 0.05 }, 0.1)
    .from(".ghero .lead", { y: 16, opacity: 0, duration: 0.9 }, 0.35)
    .from(".needs li", { y: 18, opacity: 0, duration: 0.9, stagger: 0.07 }, 0.5);

  gsap.from(".path", { y: 40, opacity: 0, duration: 1, stagger: 0.08, scrollTrigger: { trigger: ".paths", start: "top 85%", once: true } });
  gsap.from(".rail__inner", { x: -20, opacity: 0, duration: 1, scrollTrigger: { trigger: ".guide", start: "top 75%", once: true } });
  steps.forEach((s) => gsap.from(s, { y: 50, opacity: 0, duration: 1, scrollTrigger: { trigger: s, start: "top 88%", once: true } }));
  gsap.from(".card", { y: 36, opacity: 0, duration: 1, stagger: 0.07, scrollTrigger: { trigger: ".cards", start: "top 85%", once: true } });
  gsap.from(".faq details", { y: 20, opacity: 0, duration: 0.8, stagger: 0.04, scrollTrigger: { trigger: ".faq", start: "top 85%", once: true } });
  gsap.from(".cmd", { y: 20, opacity: 0, duration: 0.8, stagger: 0.03, scrollTrigger: { trigger: ".cmds", start: "top 88%", once: true } });

  // The installer's output plays back when it comes into view
  const lines = $$(".w-line");
  gsap.set(lines, { opacity: 0, y: 6 });
  gsap
    .timeline({ scrollTrigger: { trigger: ".walk", start: "top 70%", once: true } })
    .to(lines, { opacity: 1, y: 0, duration: 0.4, stagger: 0.12, ease: "power2.out" })
    .from(".notes li", { x: 16, opacity: 0, duration: 0.6, stagger: 0.12 }, 0.3);

  // The router rules fill themselves in
  gsap.from(".router__row", {
    opacity: 0,
    y: 10,
    duration: 0.7,
    stagger: 0.2,
    scrollTrigger: { trigger: ".router", start: "top 80%", once: true },
  });

  gsap.from(".mini-phone", { y: 50, opacity: 0, rotate: 2, duration: 1.2, scrollTrigger: { trigger: ".mini-phone", start: "top 85%", once: true } });
  gsap.fromTo(
    ".mini-toast",
    { y: 20, opacity: 0, scale: 0.96 },
    { y: 0, opacity: 1, scale: 1, duration: 0.7, delay: 0.6, scrollTrigger: { trigger: ".mini-phone", start: "top 70%", once: true } },
  );
}

/* ------------------------------------------------------------------ */

setRouter(state.router);
setPath(state.path);
fill();
progress();
revealHeadings();
footerField();

document.fonts.ready.then(() => {
  ScrollTrigger.refresh();
  // Coming back? Pick up where you left off
  if (location.hash && document.querySelector(location.hash)) scrollToEl($(location.hash), -110);
});
