/**
 * "I couldn't reach this server" reports from apps: an app that failed to connect to one of its
 * servers but then got through another one says so (so its own network works, that server
 * doesn't, which from inside a censored network almost always means it's blocked).
 *
 * Kept in memory only, for an hour: which accounts reported which server, so that several
 * reports from one account count once. Nothing is written to disk but the conclusion about the
 * server ("blocked since"), never who reported it.
 */
export class BlockReports {
  private seen = new Map<string, Map<string, number>>();
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(windowMs = 3600_000, now: () => number = Date.now) {
    this.windowMs = windowMs;
    this.now = now;
  }

  /** Adds a report; returns how many different accounts reported this server within the window */
  add(serverId: string, accountId: string): number {
    const t = this.now();
    this.prune(t);
    let accounts = this.seen.get(serverId);
    if (!accounts) this.seen.set(serverId, (accounts = new Map()));
    accounts.set(accountId, t);
    return accounts.size;
  }

  forget(serverId: string): void {
    this.seen.delete(serverId);
  }

  private prune(t: number): void {
    for (const [serverId, accounts] of this.seen) {
      for (const [accountId, at] of accounts) if (t - at > this.windowMs) accounts.delete(accountId);
      if (!accounts.size) this.seen.delete(serverId);
    }
  }
}

/**
 * How many different accounts must report a server before it counts as blocked: two, so one
 * account (a flaky network, or a censor's account trying to make us burn addresses) isn't
 * enough, except in a group with a single paying account.
 */
export function reportsNeeded(payingAccountsInGroup: number): number {
  return Math.max(1, Math.min(2, payingAccountsInGroup));
}
