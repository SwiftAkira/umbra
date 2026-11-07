import { motion, useMotionValue, useSpring, useTransform } from "motion/react";
import { useEffect } from "react";

interface Props {
  value: number;
  format: (v: number) => string;
  className?: string;
  /** Spring stiffness – lower = lazier */
  stiffness?: number;
}

/** A number that glides to its new value instead of jumping. */
export function AnimatedValue({ value, format, className, stiffness = 120 }: Props) {
  const mv = useMotionValue(value);
  const spring = useSpring(mv, { stiffness, damping: 24, mass: 0.6 });
  const text = useTransform(spring, (v) => format(Math.max(0, v)));
  useEffect(() => {
    mv.set(Number.isFinite(value) ? value : 0);
  }, [value, mv]);
  return <motion.span className={className}>{text}</motion.span>;
}
