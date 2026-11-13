/** The three Umbra Cloud plans, named after the eclipse */
export type PlanId = "penumbra" | "umbra" | "totality";

export interface Plan {
  id: PlanId;
  name: string;
  /** Devices that can be signed in at once */
  devices: number;
  /** Data per calendar month (UTC), or null for fair use */
  monthlyBytes: number | null;
  /** Also gets the servers on premium routes into China */
  premium: boolean;
}

const GB = 1_000_000_000;

export const PLANS: Record<PlanId, Plan> = {
  penumbra: { id: "penumbra", name: "Penumbra", devices: 2, monthlyBytes: 30 * GB, premium: false },
  umbra: { id: "umbra", name: "Umbra", devices: 5, monthlyBytes: 200 * GB, premium: false },
  totality: { id: "totality", name: "Totality", devices: 10, monthlyBytes: null, premium: true },
};

/** Before paying, an account can sign in on a couple of devices (to pay, and to see its status) */
export const UNPAID_DEVICES = 2;

export const isPlanId = (v: unknown): v is PlanId => v === "penumbra" || v === "umbra" || v === "totality";
