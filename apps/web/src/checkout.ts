/**
 * The checkout page. The app opens it with a Paddle price and an account id (from the account
 * API's GET /v1/checkout); this page shows the plan and opens Paddle's checkout overlay with
 * custom_data {account_id}, so Paddle's webhook tells the API whose subscription it is.
 *
 * Build setting: VITE_PADDLE_CLIENT_TOKEN, Paddle's client-side token (public by design;
 * test_… for the sandbox, live_… for real payments). Without it the page says payments aren't
 * switched on yet. Paddle also has to approve the site's domain before live checkouts open.
 */
import "@fontsource-variable/bricolage-grotesque/standard.css";
import "@fontsource-variable/jetbrains-mono";
import "./base.css";
import "./checkout.css";
import { checkoutParams, PASS_FEATURES, PASSES, PLANS, paddleEnvironment, readCheckoutLink, type CheckoutLink } from "./checkout-params";

interface PaddleEvent {
  name?: string;
}
interface PaddleGlobal {
  Environment: { set(env: "sandbox"): void };
  Initialize(options: { token: string; eventCallback?: (e: PaddleEvent) => void }): void;
  Checkout: { open(options: Record<string, unknown>): void };
}
declare global {
  interface Window {
    Paddle?: PaddleGlobal;
  }
}

const PADDLE_JS = "https://cdn.paddle.com/paddle/v2/paddle.js";
const token = import.meta.env.VITE_PADDLE_CLIENT_TOKEN as string | undefined;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const pay = $<HTMLButtonElement>("pay");
const status = $("status");
let done = false;

function say(text: string, tone: "plain" | "good" | "bad" = "plain") {
  status.textContent = text;
  status.dataset.tone = tone;
}

function showPlan(link: CheckoutLink) {
  if (link.passDays) {
    const p = PASSES[link.passDays];
    $("plan-name").textContent = `Trip pass · ${p.name}`;
    $("plan-price").textContent = p.price;
    $("plan-period").textContent = "once, incl. VAT";
    $("plan-tagline").textContent = "Umbra Cloud for one trip";
    $("plan-features").replaceChildren(...PASS_FEATURES.map((f) => Object.assign(document.createElement("li"), { textContent: f })));
    $("plan").hidden = false;
    $("title").textContent = `Buy a trip pass for ${p.name}`;
    return;
  }
  if (!link.plan) return;
  const p = PLANS[link.plan];
  const yearly = link.billing === "year";
  $("plan-name").textContent = p.name;
  $("plan-price").textContent = yearly ? p.year : p.month;
  $("plan-period").textContent = yearly ? "a year, incl. VAT" : "a month, incl. VAT";
  $("plan-tagline").textContent = p.tagline;
  const list = $("plan-features");
  list.replaceChildren(...p.features.map((f) => Object.assign(document.createElement("li"), { textContent: f })));
  $("plan").hidden = false;
  $("title").textContent = `Subscribe to ${p.name}`;
}

function loadPaddle(): Promise<PaddleGlobal> {
  return new Promise((resolve, reject) => {
    if (window.Paddle) return resolve(window.Paddle);
    const s = document.createElement("script");
    s.src = PADDLE_JS;
    s.async = true;
    s.onload = () => (window.Paddle ? resolve(window.Paddle) : reject(new Error("Paddle.js didn't start")));
    s.onerror = () => reject(new Error("Paddle.js didn't load"));
    document.head.append(s);
  });
}

async function main() {
  // Never inside another site's page: it could dress this checkout up as its own ("pay for your
  // ticket here") and have a visitor pay for a stranger's Umbra account. GitHub Pages can't send
  // frame-ancestors, so the page checks for itself.
  if (window.top !== window.self) {
    pay.hidden = true;
    say("Open this page from the Umbra app: Settings → Plan → Subscribe.", "bad");
    return;
  }
  const result = readCheckoutLink(checkoutParams(location.search, location.hash));
  if (!result.ok) {
    pay.hidden = true;
    say(
      result.reason === "missing"
        ? "Open this page from the Umbra app: Settings → Plan → Subscribe."
        : "This link isn't complete. Open it again from the Umbra app.",
      "bad",
    );
    return;
  }
  const link = result.link;
  showPlan(link);

  const env = paddleEnvironment(token);
  if (!env || !token) {
    say("Payments aren't switched on yet. Please try again later.", "bad");
    return;
  }

  let paddle: PaddleGlobal;
  try {
    paddle = await loadPaddle();
  } catch {
    say("Couldn't load the payment page. Check your connection and try again.", "bad");
    return;
  }
  if (env === "sandbox") paddle.Environment.set("sandbox");
  paddle.Initialize({
    token,
    eventCallback: (e) => {
      if (e.name === "checkout.completed") {
        done = true;
        pay.hidden = true;
        say("Payment received. Go back to Umbra: it picks up your plan within a minute.", "good");
      } else if (e.name === "checkout.closed" && !done) {
        say("Checkout closed. Open it again whenever you're ready.");
      }
    },
  });

  const open = () =>
    paddle.Checkout.open({
      items: [{ priceId: link.priceId, quantity: 1 }],
      customData: { account_id: link.accountId },
      settings: { displayMode: "overlay", theme: "dark", allowLogout: false },
    });
  pay.disabled = false;
  pay.addEventListener("click", open);
  say(env === "sandbox" ? "Sandbox: no real payment is taken." : "");
  open();
}

void main();
