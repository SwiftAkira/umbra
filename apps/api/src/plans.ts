/**
 * The three Umbra Cloud plans, named after the eclipse, plus the trip pass: a one-off purchase
 * (no subscription) for a week, two weeks or a month, priced above the plans per day.
 */
export type PlanId = "penumbra" | "umbra" | "totality" | "trip";

export interface Plan {
  id: PlanId;
  name: string;
  /** Devices that can be signed in at once */
  devices: number;
  /** Data per calendar month (UTC), or null for fair use */
  monthlyBytes: number | null;
  /** Also gets the servers on premium routes into China */
  premium: boolean;
  /**
   * The promise: extra data for each full day Umbra didn't work for the account (two days' worth
   * of the month's data; what's left of it carries into the next month). Null where there's no
   * data limit to raise.
   */
  downDayBytes: number | null;
}

const GB = 1_000_000_000;

export const PLANS: Record<PlanId, Plan> = {
  penumbra: { id: "penumbra", name: "Penumbra", devices: 2, monthlyBytes: 30 * GB, premium: false, downDayBytes: 2 * GB },
  umbra: { id: "umbra", name: "Umbra", devices: 5, monthlyBytes: 200 * GB, premium: false, downDayBytes: 13 * GB },
  totality: { id: "totality", name: "Totality", devices: 10, monthlyBytes: null, premium: true, downDayBytes: null },
  // Trips are mostly to China: the premium routes are part of it
  trip: { id: "trip", name: "Trip pass", devices: 5, monthlyBytes: 200 * GB, premium: true, downDayBytes: 13 * GB },
};

/** Trip pass lengths that can be sold (days) */
export const PASS_DAYS = [7, 14, 30] as const;

/** Before paying, an account can sign in on a couple of devices (to pay, and to see its status) */
export const UNPAID_DEVICES = 2;

export const isPlanId = (v: unknown): v is PlanId => v === "penumbra" || v === "umbra" || v === "totality";
