import { AnimatePresence, motion, useDragControls, type PanInfo } from "motion/react";
import { CircleAlert, CircleCheck, Info, X } from "lucide-react";
// Square flags, drawn for round crops (the 3:2 ones lose their edges in a circle)
import * as Flags from "country-flag-icons/react/1x1";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useToasts } from "../store/toast";
import "./ui.css";
import { haptic } from "../lib/haptics";
import { closeOnBack } from "../lib/back";

export const SPRING = { type: "spring", stiffness: 420, damping: 34 } as const;
export const EASE_OUT = [0.22, 1, 0.36, 1] as const;

/* ------------------------------------------------------------------ */

export function Card({
  children,
  className = "",
  title,
  action,
  delay = 0,
}: {
  children: ReactNode;
  className?: string;
  title?: ReactNode;
  action?: ReactNode;
  delay?: number;
}) {
  return (
    <motion.section
      className={`card glass ${className}`}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, delay: Math.min(delay, 0.3) * 0.35, ease: EASE_OUT }}
    >
      {(title || action) && (
        <header className="card__head">
          {title && <h3 className="card__title">{title}</h3>}
          {action}
        </header>
      )}
      {children}
    </motion.section>
  );
}

/* ------------------------------------------------------------------ */

export function Toggle({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`toggle ${checked ? "toggle--on" : ""}`}
      onClick={() => {
        haptic("light");
        onChange(!checked);
      }}
    >
      <motion.span className="toggle__knob" layout transition={SPRING} />
    </button>
  );
}

/* ------------------------------------------------------------------ */

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  size = "md",
}: {
  value: T;
  options: { value: T; label: ReactNode; disabled?: boolean }[];
  onChange: (v: T) => void;
  size?: "sm" | "md";
}) {
  const id = useId();
  return (
    <div className={`seg seg--${size}`} role="tablist">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={o.value === value}
          disabled={o.disabled}
          className={`seg__opt ${o.value === value ? "seg__opt--on" : ""}`}
          onClick={() => {
            if (o.value !== value) haptic("selection");
            onChange(o.value);
          }}
        >
          {o.value === value && <motion.span layoutId={`seg-${id}`} className="seg__pill" transition={SPRING} />}
          <span className="seg__label">{o.label}</span>
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */

/** Bottom sheet on phones, centred dialog on wide screens. Drag down to dismiss. */
export function Sheet({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
}) {
  const drag = useDragControls();
  const root = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  // Escape and Android's Back (lib/back.ts) close it without a tap, so the field being edited is
  // blurred first: what its onBlur saves (a server's new name, for one) isn't lost
  const closeByKey = () => {
    const el = document.activeElement;
    if (el instanceof HTMLElement && root.current?.contains(el)) el.blur();
    close.current();
  };
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeByKey();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  useEffect(() => (open ? closeOnBack(closeByKey) : undefined), [open]);

  const onDragEnd = (_: unknown, info: PanInfo) => {
    if (info.offset.y > 120 || info.velocity.y > 600) onClose();
  };

  // Drawn at the end of the page: inside a glass card (backdrop-filter), a fixed element is
  // positioned within the card instead of over the screen
  return createPortal(
    <AnimatePresence>
      {open && (
        <div ref={root} className="sheet-root" role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : undefined}>
          <motion.div
            className="sheet-scrim"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
          />
          <motion.div
            className="sheet glass"
            initial={{ y: "100%", opacity: 0.6 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: "100%", opacity: 0.6 }}
            transition={{ type: "spring", stiffness: 380, damping: 38 }}
            drag="y"
            dragControls={drag}
            dragListener={false}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 0.6 }}
            onDragEnd={onDragEnd}
          >
            <div className="sheet__grab" onPointerDown={(e) => drag.start(e)}>
              <span />
            </div>
            <header className="sheet__head">
              <h2>{title}</h2>
              <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
                <X size={18} />
              </button>
            </header>
            <div className="sheet__body">{children}</div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

/* ------------------------------------------------------------------ */

export function Toasts() {
  const { toasts, dismiss } = useToasts();
  return (
    <div className="toasts" aria-live="polite">
      <AnimatePresence initial={false}>
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            layout
            className={`toast glass toast--${t.kind}`}
            initial={{ opacity: 0, y: -24, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, scale: 0.94, transition: { duration: 0.18 } }}
            transition={SPRING}
            onClick={() => dismiss(t.id)}
          >
            <span className="toast__icon">
              {t.kind === "error" ? <CircleAlert size={18} /> : t.kind === "success" ? <CircleCheck size={18} /> : <Info size={18} />}
            </span>
            <div>
              <div className="toast__title">{t.title}</div>
              {t.body && <div className="toast__body">{t.body}</div>}
            </div>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

/* ------------------------------------------------------------------ */

const FLAG_MAP = Flags as unknown as Record<string, (p: { title?: string; className?: string }) => ReactNode>;

export function Flag({ code, size = 22 }: { code?: string | null; size?: number }) {
  const C = code ? FLAG_MAP[code.toUpperCase()] : undefined;
  return (
    <span className="flag" style={{ width: size, height: size }}>
      {C ? <C title={code ?? undefined} className="flag__svg" /> : <span className="flag__none" />}
    </span>
  );
}

/* ------------------------------------------------------------------ */

export function Pill({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "accent" | "warn" | "danger" }) {
  return <span className={`pill pill--${tone}`}>{children}</span>;
}

export function Row({
  icon,
  title,
  hint,
  children,
  onClick,
}: {
  icon?: ReactNode;
  title: ReactNode;
  hint?: ReactNode;
  children?: ReactNode;
  onClick?: () => void;
}) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag className={`row ${onClick ? "row--btn" : ""}`} onClick={onClick} type={onClick ? "button" : undefined}>
      {icon && <span className="row__icon">{icon}</span>}
      <span className="row__text">
        <span className="row__title">{title}</span>
        {hint && <span className="row__hint">{hint}</span>}
      </span>
      {children && <span className="row__end">{children}</span>}
    </Tag>
  );
}
