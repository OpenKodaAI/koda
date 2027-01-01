import type { AutomationServices } from '@koda/contracts/rpc/connection-service';
import type {
  EventSubscription,
  RegisteredSubscription,
} from '@koda/contracts/entities/event-sources';
import type { Principal } from '@koda/contracts/principal';
import { asKodaError, KodaError, toIso } from '../../kernel';
import type { Interests } from './interest';
import type { Notes } from './notes';
import type { EventIntakeDeps, EventResource, SourceDefinition } from './ports';
import { resourceOf, type SubscriptionRow } from './rows';
import { VERIFY_WAIT, type States } from './states';
import { hookOf, type VendorHooks } from './hooks';
import type { Leftovers } from './leftovers';

/** `eventSubscriptions.*` (L18 §3.1, §3.2, §5.16). */

type Service = NonNullable<AutomationServices['eventSubscriptions']>;
type Id = EventSubscription['id'];

const notFound = () => new KodaError('automation.subscription_not_found');

export function createSubscriptions(
  deps: Pick<
    EventIntakeDeps,
    'db' | 'clock' | 'ids' | 'feed' | 'secrets' | 'accounts' | 'listener' | 'token' | 'chats'
  > & {
    interests: Interests;
    states: States;
    notes: Notes;
    hooks: VendorHooks;
    leftovers: Pick<Leftovers, 'add'>;
    changed(): void;
    /** Resolves after the next change of a subscription, or at `until`. */
    settled(id: string, until: number): Promise<void>;
  },
) {
  const { db, clock, states, hooks } = deps;
  const done = <T>(value: T) => ({ value, changeSeq: deps.feed.head() });
  const row = (id: string): SubscriptionRow => {
    const found = states.byId(id);
    if (!found) throw notFound();
    return found;
  };

  function view(id: string): EventSubscription {
    const stored = row(id);
    const interest = deps.interests.of(resourceOf(stored));
    return {
      id: stored.id as Id,
      source: stored.source,
      accountId: stored.account_id as EventSubscription['accountId'],
      resource: stored.resource,
      receiver: stored.receiver as EventSubscription['receiver'],
      state: stored.state,
      registration: stored.registration,
      url: hooks.urlOf(stored),
      scheme: stored.scheme,
      lastDeliveryAt: stored.last_delivery_at === null ? null : toIso(stored.last_delivery_at),
      lastError: stored.last_error as EventSubscription['lastError'],
      usedBy: {
        automationIds: (interest?.automationIds ??
          []) as EventSubscription['usedBy']['automationIds'],
        taskLinkIds: (interest?.taskLinkIds ?? []) as EventSubscription['usedBy']['taskLinkIds'],
      },
    };
  }

  function registered(
    id: string,
    webhook: Pick<NonNullable<SourceDefinition['webhook']>, 'secret'>,
  ): RegisteredSubscription {
    const stored = row(id);
    const secretId = stored.secret_ref?.slice('secret://'.length);
    const shown = stored.registration === 'manual' && webhook.secret === 'koda';
    return {
      ...view(id),
      events: hooks.eventsOf(stored),
      ...(shown && secretId !== undefined
        ? { secretId: secretId as NonNullable<RegisteredSubscription['secretId']> }
        : {}),
      needsSecret: stored.registration === 'manual' && webhook.secret === 'vendor',
    };
  }

  /** What makes a new webhook impossible, before anything is written or sent. */
  function definitionFor(resource: EventResource, registration: 'koda' | 'manual') {
    const definition: SourceDefinition | undefined = deps.interests.sourceOf(resource.source);
    const webhook = definition?.webhook;
    const account = deps.accounts.get(resource.accountId);
    if (!account || account.integrationId !== resource.source || account.status !== 'connected')
      throw new KodaError('integrations.not_connected');
    const needs = definition?.needs?.(resource.accountId);
    if (needs === 'api-credential') throw new KodaError('integrations.api_credential_required');
    const reader = definition?.adapter ?? deps.chats?.[resource.source];
    if (!reader || !webhook?.recorded || (registration === 'koda' && !webhook.koda))
      throw new KodaError('automation.unknown_event', {
        params: { source: resource.source, event: 'webhook' },
      });
    // Without a tunnel or a relay no vendor can reach this computer.
    if (hooks.base({ receiver: 'desktop', scheme: webhook.scheme }) === null)
      throw new KodaError('automation.no_reachable_address');
    return webhook;
  }

  async function discard(stored: SubscriptionRow, principal: Principal): Promise<void> {
    const hook = hookOf(stored);
    const gone = hook === null || (await hooks.remove(hook));
    db.write((tx) => {
      if (!gone) deps.leftovers.add(tx, hook);
      deps.secrets.remove(tx, stored.id, principal);
      deps.notes.drop(tx, stored.id);
      tx.conn.prepare('delete from event_subscriptions where id = ?').run(stored.id);
      tx.afterCommit(deps.changed);
    });
  }

  const reachabilityOf = (receiver: string) => {
    if (receiver !== 'desktop') return 'host';
    return deps.listener.address().reachability === 'relay' ? 'relay' : 'tunnel';
  };

  /** Registers the resource, which was checked before, and leaves nothing behind when it fails. */
  async function open(
    { source, accountId, resource }: EventResource,
    receiver: string,
    registration: 'koda' | 'manual',
    principal: Principal,
  ): Promise<string> {
    const webhook = deps.interests.sourceOf(source)?.webhook;
    if (!webhook) throw new KodaError('core.internal');
    const id = deps.ids.next('evs');
    const secretRef =
      webhook.secret === 'koda' || registration === 'koda'
        ? await deps.secrets.create(id, principal)
        : null;
    // The row is first: a vendor may post to the address before it has answered.
    db.write((tx) =>
      tx.conn
        .prepare(
          `insert into event_subscriptions
               (id, source, account_id, resource, receiver, token, secret_ref, scheme, registration,
                reachability, created_at)
             values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          source,
          accountId,
          resource,
          receiver,
          deps.token(),
          secretRef,
          webhook.scheme,
          registration,
          reachabilityOf(receiver),
          clock.now(),
        ),
    );
    // A relay lets a path through once it heard of it.
    deps.listener.announce();
    try {
      if (registration === 'koda') await hooks.register(row(id), principal);
      else hooks.pasted(row(id));
    } catch (error) {
      const stored = states.byId(id);
      if (stored) await discard(stored, principal);
      throw asKodaError(error);
    }
    deps.changed();
    return id;
  }

  const service: Required<Service> = {
    list: ({ accountId }) =>
      states
        .all()
        .filter((stored) => accountId === undefined || stored.account_id === accountId)
        .map(({ id }) => view(id)),
    async register({ source, accountId, resource, registration }, { principal }) {
      const watched = { source, accountId, resource };
      const webhook = definitionFor(watched, registration);
      const before = states.of(watched);
      if (before && before.registration === registration)
        return done(registered(before.id, webhook));
      if (before) await discard(before, principal);
      const id = await open(watched, 'desktop', registration, principal);
      return done(registered(id, webhook));
    },
    setSecret({ id, secretFormId }, { principal }) {
      const stored = row(id);
      db.write((tx) => {
        const ref = deps.secrets.claim(tx, secretFormId, id);
        tx.conn.prepare('update event_subscriptions set secret_ref = ? where id = ?').run(ref, id);
        states.move(tx, stored, 'pending', { principal });
      });
      return done(view(id));
    },
    async verify({ id }, { principal }) {
      const stored = row(id);
      if (stored.state === 'verified') return done(view(id));
      const until = clock.now() + VERIFY_WAIT;
      db.write((tx) => {
        states.move(tx, stored, 'pending', { principal });
        deps.notes.patch(tx, id, { verifyUntil: until });
      });
      deps.changed();
      while (states.byId(id)?.state === 'pending' && clock.now() < until)
        await deps.settled(id, until);
      if (row(id).state !== 'verified') throw new KodaError('automation.subscription_unverified');
      return done(view(id));
    },
    async remove({ id }, { principal }) {
      await discard(row(id), principal);
      return done({ ok: true as const });
    },
  };

  return { service, open, discard };
}

export type Subscriptions = ReturnType<typeof createSubscriptions>;
