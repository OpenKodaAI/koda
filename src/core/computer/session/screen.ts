import * as z from 'zod';
import { ComputerSessionIdSchema } from '@koda/contracts/entities/computer';
import { idSchema } from '@koda/contracts/schemas/ids';
import type { ComputerActionClass } from '@koda/contracts/views';
import type { DesktopHost } from '../ports';
import type { LiveSession } from './live-session';
import type { DesktopPlatform } from './ports';

const Approvals = z.array(idSchema('apr'));
/** The panel shows the first ones. The rest is in the chat and in the inbox. */
const MAX_SHOWN = 32;

/**
 * The words of the sign for the action that runs. It is the kind of the action and nothing else: a
 * text, a key, a place or the name of a window would show on the screen what the agent works with.
 */
const ACTION_KEYS: Partial<Record<ComputerActionClass, string>> = {
  observe: 'computer.desktop.action.observe',
  pointer: 'computer.desktop.action.pointer',
  keyboard: 'computer.desktop.action.keyboard',
  system: 'computer.desktop.action.system',
};

/** A way to the screen exists: one of the system, or `uinput` when the person chose it (§5.4). */
export function canUseScreen(platform: Pick<DesktopPlatform, 'support' | 'backend'>): boolean {
  const support = platform.support();
  if (support === 'wayland-no-portal') return platform.backend() === 'uinput';
  return support !== 'unavailable';
}

/** The windows of Koda over a desktop session: the sign and the questions (L23 §5.7). */
export interface ScreenWindows {
  showSign(live: LiveSession, agentName: string): Promise<unknown>;
  /** What the agent does now. Null: nothing. */
  showAction(
    live: LiveSession,
    agentName: string,
    action: ComputerActionClass | null,
  ): Promise<unknown>;
  /** The open questions, or no panel. */
  questions(live: LiveSession): Promise<unknown>;
  hide(live: LiveSession): Promise<unknown>;
}

export function screenWindows(host: DesktopHost): ScreenWindows {
  const sessionId = ({ id }: LiveSession) => ComputerSessionIdSchema.parse(id);
  return {
    showSign: (live, agentName) =>
      host.call('computer.indicator.show', {
        sessionId: sessionId(live),
        displayId: live.row.display_id ?? '',
        agentName,
        actionKey: null,
      }),
    showAction: (live, agentName, action) =>
      host.call('computer.indicator.update', {
        sessionId: sessionId(live),
        agentName,
        actionKey: (action && ACTION_KEYS[action]) ?? null,
      }),
    async questions(live) {
      const displayId = live.row.display_id;
      const approvalIds = Approvals.parse([...live.approvals].slice(0, MAX_SHOWN));
      return approvalIds.length > 0 && displayId !== null
        ? host.call('computer.approvalPanel.show', {
            sessionId: sessionId(live),
            displayId,
            approvalIds,
          })
        : host.call('computer.approvalPanel.hide', { sessionId: sessionId(live) });
    },
    hide: (live) =>
      Promise.all([
        host.call('computer.indicator.hide', { sessionId: sessionId(live) }),
        host.call('computer.approvalPanel.hide', { sessionId: sessionId(live) }),
      ]),
  };
}
