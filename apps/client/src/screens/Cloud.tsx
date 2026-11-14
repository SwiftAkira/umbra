/**
 * Umbra Cloud in the app: getting an account (a number, no email, no password), signing in,
 * choosing a plan and paying (in the browser), and the account card in Settings.
 */
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowLeftRight,
  Check,
  Cloud,
  Copy,
  CreditCard,
  DoorOpen,
  Eye,
  EyeOff,
  HeartHandshake,
  KeyRound,
  LogOut,
  MonitorSmartphone,
  Pencil,
  Plane,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Users,
} from "lucide-react";
import { renderSVG } from "uqr";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Card, EASE_OUT, Pill, Row, Segmented, Sheet } from "../components/ui";
import { describeError, formatAccountNumber, isCompleteNumber, maskAccountNumber, NetworkError, type Billing, type DeviceInfo, type PlanId } from "../lib/account/api";
import { hasOnboarding } from "../lib/account/onboarding";
import { euro, formatData, PASS_PERKS, PASSES, PLANS, yearlySaving } from "../lib/account/plans";
import { formatOutage } from "../lib/account/outage";
import { writeClipboard } from "../lib/clipboard";
import { relativeTime } from "../lib/format";
import { haptic } from "../lib/haptics";
import {
  changePlan,
  connectForSignup,
  createAccount,
  createLinkCode,
  newAccountNumber,
  openPortal,
  recoverAccount,
  refreshAccount,
  refreshAll,
  removeDevice,
  renameDevice,
  signedIn,
  signIn,
  signInWithCode,
  signOut,
  startCheckout,
  startPassCheckout,
  useAccount,
  waitForPayment,
} from "../store/account";
import { connect, useConnection } from "../store/connection";
import { useSettings } from "../store/settings";
import { toast } from "../store/toast";
import { useUi } from "../store/ui";
import "./Cloud.css";

/** True when this build (or Settings → Advanced) knows where Umbra Cloud is */
export const useCloudAvailable = () => useAccount((s) => s.apiUrl.trim() !== "");

const PLATFORM_LABEL: Record<string, string> = {
  macos: "Mac",
  windows: "Windows",
  linux: "Linux",
  android: "Android",
  ios: "iPhone",
  box: "Umbra Home",
  other: "Other",
};

async function copy(text: string, what: string) {
  try {
    await writeClipboard(text);
    haptic("light");
    toast({ kind: "success", title: `${what} copied` });
  } catch {
    toast({ kind: "error", title: "Couldn't copy", body: "Select it and copy it by hand." });
  }
}

/* ------------------------------------------------------------------ */
/* The sheet: welcome → new number / sign in → plan → payment → done   */
/* ------------------------------------------------------------------ */

type Step = "welcome" | "created" | "signin" | "code" | "recover" | "devices" | "family" | "plans" | "passes" | "paying" | "changing" | "done";

const TITLES: Record<Step, string> = {
  welcome: "Umbra Cloud",
  created: "Your account number",
  signin: "Sign in",
  code: "Add this device",
  recover: "Lost your number?",
  family: "Your devices",
  devices: "Too many devices",
  plans: "Choose a plan",
  passes: "Trip pass",
  paying: "Finish paying",
  changing: "Changing your plan",
  done: "You're in",
};

const BILLING_LABEL: Record<Billing | "pass", string> = { month: "monthly", year: "yearly", pass: "once (trip pass)" };

/** "k7pq4x" → "K7PQ-4X": what people type, shaped like the code on the other screen */
export function formatLinkCode(input: string): string {
  const raw = input.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  return raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
}

export function CloudSheet() {
  const open = useUi((s) => s.cloud);
  const openCloud = useUi((s) => s.openCloud);
  const [step, setStep] = useState<Step>("welcome");
  const [number, setNumber] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [limit, setLimit] = useState<{ limit: number; devices: DeviceInfo[] } | null>(null);
  const [billing, setBilling] = useState<Billing>("year");
  const [plan, setPlan] = useState<PlanId>("umbra");
  const [email, setEmail] = useState("");
  const [invoice, setInvoice] = useState("");
  // Signing in with the account number, or with a code from another device
  const [via, setVia] = useState<"number" | "code">("number");
  // A trip pass (days) instead of a subscription, for the payment step
  const [passDays, setPassDays] = useState<number>(14);
  const buying = useRef<"plan" | "pass">("plan");
  const [linkInput, setLinkInput] = useState("");
  const waiting = useRef<AbortController | null>(null);
  // Umbra Cloud unreachable from this network: offer a sign-up server, then try the same step again
  const [blocked, setBlocked] = useState(false);
  const lastAction = useRef<(() => void) | null>(null);
  const attempt = (fn: () => unknown) => {
    lastAction.current = () => void fn();
    void fn();
  };
  // With a running subscription, "plans" switches it instead of buying another one
  // (two plain values: a selector that builds a new object every time re-renders forever)
  // (a trip pass isn't a subscription: choosing a plan then buys one)
  const currentPlan = useAccount((s) => (s.summary?.active && s.summary.billing !== "pass" ? ((s.summary.plan?.id as PlanId | undefined) ?? null) : null));
  const currentBilling = useAccount((s) => (s.summary?.active && s.summary.billing !== "pass" ? (s.summary.billing as Billing | null | undefined) ?? null : null));
  const current = currentPlan ? { plan: currentPlan, billing: currentBilling } : null;

  // Each time it opens, start where it was asked to
  useEffect(() => {
    if (!open) return;
    setStep(open === "plans" || open === "signin" || open === "code" || open === "family" || open === "passes" ? open : "welcome");
    setVia(open === "code" ? "code" : "number");
    setLinkInput("");
    setError(null);
    setNumber(open === "signin" ? (useAccount.getState().number ?? "") : "");
    setSaved(false);
    setBlocked(false);
    const s = useAccount.getState().summary;
    if (open === "plans" && s?.active && s.plan && s.billing !== "pass") {
      setPlan(s.plan.id as PlanId);
      if (s.billing) setBilling(s.billing);
    }
  }, [open]);

  const isCurrent = current !== null && current.plan === plan && current.billing === billing;

  const close = () => {
    waiting.current?.abort();
    waiting.current = null;
    openCloud(null);
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(describeError(e));
      setBlocked(e instanceof NetworkError && useConnection.getState().state !== "connected" && hasOnboarding());
    } finally {
      setBusy(false);
    }
  };

  const viaSignupServer = () =>
    run(async () => {
      if (!(await connectForSignup())) {
        throw new Error(useConnection.getState().error ?? "Couldn't reach a sign-up server either. Try another network, or again in a while.");
      }
      setBlocked(false);
      lastAction.current?.();
    });

  const afterSignIn = (active: boolean) => {
    haptic("success");
    if (active) {
      setStep("done");
    } else {
      setStep("plans");
    }
  };

  const doCreate = () =>
    run(async () => {
      setNumber(await createAccount());
      setStep("created");
    });

  const doSignIn = (replace?: string) =>
    run(async () => {
      const r = via === "code" ? await signInWithCode(linkInput, replace) : await signIn(number, replace);
      if (r.ok) return afterSignIn(r.active);
      setLimit({ limit: r.limit, devices: r.devices });
      setStep("devices");
    });

  const doRecover = () =>
    run(async () => {
      setNumber(await recoverAccount(email, invoice));
      setSaved(false);
      setStep("created");
    });

  const doChange = async () => {
    let asked = false;
    await run(async () => {
      setStep("changing");
      asked = true;
      const done = await changePlan(plan, billing);
      if (done) {
        haptic("success");
        toast({ kind: "success", title: "Plan changed", body: `${PLANS.find((p) => p.id === plan)?.name}, billed ${BILLING_LABEL[billing]}` });
        close();
      } else {
        setError("Paddle hasn't confirmed the change yet. It usually takes a few seconds: check Settings in a minute.");
      }
    });
    if (asked && useUi.getState().cloud) setStep((s) => (s === "changing" ? "plans" : s));
  };

  const openCheckout = () => (buying.current === "pass" ? startPassCheckout(passDays) : startCheckout(plan, billing));

  const doPay = async (what: "plan" | "pass" = "plan") => {
    buying.current = what;
    // Adding days to a running pass: "paid" means its end moved
    const s = useAccount.getState().summary;
    const before = what === "pass" && s?.active && s.billing === "pass" && s.access_until ? Date.parse(s.access_until) : undefined;
    let opened = false;
    await run(async () => {
      await openCheckout();
      opened = true;
    });
    if (!opened) return;
    setStep("paying");
    // Not "busy" while waiting: the page can be opened again, or the sheet closed
    const ctrl = new AbortController();
    waiting.current = ctrl;
    const paid = await waitForPayment(ctrl.signal, before);
    if (ctrl.signal.aborted) return;
    waiting.current = null;
    if (paid) {
      haptic("success");
      setStep("done");
    } else {
      setError("No payment yet. If you paid, it can take a minute: check again from Settings.");
    }
  };

  return (
    <Sheet open={open !== null} onClose={close} title={TITLES[step]}>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={step}
          className="cloud"
          initial={{ opacity: 0, x: 16 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: -16 }}
          transition={{ duration: 0.22, ease: EASE_OUT }}
        >
          {step === "welcome" && (
            <>
              <p className="cloud__lead">
                Servers that keep working where VPNs are blocked, kept up to date for you. No email, no password: your
                account is a number only you have.
              </p>
              <Choice icon={<Sparkles size={22} />} title="Create an account" hint="Takes a second. Then pick a plan." onClick={() => attempt(doCreate)} disabled={busy} />
              <Choice
                icon={<KeyRound size={22} />}
                title="I have an account number"
                hint="Sign in on this device"
                onClick={() => {
                  setError(null);
                  setVia("number");
                  setStep("signin");
                }}
                disabled={busy}
              />
              <Choice
                icon={<Users size={22} />}
                title="I have a code from another device"
                hint="Join a plan someone already pays for"
                onClick={() => {
                  setError(null);
                  setVia("code");
                  setStep("code");
                }}
                disabled={busy}
              />
              <button
                type="button"
                className="cloud__link"
                onClick={() => {
                  setError(null);
                  setStep("recover");
                }}
              >
                Lost your account number?
              </button>
            </>
          )}

          {step === "recover" && (
            <form
              className="cloud__form"
              onSubmit={(e) => {
                e.preventDefault();
                if (email.includes("@") && invoice.trim()) attempt(doRecover);
              }}
            >
              <p className="cloud__lead">
                Use the email you paid with and the invoice number from the receipt Paddle emailed you. You get a new
                account number; the old one stops working, and your devices stay signed in.
              </p>
              <input
                className="field"
                type="email"
                inputMode="email"
                autoComplete="email"
                placeholder="Email you paid with"
                aria-label="Email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setError(null);
                }}
              />
              <input
                className="field mono"
                autoComplete="off"
                placeholder="Invoice number, e.g. 325-10001"
                aria-label="Invoice number"
                value={invoice}
                onChange={(e) => {
                  setInvoice(e.target.value);
                  setError(null);
                }}
              />
              <button type="submit" className="btn btn--primary btn--block" disabled={!email.includes("@") || !invoice.trim() || busy}>
                {busy ? "Checking…" : "Get a new number"}
              </button>
            </form>
          )}

          {step === "created" && (
            <>
              <p className="cloud__lead">
                This number <b>is</b> your account. Write it down or keep it in a password manager: it's the only way to
                sign in, and nobody can look it up for you.
              </p>
              <button type="button" className="cloud__number mono" onClick={() => void copy(number, "Account number")}>
                {number}
                <Copy size={16} />
              </button>
              <label className="cloud__check">
                <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
                <span>I've saved my account number</span>
              </label>
              <button type="button" className="btn btn--primary btn--block" disabled={!saved || busy} onClick={() => attempt(() => doSignIn())}>
                {busy ? "One moment…" : "Continue"}
              </button>
            </>
          )}

          {step === "signin" && (
            <form
              className="cloud__form"
              onSubmit={(e) => {
                e.preventDefault();
                if (isCompleteNumber(number)) attempt(() => doSignIn());
              }}
            >
              <p className="cloud__lead">Enter the 16-digit account number you got when you created the account.</p>
              <input
                className="field cloud__input mono"
                inputMode="numeric"
                autoComplete="off"
                placeholder="0000 0000 0000 0000"
                aria-label="Account number"
                value={number}
                onChange={(e) => {
                  setNumber(formatAccountNumber(e.target.value));
                  setError(null);
                }}
                autoFocus
              />
              <button type="submit" className="btn btn--primary btn--block" disabled={!isCompleteNumber(number) || busy}>
                {busy ? "Signing in…" : "Sign in"}
              </button>
            </form>
          )}

          {step === "code" && (
            <form
              className="cloud__form"
              onSubmit={(e) => {
                e.preventDefault();
                if (linkInput.length === 9) attempt(() => doSignIn());
              }}
            >
              <p className="cloud__lead">
                On the device that's already signed in: Settings → Umbra Cloud → Devices → Add a phone or computer. Type the
                code it shows.
              </p>
              <input
                className="field cloud__input mono"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                placeholder="XXXX-XXXX"
                aria-label="Code"
                value={linkInput}
                onChange={(e) => {
                  setLinkInput(formatLinkCode(e.target.value));
                  setError(null);
                }}
                autoFocus
              />
              <button type="submit" className="btn btn--primary btn--block" disabled={linkInput.length !== 9 || busy}>
                {busy ? "Adding…" : "Add this device"}
              </button>
            </form>
          )}

          {step === "family" && <Family onClose={close} />}

          {step === "passes" && (
            <>
              <p className="cloud__lead">
                One payment for one trip. It simply ends: nothing renews, nothing to cancel. Buying another adds the days on.
              </p>
              <div className="plans">
                {PASSES.map((p) => (
                  <button
                    key={p.days}
                    type="button"
                    className={`plan ${passDays === p.days ? "plan--on" : ""}`}
                    onClick={() => {
                      haptic("selection");
                      setPassDays(p.days);
                    }}
                    aria-pressed={passDays === p.days}
                  >
                    <span className="plan__head">
                      <span className="plan__name">{p.name}</span>
                    </span>
                    <span className="plan__price">
                      <b className="num">{euro(p.price)}</b>
                      <small>once</small>
                    </span>
                    <span className="plan__save">{euro(p.price / p.days)} a day</span>
                  </button>
                ))}
              </div>
              <ul className="plan__perks cloud__passperks">
                {PASS_PERKS.map((perk) => (
                  <li key={perk}>
                    <Check size={14} /> {perk}
                  </li>
                ))}
              </ul>
              <button type="button" className="btn btn--primary btn--block" disabled={busy} onClick={() => void doPay("pass")}>
                {busy ? "Opening…" : `Continue to payment · ${euro(PASSES.find((p) => p.days === passDays)!.price)}`}
              </button>
              <p className="faint cloud__fine">Travel often? A plan costs less per day: {euro(PLANS[1]!.price.month)} a month.</p>
            </>
          )}

          {step === "devices" && limit && (
            <>
              <p className="cloud__lead">
                Your plan allows {limit.limit} device{limit.limit === 1 ? "" : "s"} at once. Sign one out to use this one
                instead.
              </p>
              <ul className="cloud__devices">
                {limit.devices.map((d) => (
                  <li key={d.id}>
                    <MonitorSmartphone size={18} />
                    <span>
                      <b>{d.name}</b>
                      <small className="faint">
                        {PLATFORM_LABEL[d.platform] ?? d.platform} · since {d.created_day}
                      </small>
                    </span>
                    <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => void doSignIn(d.id)}>
                      Sign out
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}

          {step === "plans" && (
            <>
              <Segmented
                value={billing}
                onChange={setBilling}
                options={[
                  { value: "month", label: "Monthly" },
                  { value: "year", label: "Yearly" },
                ]}
              />
              <div className="plans">
                {PLANS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`plan ${plan === p.id ? "plan--on" : ""} ${p.featured ? "plan--featured" : ""}`}
                    onClick={() => {
                      haptic("selection");
                      setPlan(p.id);
                    }}
                    aria-pressed={plan === p.id}
                  >
                    <span className="plan__head">
                      <span className="plan__name">{p.name}</span>
                      {current?.plan === p.id ? (
                        <Pill>{current.billing ? `Yours · ${BILLING_LABEL[current.billing]}` : "Yours"}</Pill>
                      ) : (
                        p.featured && !current && <Pill tone="accent">Recommended</Pill>
                      )}
                    </span>
                    <span className="plan__tagline">{p.tagline}</span>
                    <span className="plan__price">
                      <b className="num">{euro(billing === "year" ? p.price.year : p.price.month)}</b>
                      <small>{billing === "year" ? "/ year" : "/ month"}</small>
                    </span>
                    <span className="plan__save">
                      {billing === "year" ? `${euro(p.price.year / 12)} a month · save ${yearlySaving(p)}%` : `or ${euro(p.price.year)} a year`}
                    </span>
                    <ul className="plan__perks">
                      {p.perks.map((perk) => (
                        <li key={perk}>
                          <Check size={14} /> {perk}
                        </li>
                      ))}
                    </ul>
                  </button>
                ))}
              </div>
              <p className="cloud__promise">
                <HeartHandshake size={15} aria-hidden /> Our promise: for every day Umbra doesn't work for you, you get 2 free days
                and extra data.
              </p>
              {!current && (
                <Choice
                  icon={<Plane size={22} />}
                  title="Just one trip?"
                  hint={`A trip pass: from ${euro(PASSES[0]!.price)}, one payment, no subscription`}
                  onClick={() => {
                    setError(null);
                    setStep("passes");
                  }}
                  disabled={busy}
                />
              )}
              {current ? (
                <>
                  <button type="button" className="btn btn--primary btn--block" disabled={busy || isCurrent} onClick={() => void doChange()}>
                    {isCurrent ? "This is your plan" : `Switch to ${PLANS.find((p) => p.id === plan)?.name}, ${BILLING_LABEL[billing]}`}
                  </button>
                  <p className="cloud__fine faint">
                    Paddle charges or credits the difference for the rest of this period right away, using the card on file.
                  </p>
                </>
              ) : (
                <>
                  <button type="button" className="btn btn--primary btn--block" disabled={busy} onClick={() => attempt(doPay)}>
                    {busy ? "Opening the payment page…" : "Continue to payment"}
                  </button>
                  <p className="cloud__fine faint">
                    Payment opens in your browser (Paddle, card or PayPal). 14-day money-back guarantee. Cancel any time
                    in Settings → Manage subscription.
                  </p>
                </>
              )}
            </>
          )}

          {step === "paying" && (
            <div className="cloud__paying">
              <motion.span
                className="cloud__pulse"
                animate={{ scale: [0.85, 1.15, 0.85], opacity: [0.5, 1, 0.5] }}
                transition={{ duration: 2.2, repeat: Infinity, ease: "easeInOut" }}
              >
                <Cloud size={28} />
              </motion.span>
              <p className="cloud__lead">Finish paying in your browser. This screen moves on by itself once it's done.</p>
              <button type="button" className="btn btn--ghost btn--block" disabled={busy} onClick={() => void openCheckout().catch((e) => setError(describeError(e)))}>
                Open the payment page again
              </button>
            </div>
          )}

          {step === "changing" && (
            <div className="cloud__paying">
              <motion.span
                className="cloud__pulse"
                animate={{ rotate: 360 }}
                transition={{ duration: 1.6, repeat: Infinity, ease: "linear" }}
              >
                <ArrowLeftRight size={26} />
              </motion.span>
              <p className="cloud__lead">Waiting for Paddle to confirm…</p>
            </div>
          )}

          {step === "done" && <Done onClose={close} />}

          <AnimatePresence>
            {error && (
              <motion.p className="cloud__error" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}>
                {error}
              </motion.p>
            )}
          </AnimatePresence>
          {blocked && (
            <div className="cloud__signup">
              <button type="button" className="btn btn--primary btn--block" disabled={busy} onClick={() => void viaSignupServer()}>
                <DoorOpen size={18} /> Connect through a sign-up server
              </button>
              <p className="cloud__fine faint">
                It only reaches Umbra's own pages: just enough to sign up and pay. Your own servers take over as soon as
                they're ready.
              </p>
            </div>
          )}
        </motion.div>
      </AnimatePresence>
    </Sheet>
  );
}

function Choice({ icon, title, hint, onClick, disabled }: { icon: ReactNode; title: string; hint: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="paste" onClick={onClick} disabled={disabled}>
      <span className="paste__icon">{icon}</span>
      <span>
        <span className="paste__title">{title}</span>
        <span className="paste__hint">{hint}</span>
      </span>
    </button>
  );
}

/** "Trip pass · until 20 Nov · ends in 2 days": nothing renews, so say when it ends */
function passHint(accessUntil: string): string {
  const end = Date.parse(accessUntil);
  const days = Math.ceil((end - Date.now()) / 86400_000);
  const soon = days <= 1 ? " · ends within a day" : days <= 3 ? ` · ends in ${days} days` : "";
  return `Trip pass · until ${new Date(end).toLocaleDateString()}${soon}`;
}

/** Everyone on the plan: their devices, renaming and signing out, and a code to add one more */
function Family({ onClose }: { onClose: () => void }) {
  const summary = useAccount((s) => s.summary);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [code, setCode] = useState<{ code: string; expiresAt: number; url: string | null } | null>(null);
  const [now, setNow] = useState(Date.now());
  const count = summary?.devices.length ?? 0;
  const limit = summary?.device_limit ?? 0;

  // While a code is out: watch for the new device, and count down
  useEffect(() => {
    if (!code) return;
    const before = new Set(useAccount.getState().summary?.devices.map((d) => d.id));
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(() => {
      void refreshAccount()
        .then((s) => {
          const added = s?.devices.find((d) => !before.has(d.id));
          if (!added) return;
          haptic("success");
          toast({ kind: "success", title: `${added.name} is in`, body: "It has its own servers now." });
          setCode(null);
        })
        .catch(() => undefined);
    }, 4000);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [code]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast({ kind: "error", title: "That didn't work", body: describeError(e) });
    } finally {
      setBusy(false);
    }
  };

  if (!summary) return null;
  const left = code ? Math.max(0, Math.ceil((code.expiresAt - now) / 60_000)) : 0;
  // A device that came in with a code sees who's on the plan; adding and signing out is the owner's
  const owner = summary.owner !== false;
  return (
    <>
      <p className="cloud__lead">
        {owner
          ? `Everyone on your plan gets their own connection and servers; you pay for all of them. Your plan has room for ${limit} device${limit === 1 ? "" : "s"}.`
          : "This device was added to someone's plan with a code. Whoever signed in with the account number adds devices and signs them out."}
      </p>
      <ul className="cloud__devices">
        {summary.devices.map((d) => (
          <li key={d.id}>
            <MonitorSmartphone size={18} />
            {editing?.id === d.id ? (
              <form
                className="family__rename"
                onSubmit={(e) => {
                  e.preventDefault();
                  const name = editing.name.trim();
                  if (name) void act(() => renameDevice(d.id, name)).then(() => setEditing(null));
                }}
              >
                <input
                  className="field"
                  aria-label="Device name"
                  maxLength={40}
                  value={editing.name}
                  onChange={(e) => setEditing({ id: d.id, name: e.target.value })}
                  autoFocus
                />
                <button type="submit" className="btn btn--primary btn--sm" disabled={busy || !editing.name.trim()}>
                  Save
                </button>
              </form>
            ) : (
              <>
                <span>
                  <b>
                    {d.name} {d.this_device && <Pill>This device</Pill>}
                  </b>
                  <small className="faint">
                    {PLATFORM_LABEL[d.platform] ?? d.platform} · since {d.created_day}
                  </small>
                </span>
                {(owner || d.this_device) && (
                  <button type="button" className="icon-btn" aria-label={`Rename ${d.name}`} onClick={() => setEditing({ id: d.id, name: d.name })}>
                    <Pencil size={15} />
                  </button>
                )}
                {owner && !d.this_device && (
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Sign ${d.name} out`}
                    disabled={busy}
                    onClick={() => void act(() => removeDevice(d.id))}
                  >
                    <Trash2 size={16} />
                  </button>
                )}
              </>
            )}
          </li>
        ))}
      </ul>

      {!owner ? null : code && left > 0 ? (
        <div className="linkcode">
          {code.url && (
            <div className="linkcode__qr" aria-hidden dangerouslySetInnerHTML={{ __html: renderSVG(code.url, { pixelSize: 4, whiteColor: "#ffffff", blackColor: "#141312" }) }} />
          )}
          <div className="linkcode__text">
            <span className="faint">On the other device: Umbra → Get Umbra Cloud → I have a code from another device</span>
            <b className="linkcode__code mono" aria-label="Code">
              {code.code}
            </b>
            <span className="faint">
              Works once, for {left} more minute{left === 1 ? "" : "s"}.{code.url ? " No Umbra there yet? Scanning the square shows where to get it." : ""}
            </span>
          </div>
        </div>
      ) : count >= limit ? (
        <p className="faint">Your plan is full. Sign a device out to add another, or choose a plan with more devices.</p>
      ) : (
        <button type="button" className="btn btn--primary btn--block" disabled={busy} onClick={() => void act(async () => setCode(await createLinkCode()))}>
          <Plus size={16} /> {code ? "That code ran out: get a new one" : "Add a phone or computer"}
        </button>
      )}
      <button type="button" className="btn btn--ghost btn--block" onClick={onClose}>
        Done
      </button>
    </>
  );
}

function Done({ onClose }: { onClose: () => void }) {
  const summary = useAccount((s) => s.summary);
  const go = useUi((s) => s.go);
  const state = useConnection((s) => s.state);
  return (
    <div className="cloud__done">
      <span className="cloud__tick">
        <Check size={30} />
      </span>
      <p className="cloud__lead">
        {summary?.plan ? `${summary.plan.name} is active` : "Your plan is active"}
        {summary?.access_until ? ` until ${new Date(summary.access_until).toLocaleDateString()}` : ""}. Your servers are in
        the list; automatic mode picks the fastest one that works.
      </p>
      <button
        type="button"
        className="btn btn--primary btn--block"
        onClick={() => {
          onClose();
          go("home");
          if (state !== "connected") void connect();
        }}
      >
        {state === "connected" ? "Done" : "Connect now"}
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Settings: the account card                                          */
/* ------------------------------------------------------------------ */

export function CloudCard() {
  const available = useCloudAvailable();
  const a = useAccount();
  const openCloud = useUi((s) => s.openCloud);
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<"signout" | "number" | null>(null);
  const expert = useSettings((x) => x.expert);
  const isSignedIn = a.token !== null;

  // Fresh plan, devices and data whenever the card is shown
  useEffect(() => {
    if (isSignedIn) void refreshAccount().catch(() => undefined);
  }, [isSignedIn]);

  if (!available) return null;

  if (!signedIn(a)) {
    return (
      <Card title="Umbra Cloud" className="cloudcard">
        <p className="muted cloudcard__pitch">
          Servers that keep working where VPNs are blocked, kept up to date for you. No email, no password.
        </p>
        <div className="cloudcard__actions">
          <button type="button" className="btn btn--primary" onClick={() => openCloud("welcome")}>
            Get started
          </button>
          <button type="button" className="btn btn--ghost" onClick={() => openCloud("signin")}>
            Sign in
          </button>
        </div>
      </Card>
    );
  }

  const s = a.summary;
  const used = s?.data.used_bytes ?? 0;
  const limit = s?.data.limit_bytes ?? null;
  const pct = limit ? Math.min(100, (used / limit) * 100) : 0;

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try {
      await fn();
      if (ok) toast({ kind: "success", title: ok });
    } catch (e) {
      toast({ kind: "error", title: "That didn't work", body: describeError(e) });
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  };

  return (
    <Card
      title="Umbra Cloud"
      className="cloudcard"
      action={
        <button type="button" className="icon-btn" aria-label="Refresh" disabled={busy} onClick={() => void act(() => refreshAll())}>
          <RefreshCw size={16} />
        </button>
      }
    >
      <Row
        icon={<Cloud size={17} />}
        title={
          <>
            {s?.plan && s.active ? s.plan.name : "No active plan"}{" "}
            {s?.active ? <Pill tone="accent">Active</Pill> : <Pill tone="warn">Not paid</Pill>}
          </>
        }
        hint={
          s?.active && s.access_until && s.billing === "pass"
            ? passHint(s.access_until)
            : s?.active && s.access_until
            ? expert
              ? `${s.billing ? `Billed ${BILLING_LABEL[s.billing]} · ` : ""}until ${new Date(s.access_until).toLocaleDateString()}${a.serversAt ? ` · servers updated ${relativeTime(a.serversAt)}` : ""}`
              : `${s.billing ? `${s.billing === "year" ? "Yearly" : "Monthly"} · ` : ""}renews ${new Date(s.access_until).toLocaleDateString()}`
            : "Choose a plan to get your servers"
        }
      >
        {!s?.active && (
          <button type="button" className="btn btn--primary btn--sm" onClick={() => openCloud("plans")}>
            Choose a plan
          </button>
        )}
      </Row>

      {s?.active && (
        <div className="cloudcard__data">
          <div className="cloudcard__data-top">
            <span>Data this month</span>
            <span className="num">
              {formatData(used)}
              {limit ? ` of ${formatData(limit)}` : " · no limit"}
            </span>
          </div>
          {limit && (
            <div className={`cloudcard__bar ${s.data.limit_reached ? "cloudcard__bar--full" : ""}`}>
              <motion.i initial={{ width: 0 }} animate={{ width: `${pct}%` }} transition={{ duration: 0.6, ease: EASE_OUT }} />
            </div>
          )}
          <span className="faint cloudcard__reset">
            Resets on {s.data.resets_on}
            {s.data.extra_bytes ? ` · includes ${formatData(s.data.extra_bytes)} extra` : ""}
          </span>
        </div>
      )}
      {s?.active && s.outage && s.outage.down_days >= 1 ? (
        <Row
          icon={<HeartHandshake size={17} />}
          title="We made up for it"
          hint={`Umbra didn't work for you for ${formatOutage(s.outage.month_minutes)} this month, so you get ${s.outage.down_days * s.outage.free_days_per_day} free days${
            s.outage.extra_bytes_per_day
              ? ` and ${formatData(s.outage.down_days * s.outage.extra_bytes_per_day)} more data (what's left of it carries into next month)`
              : ""
          }.`}
        />
      ) : (
        s?.active &&
        s.outage &&
        s.outage.month_minutes >= 30 && (
          <p className="faint cloudcard__promise">
            Umbra didn't work for you for {formatOutage(s.outage.month_minutes)} this month. Each full day adds {s.outage.free_days_per_day} free days
            {s.outage.extra_bytes_per_day ? ` and ${formatData(s.outage.extra_bytes_per_day)} of data` : ""}.
          </p>
        )
      )}
      {a.serversError === "data_limit_reached" && <p className="cloud__error">This month's data is used up. It resets on {s?.data.resets_on}.</p>}
      {a.serversError === "network" && hasOnboarding() && (
        <Row
          icon={<DoorOpen size={17} />}
          title="Can't reach Umbra Cloud"
          hint="If your servers are blocked here, a sign-up server can fetch fresh ones."
        >
          <button
            type="button"
            className="btn btn--primary btn--sm"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                if (!(await connectForSignup())) throw new NetworkError("no sign-up server");
                await refreshAll();
              })
            }
          >
            Get fresh servers
          </button>
        </Row>
      )}

      <Row
        icon={<KeyRound size={17} />}
        title="Account number"
        hint={a.number ? (reveal ? a.number : maskAccountNumber(a.number)) : s?.owner === false ? "With whoever added this device" : "—"}
      >
        {a.number && (
          <>
            <button type="button" className="icon-btn" aria-label={reveal ? "Hide" : "Show"} onClick={() => setReveal((v) => !v)}>
              {reveal ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
            <button type="button" className="icon-btn" aria-label="Copy" onClick={() => void copy(a.number!, "Account number")}>
              <Copy size={16} />
            </button>
          </>
        )}
      </Row>

      {s && (
        <Row icon={<Users size={17} />} title="Devices" hint={`${s.devices.length} of ${s.device_limit} · family and your other devices`}>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => openCloud("family")}>
            Manage
          </button>
        </Row>
      )}

      {s && expert && (
        <div className="cloudcard__devices">
          <span className="row__title">
            Devices <span className="faint">· {s.devices.length} of {s.device_limit}</span>
          </span>
          <ul className="cloud__devices">
            {s.devices.map((d) => (
              <li key={d.id}>
                <MonitorSmartphone size={18} />
                <span>
                  <b>
                    {d.name} {d.this_device && <Pill>This device</Pill>}
                  </b>
                  <small className="faint">
                    {PLATFORM_LABEL[d.platform] ?? d.platform} · since {d.created_day}
                  </small>
                </span>
                {s.owner !== false && !d.this_device && (
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Sign ${d.name} out`}
                    disabled={busy}
                    onClick={() => void act(() => removeDevice(d.id), `${d.name} signed out`)}
                  >
                    <Trash2 size={16} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <AnimatePresence mode="wait" initial={false}>
        {confirm === null ? (
          <motion.div key="actions" className="cloudcard__actions" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            {s?.active && s.billing === "pass" ? (
              <>
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => openCloud("passes")}>
                  <Plane size={15} /> Add days
                </button>
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => openCloud("plans")}>
                  <ArrowLeftRight size={15} /> Subscribe instead
                </button>
              </>
            ) : (
              // Changing the plan charges the owner's card: not from a device added with a code
              s?.active &&
              s.owner !== false && (
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => openCloud("plans")}>
                  <ArrowLeftRight size={15} /> Change plan
                </button>
              )
            )}
            {s?.manage && (
              <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => void act(openPortal)}>
                <CreditCard size={15} /> Manage subscription
              </button>
            )}
            {expert && s?.owner !== false && (
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setConfirm("number")}>
                <KeyRound size={15} /> New number
              </button>
            )}
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setConfirm("signout")}>
              <LogOut size={15} /> Sign out
            </button>
          </motion.div>
        ) : (
          <motion.div key="confirm" className="cloudcard__confirm" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            <p className="muted">
              {confirm === "signout"
                ? "Sign this device out? Its Umbra Cloud servers leave the list; sign in again with your account number."
                : "Get a new account number? The old one stops working at once (use this if someone else saw it). Your devices stay signed in."}
            </p>
            <div className="cloudcard__actions">
              <button
                type="button"
                className={`btn btn--sm ${confirm === "signout" ? "btn--danger" : "btn--primary"}`}
                disabled={busy}
                onClick={() =>
                  void (confirm === "signout"
                    ? act(signOut, "Signed out")
                    : act(async () => {
                        await newAccountNumber();
                        setReveal(true);
                      }, "New account number: save it now"))
                }
              >
                {confirm === "signout" ? "Sign out" : "Get a new number"}
              </button>
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setConfirm(null)}>
                Cancel
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      {s?.active && expert && (
        <p className="cloud__fine faint">
          {s.manage
            ? "Manage subscription opens Paddle's page to cancel, change your card or download invoices."
            : "To cancel or change your card, use the link in your Paddle receipt email."}
        </p>
      )}
    </Card>
  );
}
