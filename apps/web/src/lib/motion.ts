import type { Transition, Variants } from 'framer-motion';

export const RADEMA_EASE = [0.16, 1, 0.3, 1] as const;

export const DRAWER_SPRING: Transition = {
  type: 'spring',
  stiffness: 380,
  damping: 36,
  mass: 0.9,
};

export const NAV_PILL_SPRING: Transition = {
  type: 'spring',
  stiffness: 440,
  damping: 36,
  mass: 0.85,
};

export const VIEW_TRANSITION: Transition = {
  duration: 0.22,
  ease: RADEMA_EASE,
};

export const PANEL_CONTAINER_VARIANTS: Variants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: {
      staggerChildren: 0.035,
      delayChildren: 0,
    },
  },
};

export const PANEL_VARIANTS: Variants = {
  hidden: {
    opacity: 0,
    y: 6,
  },
  visible: {
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.28,
      ease: RADEMA_EASE,
    },
  },
};

export const VIEW_VARIANTS: Variants = {
  initial: {
    opacity: 0,
    y: 6,
  },
  animate: {
    opacity: 1,
    y: 0,
    transition: VIEW_TRANSITION,
  },
  exit: {
    opacity: 0,
    y: -4,
    transition: {
      duration: 0.16,
      ease: RADEMA_EASE,
    },
  },
};

export const ROW_VARIANTS: Variants = {
  hidden: {
    opacity: 0,
    y: 4,
  },
  visible: (index: number) => ({
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.24,
      delay: Math.min(index, 14) * 0.024,
      ease: RADEMA_EASE,
    },
  }),
};
