import { AnimatePresence, motion, useDragControls, type PanInfo } from "motion/react";
import { ChevronRight, CircleAlert, CircleCheck, Info, X } from "lucide-react";
// Square flags, drawn for round crops (the 3:2 ones lose their edges in a circle)
import * as Flags from "country-flag-icons/react/1x1";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useToasts } from "../store/toast";
import "./ui.css";
import { haptic } from "../lib/haptics";
import { useMedia } from "../lib/media";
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
      initial={{ opacity: 0.5, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, delay: Math.min(delay, 0.3) * 0.3, ease: EASE_OUT }}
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
  describedBy,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
  describedBy?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      className={`toggle ${checked ? "toggle--on" : ""}`}
      onClick={() => {
        onChange(!checked);
        // Read the new preference so turning feedback on previews it, and off is silent.
        haptic(checked ? "toggleOff" : "toggleOn");
      }}
    >
      <span className="toggle__knob" />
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
  fullHeight = false,
}: {
  fullHeight?: boolean;
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
}) {
  const drag = useDragControls();
  const wide = useMedia("(min-width: 720px)");
  const heading = useId();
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
    const sheet = root.current;
    if (!sheet) return;
    const previous = document.activeElement;
    if (!sheet.contains(previous)) sheet.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      const dialogs = document.querySelectorAll(".sheet-root");
      if (sheet !== dialogs[dialogs.length - 1]) return;
      if (e.key === "Escape") closeByKey();
      if (e.key !== "Tab") return;
      const targets = Array.from(sheet.querySelectorAll<HTMLElement>(
        "button:enabled, input:enabled, textarea:enabled, select:enabled, summary, a[href], [tabindex='0']",
      )).filter(el => el.getClientRects().length);
      const first = targets[0], last = targets.at(-1);
      const current = document.activeElement;
      if (current === sheet || !sheet.contains(current) || current === (e.shiftKey ? first : last)) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (previous instanceof HTMLElement && (document.activeElement === document.body || sheet.contains(document.activeElement))) {
        previous.focus({ preventScroll: true });
      }
    };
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
        <div ref={root} className="sheet-root" tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={heading}>
          <motion.div
            className="sheet-scrim"
            transition={{ duration: .18 }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
          />
          <motion.div
            className={`sheet glass ${fullHeight ? "sheet--full" : ""}`}
            initial={wide ? { y: 12, scale: 0.97, opacity: 0 } : { y: "100%" }}
            animate={{ y: 0, scale: 1, opacity: 1 }}
            exit={wide
              ? { y: 6, scale: 0.985, opacity: 0, transition: { duration: .14 } }
              : { y: "100%", transition: { duration: .21, ease: [0.4, 0, 0.8, 0.3] } }}
            transition={wide ? { duration: .24, ease: EASE_OUT } : { type: "spring", stiffness: 470, damping: 42 }}
            drag={wide ? false : "y"}
            dragControls={drag}
            dragListener={false}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 0.6 }}
            onDragEnd={onDragEnd}
          >
            {!wide && <div className="sheet__grab" onPointerDown={(e) => drag.start(e)}><span /></div>}
            <header className="sheet__head">
              <h2 id={heading}>{title}</h2>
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
      {onClick && !children && <ChevronRight className="row__more" size={17} aria-hidden />}
      {children && <span className="row__end">{children}</span>}
    </Tag>
  );
}
