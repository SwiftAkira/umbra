import { useMemo, useSyncExternalStore } from "react";

/** Follow changes while the app stays open, including rotation and OS motion settings. */
export function useMedia(query: string) {
  const media = useMemo(() => {
    const list = window.matchMedia(query);
    return {
      matches: () => list.matches,
      subscribe: (notify: () => void) => {
        list.addEventListener("change", notify);
        return () => list.removeEventListener("change", notify);
      },
    };
  }, [query]);
  return useSyncExternalStore(media.subscribe, media.matches);
}

const reducedMotion = "(prefers-reduced-motion: reduce)";
export const useReducedMotion = () => useMedia(reducedMotion);
export const scrollBehavior = (): ScrollBehavior => matchMedia(reducedMotion).matches ? "auto" : "smooth";
