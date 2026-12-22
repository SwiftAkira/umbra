import { animate, motion, useMotionValue, useTransform } from "motion/react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { clamp01, type Field } from "../lib/dither";
import { commitsDrag, DIR, eclipseLight, OFFSET, POSITION, RADIUS, SIZE, targetPosition, travel, type EclipseView } from "../lib/eclipse";
import { useReducedMotion } from "../lib/media";
import { haptic } from "../lib/haptics";
import { useConnection } from "../store/connection";
import { DitherCanvas } from "./Dither";
import "./Eclipse.css";

export type { EclipseView } from "../lib/eclipse";

interface Props {
  view: EclipseView;
  onConnect: () => void;
  onDisconnect: () => void;
}

interface Drag {
  id: number;
  x: number;
  y: number;
  start: number;
  scale: number;
  moved: boolean;
  armed: boolean;
}

const CENTER = SIZE / 2;
const MOON = RADIUS * 1.035;
const SPRING = { type: "spring", stiffness: 190, damping: 24 } as const;

export function Eclipse({ view, onConnect, onDisconnect }: Props) {
  const reduced = useReducedMotion();
  const id = "eclipse" + useId().replace(/[^a-z0-9]/gi, "");
  const position = useMotionValue(POSITION[view]);
  const x = useTransform(position, v => DIR.x * OFFSET * (1 - v));
  const y = useTransform(position, v => DIR.y * OFFSET * (1 - v));
  const drag = useRef<Drag | null>(null);
  const [armed, setArmed] = useState(false);
  const suppressClick = useRef(false);
  const on = view === "connected" || view === "unreachable";
  const closing = on || view === "connecting";
  const disabled = view === "empty" || view === "disconnecting";
  const label = on ? "Disconnect" : view === "connecting" ? "Cancel" : view === "disconnecting" ? "Disconnecting" : "Connect";
  const tone = view === "unreachable" || view === "error" ? "--danger-rgb" : closing ? "--accent-rgb" : "--oat-rgb";

  const light = useMemo(eclipseLight, []);
  // Only a real transition into totality gets a pulse, never returning to this tab.
  const previous = useRef(view);
  const start = useRef(-Infinity);
  useLayoutEffect(() => {
    const to = targetPosition(view, previous.current, position.get());
    if (previous.current !== view) {
      start.current = performance.now() / 1000;
      previous.current = view;
    }
    if (drag.current) {
      suppressClick.current = true;
      drag.current = null;
      setArmed(false);
    }
    if (reduced) position.jump(to);
    else if (position.get() !== to) {
      if (view === "connecting") animate(position, to, { duration: 0.92, ease: [0.26, 0.84, 0.32, 1] });
      else animate(position, to, SPRING);
    }
    return () => position.stop();
  }, [view, position, reduced]);

  const field = useMemo<Field>(() => t => light(
    t, position.get(), view, reduced ? Infinity : Math.max(0, t - start.current), useConnection.getState().speed,
  ), [light, position, reduced, view]);

  const settle = () => {
    if (reduced) position.jump(POSITION[view]);
    else animate(position, POSITION[view], SPRING);
  };

  const activate = (byDrag = false) => {
    if (disabled) return;
    // A slide already clicked at the exact point where lifting would commit.
    if (!byDrag) haptic(closing ? "toggleOff" : "medium");
    if (closing) onDisconnect();
    else onConnect();
  };

  // A drag may or may not generate a click on release. Suppress only that gesture.
  // The next press can also arrive via the text label outside the button.
  useEffect(() => {
    const reset = (e: PointerEvent) => {
      if (e.isPrimary && !drag.current) suppressClick.current = false;
    };
    window.addEventListener("pointerdown", reset, true);
    return () => window.removeEventListener("pointerdown", reset, true);
  }, []);

  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (disabled || !e.isPrimary || e.button !== 0 || drag.current) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      id: e.pointerId, x: e.clientX, y: e.clientY, scale: SIZE / e.currentTarget.getBoundingClientRect().width,
      start: position.get(), moved: false, armed: false,
    };
  };

  const updateDrag = (d: Drag, e: React.PointerEvent<HTMLButtonElement>) => {
    const dx = (e.clientX - d.x) * d.scale;
    const dy = (e.clientY - d.y) * d.scale;
    if (!d.moved) {
      if (Math.hypot(dx, dy) < 7) return;
      position.stop();
      d.start = position.get();
      d.moved = true;
      suppressClick.current = true;
    }
    const next = clamp01(d.start + travel(dx, dy));
    position.set(next);
    const ready = commitsDrag(dx, dy, next, closing, d.armed);
    if (ready !== d.armed) {
      d.armed = ready;
      setArmed(ready);
      haptic(ready ? "thresholdOn" : "thresholdOff");
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (d && e.pointerId === d.id) updateDrag(d, e);
  };

  const onPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    drag.current = null;
    if (!d.moved) return; // Normal taps and keyboard/assistive clicks go through onClick.
    // A quick flick can cross the threshold between the final move and release.
    updateDrag(d, e);
    setArmed(false);
    if (d.armed) {
      activate(true);
      // A repeated validation error can leave the view unchanged, so there is
      // no state transition to return the moon to its resting position.
      if (view === "error" && useConnection.getState().state === "error") settle();
    } else settle();
  };

  const cancel = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = null;
    setArmed(false);
    suppressClick.current = true;
    settle();
  };

  return (
    <button
      type="button"
      id="connection-toggle"
      className={`eclipse eclipse--${view}`}
      data-armed={armed || undefined}
      aria-label={label}
      aria-pressed={on}
      disabled={disabled}
      onClick={e => { if (!suppressClick.current || e.detail === 0) activate(); }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
    >
      <DitherCanvas
        className="eclipse__light"
        field={field}
        watch={position}
        cell={3}
        colorVar={tone}
        alpha={view === "empty" ? 0.5 : 0.94}
        fps={reduced ? 0 : view === "connecting" || view === "disconnecting" ? 30 : on ? 20 : 10}
      />
      <svg className="eclipse__svg" viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden>
        <defs>
          <radialGradient id={id} cx="30%" cy="20%" r="80%">
            <stop stopColor="var(--char-800)" />
            <stop offset="1" stopColor="var(--char-1000)" />
          </radialGradient>
          <linearGradient id={id + "rim"} x1="0" x2=".8" y1="0" y2="1">
            <stop className="eclipse__glint" />
            <stop offset=".42" className="eclipse__edge" />
            <stop offset=".78" className="eclipse__edge" stopOpacity=".4" />
            <stop offset="1" className="eclipse__glint" />
          </linearGradient>
        </defs>
        <motion.g style={{ x, y }}>
          <circle className="eclipse__moon" cx={CENTER} cy={CENTER} r={MOON} fill={`url(#${id})`} />
          <circle className="eclipse__rim" cx={CENTER} cy={CENTER} r={MOON} fill="none" stroke={`url(#${id}rim)`} />
          {view === "connecting" && <circle className="eclipse__sweep" cx={CENTER} cy={CENTER} r={MOON} fill="none" />}
        </motion.g>
      </svg>
    </button>
  );
}
