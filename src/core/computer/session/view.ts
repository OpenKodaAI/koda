import type { ComputerSessionView } from '@koda/contracts/entities/computer';
import type { LiveSession } from './live-session';
import type { SessionDeps } from './ports';
import { toView } from './rows';

/**
 * A session with the page that its run has in front (L23 §9). While the person has the page its
 * address is theirs: a sign-in puts codes into it. The request of the take-over names the page.
 */
export function viewOf(deps: Pick<SessionDeps, 'browser'>, live: LiveSession): ComputerSessionView {
  const view = toView(live.row);
  if (live.kind !== 'browser' || ['taken_over', 'ended'].includes(live.row.state)) return view;
  const url = deps.browser.address(live.actor.runId);
  return url ? { ...view, url } : view;
}
