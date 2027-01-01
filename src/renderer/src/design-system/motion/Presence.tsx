import { AnimatePresence } from 'motion/react';
import type { ReactNode } from 'react';

export interface PresenceProps {
  children?: ReactNode;
  /** Animate children present on first render. Default false. */
  initial?: boolean;
  /** `wait` finishes the exit before the next child enters. */
  mode?: 'sync' | 'wait' | 'popLayout';
  onExitComplete?: () => void;
}

/** Thin AnimatePresence wrapper with Koda's defaults (no initial animation). */
export function Presence({
  children,
  initial = false,
  mode = 'sync',
  onExitComplete,
}: PresenceProps) {
  return (
    <AnimatePresence initial={initial} mode={mode} onExitComplete={onExitComplete}>
      {children}
    </AnimatePresence>
  );
}
