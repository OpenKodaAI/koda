import type { WriteTx } from '../../db';
import type { InboxResolver } from '../ports';
import type { ConsumedEvent, ENDED_EVENTS } from './events';

type EndedEvent = Extract<ConsumedEvent, { name: (typeof ENDED_EVENTS)[number] }>;

function pageOf({ name, payload }: EndedEvent): string {
  switch (name) {
    case 'conversation.deleted':
      return `/chat/${payload.conversationId}`;
    case 'agent.deleted':
      return `/agents/${payload.agentId}`;
    case 'automation.deleted':
      return `/automations/${payload.automationId}`;
    case 'repo.removed':
      return `/code/${payload.repoId}`;
  }
}

/** An item is about a page (L25 §5.6). When the page is gone there is nothing left to look at. */
export function closePage(inbox: InboxResolver, event: EndedEvent, tx: WriteTx): void {
  inbox.resolve({ page: pageOf(event) }, 'closed', tx);
  // A routine has no page of its own: its items open its agent.
  if (event.name !== 'automation.deleted') return;
  for (const about of ['automation', 'automation-result', 'routine-written'])
    inbox.resolve({ coalesceKey: `${about}:${event.payload.automationId}` }, 'closed', tx);
}
