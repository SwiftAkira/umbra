/**
 * The promise: for every day Umbra doesn't work for someone (the network works, no Umbra route
 * does), two free days on their plan and two days' worth of extra data.
 *
 * Apps report the minutes per day (POST /v1/account/outage); every full 24 hours in a month is a
 * "down day".
 *   - Data: each down day adds the plan's downDayBytes to that month's limit. It's used after the
 *     plan's own data, and what's left of it carries into the next month.
 *   - Time: each down day adds 2 days. A trip pass simply ends later; a subscription's next
 *     payment moves back in Paddle without a charge for the days in between (proration
 *     "do_not_bill"), and Paddle's subscription.updated then confirms the new period. Paddle
 *     refuses this within 30 minutes of a renewal or while a payment is past due: such free days
 *     are tried again later (FreeDays.sweep).
 *
 * The minutes are the app's own word, and an app can be changed to say anything. So what a report
 * can earn is bounded:
 *   - a day's minutes never count beyond the part of that day that has passed and that the account
 *     had paid access for (creditableMinutes): nothing for tomorrow, for last month before it
 *     signed up, or 24 hours for a day that's an hour old;
 *   - at most `maxDownDays` down days a month are made up for automatically (UMBRA_PROMISE_MAX_DOWN_DAYS,
 *     5 unless set). An account that reports more is flagged to the owners, who can look into it
 *     and give it more by hand (PUT /internal/promise/:account), per account and month.
 */
import { logNotifier, type Notify } from "./monitor.ts";
import { PaddleApiError, type PaddleApi } from "./paddle-api.ts";
import type { Plan } from "./plans.ts";
import type { Store } from "./store.ts";

export const DOWN_DAY_MINUTES = 24 * 60;
export const FREE_DAYS_PER_DOWN_DAY = 2;
/** Down days a month made up for without the owners' OK, unless UMBRA_PROMISE_MAX_DOWN_DAYS says otherwise */
export const DEFAULT_MAX_DOWN_DAYS = 5;

/** "2026-11" → "2026-10" */
export function previousMonth(m: string): string {
  const [y, mo] = m.split("-").map(Number) as [number, number];
  return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, "0")}`;
}

/** Full days of reported outage in a month, before any cap */
export const reportedDownDays = (store: Store, accountId: string, month: string) => Math.floor(store.outageMinutes(accountId, month) / DOWN_DAY_MINUTES);

/** The most down days that count for this account and month: the owners' own number if they gave one */
export const downDayCap = (store: Store, accountId: string, month: string, maxDownDays: number) => store.promiseCap(accountId, month) ?? maxDownDays;

/** Down days that count (for free days and extra data): the reported ones, up to the cap */
export const downDays = (store: Store, accountId: string, month: string, maxDownDays: number = DEFAULT_MAX_DOWN_DAYS) =>
  Math.min(reportedDownDays(store, accountId, month), downDayCap(store, accountId, month, maxDownDays));

/**
 * How many minutes of outage a UTC day ("2026-11-13") can hold for an account at most: the part
 * of the day that's over by `nowSec` and during which the account had paid access.
 */
export function creditableMinutes(day: string, a: { accessSince: number | null; accessUntil: number | null }, nowSec: number): number {
  if (a.accessSince === null || a.accessUntil === null) return 0;
  const start = Date.parse(`${day}T00:00:00Z`) / 1000;
  const from = Math.max(start, a.accessSince);
  const to = Math.min(start + 86400, nowSec, a.accessUntil);
  return Math.max(0, Math.min(DOWN_DAY_MINUTES, Math.floor((to - from) / 60)));
}

/**
 * This month's data limit with the promise's extra: what this month's down days earned, plus
 * what's left of last month's (used after the plan's own data, so it's left when the month's use
 * stayed under plan + extra). Null limit: the plan has none.
 */
export function promiseData(
  store: Store,
  accountId: string,
  plan: Plan | null,
  month: string,
  maxDownDays: number = DEFAULT_MAX_DOWN_DAYS,
): { limit: number | null; extra: number; carried: number } {
  if (!plan || plan.monthlyBytes === null) return { limit: null, extra: 0, carried: 0 };
  const per = plan.downDayBytes ?? 0;
  const earned = downDays(store, accountId, month, maxDownDays) * per;
  const prev = previousMonth(month);
  const earnedBefore = downDays(store, accountId, prev, maxDownDays) * per;
  const carried = Math.max(0, Math.min(earnedBefore, plan.monthlyBytes + earnedBefore - store.usage(accountId, prev)));
  return { limit: plan.monthlyBytes + earned + carried, extra: earned + carried, carried };
}

/** Gives the free days for down days not made up for yet, once each */
export class FreeDays {
  private running = new Set<string>();
  private warned = new Set<string>();
  private store: Store;
  private paddle: PaddleApi | null;
  private notify: Notify;
  private now: () => number;
  private maxDownDays: number;

  constructor(store: Store, paddle: PaddleApi | null, o: { notify?: Notify; now?: () => number; maxDownDays?: number } = {}) {
    this.store = store;
    this.paddle = paddle;
    this.notify = o.notify ?? logNotifier;
    this.now = o.now ?? Date.now;
    this.maxDownDays = o.maxDownDays ?? DEFAULT_MAX_DOWN_DAYS;
  }

  /** For one account and these months; returns the free days given */
  async grant(accountId: string, months: string[]): Promise<number> {
    if (this.running.has(accountId)) return 0; // one at a time per account: never twice
    this.running.add(accountId);
    let given = 0;
    try {
      for (const month of months) given += await this.grantMonth(accountId, month);
    } finally {
      this.running.delete(accountId);
    }
    return given;
  }

  private async grantMonth(accountId: string, month: string): Promise<number> {
    const total = downDays(this.store, accountId, month, this.maxDownDays);
    const due = total - this.store.creditedDownDays(accountId, month);
    if (due <= 0) return 0;
    const done = () => this.store.setCreditedDownDays(accountId, month, total);
    const a = this.store.accountById(accountId);
    const nowSec = Math.floor(this.now() / 1000);
    // Nothing running to add days to (it ran out, or was canceled)
    if (!a || a.accessUntil === null || a.accessUntil <= nowSec) {
      done();
      return 0;
    }
    const days = due * FREE_DAYS_PER_DOWN_DAY;
    if (a.billing === "pass") {
      this.store.extendAccess(accountId, days * 86400);
      done();
      return days;
    }
    if (!a.paddleSubscriptionId || !this.paddle) {
      await this.notify(`🤝 Account ${accountId} is owed ${days} free days (Umbra didn't work for it): move its next payment back by hand in Paddle`).catch(() => undefined);
      done();
      return 0;
    }
    try {
      const next = await this.paddle.nextBilledAt(a.paddleSubscriptionId);
      if (next === null) {
        // Canceled at the end of its period, or paused: there's no next payment to move
        done();
        return 0;
      }
      await this.paddle.postponeBilling(a.paddleSubscriptionId, next + days * 86400);
      this.store.extendAccess(accountId, days * 86400); // Paddle's subscription.updated confirms it
      done();
      return days;
    } catch (e) {
      const key = `${accountId}:${month}`;
      const why = e instanceof PaddleApiError ? e.code : e instanceof Error ? e.message : String(e);
      console.error(`free days for ${accountId}: ${why}`);
      if (!this.warned.has(key)) {
        this.warned.add(key);
        await this.notify(`⚠️ Couldn't give account ${accountId} its ${days} free days in Paddle yet (${why}): trying again every 10 minutes`).catch(() => undefined);
      }
      return 0;
    }
  }

  /** Every account still owed free days, this month and last (retries Paddle's refusals) */
  async sweep(month: string): Promise<number> {
    const months = [previousMonth(month), month];
    let given = 0;
    for (const { accountId } of this.store.uncreditedDownDays(months, DOWN_DAY_MINUTES)) given += await this.grant(accountId, months);
    return given;
  }
}
