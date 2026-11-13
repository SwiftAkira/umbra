/**
 * Whether Umbra Cloud says censors are stricter than usual right now (see lib/account/crackdown).
 * Its own small store, so the connection can read it without depending on the account store.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Crackdown } from "../lib/account/crackdown";

interface CrackdownState {
  crackdown: Crackdown | null;
}

export const useCrackdown = create<CrackdownState>()(
  persist((): CrackdownState => ({ crackdown: null }), { name: "umbra.crackdown", version: 1 }),
);

export const setCrackdown = (crackdown: Crackdown | null) => useCrackdown.setState({ crackdown });
