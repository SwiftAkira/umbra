import { create } from "zustand";
import { haptic } from "../lib/haptics";

export type Screen = "home" | "servers" | "usage" | "settings";

/** Where the Umbra Cloud sheet opens: choosing, signing in, or picking a plan */
export type CloudStep = "welcome" | "signin" | "plans" | "code" | "family" | "passes";

interface UiState {
  screen: Screen;
  addOpen: boolean;
  detailsId: string | null;
  cloud: CloudStep | null;
  go: (s: Screen) => void;
  openCloud: (step: CloudStep | null) => void;
  openAdd: (open?: boolean) => void;
  openDetails: (id: string | null) => void;
}

export const useUi = create<UiState>()((set) => ({
  screen: "home",
  addOpen: false,
  detailsId: null,
  cloud: null,
  openCloud: (cloud) => set({ cloud }),
  go: (screen) =>
    set((s) => {
      if (s.screen !== screen) haptic("selection");
      return { screen };
    }),
  openAdd: (addOpen = true) => set({ addOpen }),
  openDetails: (detailsId) => set({ detailsId }),
}));
