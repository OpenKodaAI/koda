import { useState } from 'react';
import type { ComputerSession } from '@/services';
import { clickTime, type PointerPress } from '../lib/click-time';
import { useScreenControl } from './use-live-sessions';

export interface AnswerGate {
  /** The agent that controls the screen now. While it does, only a click of the pointer answers. */
  screen: ComputerSession | undefined;
  /** A key or a script tried to answer. */
  blocked: boolean;
  /**
   * What goes with the answer of this press, or undefined when the press must not answer. A key of
   * a shortcut passes nothing.
   */
  press: (event?: PointerPress) => { clickAt?: number } | undefined;
}

/**
 * The rule for each button that answers an approval (L23 §5.5, §5.7): while an agent has the
 * screen, the agent can press keys too, so the person answers with the pointer and Koda checks the
 * time of the click. Decisions and forms that an agent wrote itself are not approvals.
 */
export function useAnswerGate(requestId: string | undefined, enabled = true): AnswerGate {
  const screen = useScreenControl(enabled && requestId?.startsWith('apr_') === true);
  const [blockedAt, setBlocked] = useState<string>();
  return {
    screen,
    blocked: screen !== undefined && blockedAt === screen.id,
    press: (event) => {
      const clickAt = event && clickTime(event);
      if (clickAt !== undefined) return { clickAt };
      if (!screen) return {};
      setBlocked(screen.id);
      return undefined;
    },
  };
}
