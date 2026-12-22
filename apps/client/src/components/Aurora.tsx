import type { EngineState } from "../lib/engine";
import "./Aurora.css";

/** Warm paper and a hint of accent light while the tunnel is up. */
export function Aurora({ state }: { state: EngineState }) {
  return <div className={`aurora aurora--${state}`} aria-hidden />;
}
