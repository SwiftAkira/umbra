/**
 * Token buckets kept in memory only: addresses used for rate limiting are never written
 * anywhere and are forgotten once their bucket is full again.
 */
export class RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>();
  private readonly capacity: number;
  private readonly perMs: number;
  private readonly now: () => number;

  /** Allows `capacity` hits at once, refilling to that over `windowMs` */
  constructor(capacity: number, windowMs: number, now: () => number = Date.now) {
    this.capacity = capacity;
    this.perMs = capacity / windowMs;
    this.now = now;
  }

  /** True if key has a token left, without taking it */
  available(key: string): boolean {
    const b = this.buckets.get(key);
    return !b || b.tokens + (this.now() - b.at) * this.perMs >= 1;
  }

  /** Takes one token for key; false when it's used up */
  take(key: string): boolean {
    const t = this.now();
    const b = this.buckets.get(key);
    const tokens = b ? Math.min(this.capacity, b.tokens + (t - b.at) * this.perMs) : this.capacity;
    if (tokens < 1) {
      this.buckets.set(key, { tokens, at: t });
      return false;
    }
    this.buckets.set(key, { tokens: tokens - 1, at: t });
    if (this.buckets.size > 50_000) this.sweep(t);
    return true;
  }

  /** Forgets buckets that have refilled completely */
  private sweep(t: number): void {
    for (const [k, b] of this.buckets) {
      if (b.tokens + (t - b.at) * this.perMs >= this.capacity) this.buckets.delete(k);
    }
  }
}
