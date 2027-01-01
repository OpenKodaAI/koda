import type { InputOf } from '../../procedures';
import type { EventSubscription } from '@koda/contracts/entities/event-sources';
import { accountsOf, sourceOf } from '../automations/catalog';
import { claimAutomationForm } from '../automations/forms';
import { refuse } from '../automations/refuse';
import type { StoredSubscription } from '../automations/state';
import { addressOf } from '../automations/view';
import { fail, fixtureId, optionalKey, result, str } from '../kernel';
import type { MockContext, MockHandlers } from './types';

/** `eventSubscriptions.*` of the mock Core (L18 §3.2, §5.16). No vendor is asked for anything. */

const find = (input: Record<string, unknown>, ctx: MockContext) =>
  ctx.state.automations.subscriptions.get(str(input, 'id')) ??
  fail('automation.subscription_not_found');

function view(ctx: MockContext, stored: StoredSubscription): EventSubscription {
  const { secret: _secret, hasSecret: _has, ...row } = stored;
  const automationIds = [...ctx.state.automations.rows.values()].flatMap(({ id, trigger }) => {
    if (trigger.kind !== 'event' || trigger.integrationId !== row.source) return [];
    if (trigger.accountId !== undefined && trigger.accountId !== row.accountId) return [];
    const watched = row.resource.slice(row.resource.indexOf(':') + 1);
    const ids = trigger.scope?.ids ?? [];
    return ids.length === 0 || ids.includes(watched) ? [id] : [];
  });
  return structuredClone({ ...row, usedBy: { automationIds, taskLinkIds: [] } });
}

function registered(ctx: MockContext, stored: StoredSubscription) {
  const manual = stored.registration === 'manual';
  return {
    ...view(ctx, stored),
    events: (sourceOf(stored.source)?.events ?? []).map(([name]) => name).sort(),
    ...(manual && stored.secret === 'koda' ? { secretId: fixtureId('sec', stored.id) } : {}),
    needsSecret: manual && stored.secret === 'vendor',
  };
}

function register(input: InputOf<'eventSubscriptions.register'>, ctx: MockContext) {
  const { source, accountId, resource, registration } = input;
  const definition = sourceOf(source);
  const account = accountsOf(ctx.state, source).find((row) => row.id === accountId);
  if (account?.status !== 'connected') fail('integrations.not_connected');
  if (definition?.ownCredential && !account.apiCredentialSet)
    fail('integrations.api_credential_required');
  const webhook = definition?.webhook;
  if (!webhook || (registration === 'koda' && !webhook.koda))
    refuse('automation.unknown_event', { source, event: 'webhook' });
  const { base, reachability } = addressOf(ctx);
  if (reachability === 'local') fail('automation.no_reachable_address');
  const { subscriptions } = ctx.state.automations;
  const before = [...subscriptions.values()].find(
    (row) => row.accountId === accountId && row.resource === resource,
  );
  if (before?.registration === registration) return registered(ctx, before);
  if (before) subscriptions.delete(before.id);
  const id = ctx.kernel.newId('evs');
  const stored: StoredSubscription = {
    id,
    source,
    accountId: account.id,
    resource,
    receiver: 'desktop',
    state: 'pending',
    registration,
    url: `${base}/events/${ctx.kernel.newId('sec').slice(4).toLowerCase()}`,
    scheme: source as StoredSubscription['scheme'],
    lastDeliveryAt: null,
    lastError: null,
    secret: webhook.secret,
    hasSecret: webhook.secret !== 'vendor' || registration === 'koda',
  };
  subscriptions.set(id, stored);
  return registered(ctx, stored);
}

const touch = (ctx: MockContext, { accountId }: { accountId: string }) =>
  ctx.kernel.change('integrations', accountId);

export const eventSubscriptionHandlers: MockHandlers = {
  'eventSubscriptions.list': (input, ctx) =>
    [...ctx.state.automations.subscriptions.values()]
      .filter((row) => input.accountId === undefined || row.accountId === input.accountId)
      .map((row) => view(ctx, row)),
  'eventSubscriptions.register': (input, ctx) => {
    const value = register(input as unknown as InputOf<'eventSubscriptions.register'>, ctx);
    return result(value, touch(ctx, value));
  },
  'eventSubscriptions.setSecret': (input, ctx) => {
    const row = find(input, ctx);
    claimAutomationForm(ctx, input.secretFormId);
    Object.assign(row, { hasSecret: true, state: 'pending' });
    return result(view(ctx, row), touch(ctx, row));
  },
  // The first signed delivery of the vendor verifies it, and the mock has no vendor.
  'eventSubscriptions.verify': (input, ctx) => {
    const row = find(input, ctx);
    if (row.state !== 'verified') fail('automation.subscription_unverified');
    return result(view(ctx, row), ctx.kernel.head);
  },
  'eventSubscriptions.remove': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'eventSubscriptions.remove', () => {
      const row = find(input, ctx);
      ctx.state.automations.subscriptions.delete(row.id);
      return result({ ok: true }, touch(ctx, row));
    }),
};
