import type { Approval } from '@koda/contracts/entities/approval';
import type { InboxItem } from '@koda/contracts/entities/inbox';
import { inboxItems } from '../../../mocks/inbox';
import { fixtureId } from '../kernel';
import { coreHref } from '../work/seed';

type Fixture = (typeof inboxItems)[number];

export type DecisionText = Pick<InboxItem, 'title' | 'body' | 'href'> &
  Partial<Pick<InboxItem, 'detail' | 'source'>>;

/** The tool behind each decision of the demo. */
const TOOLS: Record<string, string | undefined> = {
  'in-4': 'code_merge',
  'in-7': 'shell',
  'in-9': 'publish',
};

const href = (path: string) =>
  coreHref(path).replace(
    /^\/tasks\/(.+)$/,
    (_, slug: string) => `/tasks/${fixtureId('tsk', slug)}`,
  );

const text = (item: Fixture): DecisionText => ({
  title: { raw: item.title },
  body: { raw: item.body },
  href: href(item.href),
  ...(item.detail ? { detail: item.detail } : {}),
  ...(item.source ? { source: item.source } : {}),
});

function approval(item: Fixture): Approval {
  const slug = /^\/chat\/(.+)$/.exec(item.href)?.[1];
  return {
    id: fixtureId('apr', item.id),
    kind: 'tool',
    state: 'pending',
    answerableBy: 'any',
    blocking: false,
    runId: null,
    sessionId: null,
    conversationId: slug ? fixtureId('cnv', slug) : null,
    messageId: null,
    stepId: null,
    agentId: item.agentId ? fixtureId('agt', item.agentId) : null,
    toolName: TOOLS[item.id] ?? null,
    classes: ['publish'],
    reasonCodes: [],
    target: null,
    details: { rows: [], external: false, global: false },
    options: ['allow-once', 'deny'],
    alwaysOffered: false,
    proposedRule: null,
    unattended: false,
    requestedAt: item.at,
    expiresAt: null,
    answeredAt: null,
    answeredBy: null,
    answer: null,
    resolutionReason: null,
    ruleId: null,
  };
}

/** Everything that happened while the person of the demo was away, as the Core tells it. */
export function demoInbox() {
  const decisions = inboxItems.filter((item) => item.kind === 'decision');
  const items = inboxItems
    .filter((item) => item.kind !== 'decision')
    .map((item): InboxItem => ({
      ...text(item),
      id: fixtureId('inb', item.id),
      kind: item.kind,
      count: 1,
      at: item.at,
      read: item.read,
      ...(item.agentId ? { agentId: fixtureId('agt', item.agentId) } : {}),
      actions: [{ id: 'open', labelKey: 'inbox.action.open' }],
    }));
  return {
    items,
    approvals: decisions.map(approval),
    texts: new Map(decisions.map((item) => [fixtureId('apr', item.id) as string, text(item)])),
  };
}
