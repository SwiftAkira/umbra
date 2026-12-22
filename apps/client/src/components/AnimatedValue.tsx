import { animate, motion, useMotionValue, useTransform } from "motion/react";
import { useEffect } from "react";
import { useReducedMotion } from "../lib/media";
import { splitBytes, splitSpeed } from "../lib/format";

function useAnimatedNumber(value: number) {
  const reduced = useReducedMotion();
  const target = Number.isFinite(value) ? Math.max(0, value) : 0;
  const display = useMotionValue(target);
  // Finish within one sample, whether the change is a few bytes or many GB.
  useEffect(() => {
    if (reduced || target === 0) display.jump(target);
    else if (target !== display.get()) animate(display, target, { duration: 0.36, ease: [0.2, 0.72, 0.3, 1] });
    return () => display.stop();
  }, [target, reduced, display]);
  return display;
}

export function AnimatedValue({ value, format, className }: {
  value: number;
  format: (v: number) => string;
  className?: string;
}) {
  const text = useTransform(useAnimatedNumber(value), format);
  return <motion.span className={className}>{text}</motion.span>;
}

/** The unit must change on exactly the frame the value crosses 1024. */
export function AnimatedAmount({ value, rate = false, className = "num", unitClassName }: {
  value: number;
  rate?: boolean;
  className?: string;
  unitClassName?: string;
}) {
  const amount = useTransform(useAnimatedNumber(value), rate ? splitSpeed : splitBytes);
  const number = useTransform(amount, a => a.value);
  const unit = useTransform(amount, a => a.unit);
  return (
    <>
      <motion.span className={className}>{number}</motion.span>
      <motion.span className={unitClassName}>{unit}</motion.span>
    </>
  );
}
