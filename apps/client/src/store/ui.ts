import { create } from "zustand";

export type Screen = "home" | "servers" | "usage" | "settings";

interface UiState {
  screen: Screen;
  addOpen: boolean;
  detailsId: string | null;
  go: (s: Screen) => void;
  openAdd: (open?: boolean) => void;
  openDetails: (id: string | null) => void;
}

export const useUi = create<UiState>()((set) => ({
  screen: "home",
  addOpen: false,
  detailsId: null,
  go: (screen) => set({ screen }),
  openAdd: (addOpen = true) => set({ addOpen }),
  openDetails: (detailsId) => set({ detailsId }),
}));
