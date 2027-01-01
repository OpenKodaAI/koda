import type { InboxAction, InboxItem, NeedsYouItem } from '@koda/contracts/entities/inbox';
import type { MockContext, MockHandler } from '../handlers/types';
import { fail, fixtureId, result, str } from '../kernel';
import { agentName } from './names';
import type { InboxRow } from './rows';

/** What a host kept and the person of the desktop has to decide about (L24b §5.19, L25 §5.13). */

const ACTION = {
  open: { id: 'open', labelKey: 'inbox.action.open' },
  apply: { id: 'apply', labelKey: 'inbox.action.apply' },
  discard: { id: 'discard', labelKey: 'inbox.action.discard' },
  runNow: { id: 'run-now', labelKey: 'inbox.action.run_now' },
} as const satisfies Record<string, InboxAction>;

export interface MockDeferred {
  hostId: `hst_${string}`;
  callId: string;
  /** The tool that the run used. A `delegate` asks "Run it now?". */
  service: string;
  agentId: `agt_${string}`;
  conversationId: `cnv_${string}`;
  detail: string;
  at: string;
  settled?: boolean;
}

export function demoDeferred(ago: (minutes: number) => string): MockDeferred[] {
  const common = {
    hostId: fixtureId('hst', 'cloud-1'),
    agentId: fixtureId('agt', 'rune'),
    conversationId: fixtureId('cnv', 's-address'),
  };
  return [
    {
      ...common,
      callId: fixtureId('stp', 'deferred-write'),
      service: 'task_update',
      detail: JSON.stringify(
        { title: 'Validate the third address line', priority: 'high' },
        null,
        2,
      ),
      at: ago(52),
    },
    {
      ...common,
      callId: fixtureId('stp', 'deferred-worker'),
      service: 'delegate',
      detail: JSON.stringify({ instruction: 'Check the address form on Safari.' }, null, 2),
      at: ago(2 * 1_440),
    },
  ];
}

const isWorker = ({ service }: MockDeferred) => service === 'delegate';
const itemId = ({ callId }: MockDeferred) => fixtureId('inb', `deferred:${callId}`);

function titleOf(ctx: MockContext, call: MockDeferred): InboxItem['title'] {
  const host = ctx.state.hosts.get(call.hostId).name;
  const agent = agentName(ctx, call.agentId);
  return isWorker(call)
    ? { key: 'inbox.deferred_worker', params: { host, agent } }
    : { key: 'inbox.deferred_needs_user', params: { host, service: call.service, agent } };
}

export function deferredRows(ctx: MockContext): InboxRow[] {
  return ctx.state.inbox.deferred.map((call): InboxRow => {
    const { hostId, callId, conversationId, settled } = call;
    const waiting = isWorker(call)
      ? [ACTION.runNow, ACTION.discard]
      : [ACTION.apply, ACTION.discard, ACTION.open];
    return {
      ...(settled ? {} : { key: `home:${callId}` }),
      item: {
        id: itemId(call),
        kind: 'decision',
        variant: isWorker(call) ? 'deferred-worker' : 'deferred-write',
        title: titleOf(ctx, call),
        body: null,
        detail: call.detail,
        href: `/chat/${conversationId}`,
        count: 1,
        at: call.at,
        read: settled === true,
        agentId: call.agentId,
        ...(settled ? {} : { deferred: { hostId, callId } }),
        actions: settled ? [ACTION.open] : waiting,
      },
    };
  });
}

export const deferredNeeds = (ctx: MockContext): NeedsYouItem[] =>
  ctx.state.inbox.deferred
    .filter(({ settled }) => !settled)
    .map((call) => ({
      key: `home:${call.callId}`,
      reason: 'deferred',
      runId: null,
      approvalId: null,
      agentId: call.agentId,
      conversationId: call.conversationId,
      taskId: null,
      inboxItemId: itemId(call),
      title: titleOf(ctx, call),
      href: `/chat/${call.conversationId}`,
      pendingSince: call.at,
      expiresAt: null,
    }));

/** `hosts.resolveDeferred`. The mock has no host to do it, so either answer only ends the question. */
export const resolveDeferred: MockHandler = (input, ctx) => {
  const [hostId, callId] = [str(input, 'hostId'), str(input, 'callId')];
  const call = ctx.state.inbox.deferred.find(
    (row) => row.hostId === hostId && row.callId === callId && !row.settled,
  );
  if (!call) return fail('host.deferred_not_found');
  call.settled = true;
  return result(
    { outcome: input.action === 'apply' ? 'applied' : 'discarded' },
    ctx.kernel.change('inbox', null, 'invalidate'),
  );
};
