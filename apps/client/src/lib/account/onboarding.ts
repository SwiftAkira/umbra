/**
 * Sign-up servers ("onboarding servers", docs/fleet.md): built into each build, they only reach
 * the account API, the checkout and Paddle. When Umbra Cloud can't be reached directly (inside a
 * network that blocks it) the app connects through one of them to sign up, pay or fetch fresh
 * servers, then switches to the customer's own servers.
 *
 * Their links come from the build (VITE_UMBRA_ONBOARDING: share links separated by whitespace);
 * a censor can find them in the app, so they're cheap, replaceable and useless for anything else.
 */
import { parseShareLinks, type ProxyProfile } from "@umbra/xray-config";

export const ONBOARDING_LINKS: string = import.meta.env.VITE_UMBRA_ONBOARDING ?? "";

export interface OnboardingServer {
  id: string;
  profile: ProxyProfile;
  link: string;
  addedAt: number;
}

/** Fresher sign-up links from a backup list, when there is one (set by the account store) */
let runtimeLinks: string[] = [];
export function setSignupLinks(links: string[]): void {
  runtimeLinks = links;
}

export function onboardingServers(text: string = runtimeLinks.length ? runtimeLinks.join(" ") : ONBOARDING_LINKS): OnboardingServer[] {
  const { profiles } = parseShareLinks(text.split(/\s+/).filter(Boolean).join("\n"));
  return profiles.map((p, i) => ({ id: `onboarding-${i}`, profile: p.profile, link: p.link, addedAt: 0 }));
}

export const hasOnboarding = (): boolean => onboardingServers().length > 0;
