import type { InboxAction, InboxItem } from '@koda/contracts/entities/inbox';
import type { MockContext } from '../handlers/types';
import { fixtureId } from '../kernel';
import { agentName } from './names';
import type { InboxRow } from './rows';

const OPEN: InboxAction = { id: 'open', labelKey: 'inbox.action.open' };

/** The page that waits for the person, for each of its runs (L23 §5.8). */
export const takenPages = (ctx: MockContext) =>
  ctx.state.computer
    .live()
    .flatMap(({ takeover, ...view }) => (takeover ? [{ ...view, takeover }] : []));

export const takeoverTitle = (
  ctx: MockContext,
  { agentId, takeover }: Pick<ReturnType<typeof takenPages>[number], 'agentId' | 'takeover'>,
): InboxItem['title'] => ({
  key: takeover.reasonKey,
  params: { agent: agentName(ctx, agentId) },
});

export const takeoverItemId = (runId: string) => fixtureId('inb', `takeover:${runId}`);

/** Items of computer use (L25 §5.2): a page that waits, and a permission that is missing. */
export function computerRows(ctx: MockContext): InboxRow[] {
  const { missing } = ctx.state.computer;
  const taken = takenPages(ctx).map((view): InboxRow => {
    const { agentId, runId, conversationId, takeover } = view;
    return {
      key: `run:${runId}`,
      item: {
        id: takeoverItemId(runId),
        kind: 'decision',
        title: takeoverTitle(ctx, view),
        body: takeover.reason ? { raw: takeover.reason } : null,
        href: `/chat/${conversationId}`,
        count: 1,
        at: takeover.requestedAt,
        read: false,
        agentId,
        runId,
        actions: [OPEN],
      },
    };
  });
  if (!missing) return taken;
  return [
    ...taken,
    {
      item: {
        id: fixtureId('inb', 'computer:permission'),
        kind: 'failed',
        title: { key: 'inbox.computer_permission' },
        body: null,
        href: '/settings/computer',
        count: missing.count,
        at: missing.at,
        read: false,
        actions: [OPEN],
      },
    },
  ];
}
