/**
 * The plans as the app shows them. Paddle charges what's set up there; these prices are for
 * display and must match it (docs/progress.md, "Plans"). Devices and data limits must match
 * apps/api/src/plans.ts (a test checks).
 */
import type { Billing, PlanId } from "./api";

export interface PlanInfo {
  id: PlanId;
  name: string;
  tagline: string;
  devices: number;
  /** Bytes per month, or null for unlimited (fair use) */
  monthlyBytes: number | null;
  perks: string[];
  price: Record<Billing, number>;
  featured?: boolean;
}

const GB = 1_000_000_000;

export const PLANS: PlanInfo[] = [
  {
    id: "penumbra",
    name: "Penumbra",
    tagline: "Messages, browsing and maps",
    devices: 2,
    monthlyBytes: 30 * GB,
    perks: ["30 GB a month", "2 devices", "Shared servers"],
    price: { month: 4.99, year: 39.99 },
  },
  {
    id: "umbra",
    name: "Umbra",
    tagline: "Everyday use, video included",
    devices: 5,
    monthlyBytes: 200 * GB,
    perks: ["200 GB a month", "5 devices", "Full-speed servers"],
    price: { month: 9.99, year: 69.99 },
    featured: true,
  },
  {
    id: "totality",
    name: "Totality",
    tagline: "Heavy use, the fastest routes into China",
    devices: 10,
    monthlyBytes: null,
    perks: ["No data limit (fair use)", "10 devices", "Premium routes into China"],
    price: { month: 19.99, year: 149.99 },
  },
];

/**
 * Trip passes: one payment, no subscription, for one trip. Priced above the plans per day (the
 * plans are the better deal for anyone who travels often). Must match the one-off prices in
 * Paddle and the website's checkout page (a test checks the latter).
 */
export interface PassInfo {
  days: 7 | 14 | 30;
  name: string;
  price: number;
}
export const PASSES: PassInfo[] = [
  { days: 7, name: "1 week", price: 7.99 },
  { days: 14, name: "2 weeks", price: 11.99 },
  { days: 30, name: "1 month", price: 19.99 },
];
export const PASS_PERKS = ["Premium routes into China", "5 devices", "200 GB a month"];

export const euro = (n: number) => `€${n.toFixed(2)}`;

/** Data the way the plans count it (1 GB = 1,000,000,000 bytes, as the account API does) */
export function formatData(bytes: number): string {
  if (bytes < 1e9) return `${Math.round(bytes / 1e6)} MB`;
  const gb = bytes / 1e9;
  return `${gb < 10 ? gb.toFixed(1) : Math.round(gb)} GB`;
}

/** "Save 33%" for a year compared to twelve months */
export function yearlySaving(p: PlanInfo): number {
  return Math.round((1 - p.price.year / (p.price.month * 12)) * 100);
}
