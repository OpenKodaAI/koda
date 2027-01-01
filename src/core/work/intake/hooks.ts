import type { Principal } from '@koda/contracts/principal';
import type { WipeStepResult } from '@koda/contracts';
import { asKodaError, KodaError } from '../../kernel';
import type { Interests } from './interest';
import type { Notes } from './notes';
import type { States } from './states';
import type { EventIntakeDeps, EventResource } from './ports';
import { resourceKey, resourceOf, type SubscriptionRow } from './rows';

/** The webhooks at the vendor that belong to our subscriptions (L18 §5.16). */

/** One webhook that Koda made. `id` is the subscription it was made for. */
export interface VendorHook extends EventResource {
  id: string;
  hookId: string;
}
export const hookOf = (row: SubscriptionRow): VendorHook | null =>
  row.registration === 'koda' && row.vendor_hook_id !== null
    ? { id: row.id, ...resourceOf(row), hookId: row.vendor_hook_id }
    : null;

/**
 * A relay brings a vendor the status and no body, and no GET (L24 §5.8.1). Slack and Meta test an
 * address with a question that has to be answered, so they need a tunnel (R4895).
 */
const WANTS_AN_ANSWER: ReadonlySet<string> = new Set(['slack', 'whatsapp']);

const CALL_MS = 30_000;
/** Delete everything waits this long for each hook. */
const WIPE_MS = 5_000;

export function createHooksAtVendor(
  deps: Pick<EventIntakeDeps, 'db' | 'clock' | 'secrets' | 'listener' | 'logger' | 'receivers'> & {
    interests: Interests;
    notes: Notes;
    states: Pick<States, 'all'>;
  },
) {
  const { db, clock, interests, notes, states } = deps;
  const adapterOf = (row: SubscriptionRow) => interests.sourceOf(row.source)?.adapter;

  /** The public address for this scheme, or null while its vendor cannot reach this computer. */
  function base({ receiver, scheme }: Pick<SubscriptionRow, 'receiver' | 'scheme'>): string | null {
    if (receiver !== 'desktop') return deps.receivers?.base(receiver) ?? null;
    const { base: address, reachability } = deps.listener.address();
    if (reachability === 'local') return null;
    return reachability === 'relay' && WANTS_AN_ANSWER.has(scheme) ? null : address;
  }
  const urlOf = (row: SubscriptionRow) => {
    const address = base(row);
    return address === null ? null : `${address}/events/${row.token}`;
  };

  /** Rejects at the time limit too when the adapter does not watch the signal. */
  async function limited<T>(ms: number, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const abort = new AbortController();
    let cancel = () => {};
    const late = new Promise<never>((_resolve, reject) => {
      cancel = clock.setTimer(ms, () => {
        abort.abort();
        reject(new KodaError('net.timeout'));
      });
    });
    try {
      return await Promise.race([call(abort.signal), late]);
    } finally {
      cancel();
    }
  }

  /** What the triggers and links need, or all of the source while nothing is saved yet. */
  function eventsFor(resource: EventResource): string[] {
    const wanted = interests.of(resource)?.events;
    if (wanted && wanted.size > 0) return [...wanted].sort();
    return (interests.sourceOf(resource.source)?.events ?? []).map(({ name }) => name).sort();
  }

  const eventsOf = (row: SubscriptionRow): string[] =>
    row.receiver === 'desktop'
      ? eventsFor(resourceOf(row))
      : (deps.receivers?.wanted() ?? [])
          .filter(
            (one) =>
              one.receiver === row.receiver && resourceKey(one) === resourceKey(resourceOf(row)),
          )
          .flatMap(({ events }) => events)
          .filter((name, i, all) => all.indexOf(name) === i)
          .sort();

  function request(row: SubscriptionRow) {
    const url = urlOf(row);
    if (url === null) throw new KodaError('automation.no_reachable_address');
    if (row.secret_ref === null) throw new KodaError('secret.not_found');
    return { url, secretRef: row.secret_ref, events: eventsOf(row) };
  }

  const remember = (row: SubscriptionRow, events: string[]) => {
    const address = base(row);
    db.write((tx) => {
      notes.patch(tx, row.id, { events, base: address === null ? undefined : address });
      if (row.receiver === 'desktop' && address !== null)
        tx.conn
          .prepare('update event_subscriptions set reachability = ? where id = ?')
          .run(deps.listener.address().reachability, row.id);
    });
  };

  /** False when the vendor did not confirm it. */
  async function remove(
    { source, accountId, resource, hookId }: VendorHook,
    ms = CALL_MS,
  ): Promise<boolean> {
    const adapter = interests.sourceOf(source)?.adapter;
    if (!adapter?.removeHook) return false;
    const at = { source, accountId, resource };
    try {
      await limited(ms, (signal) => adapter.removeHook?.(at, hookId, signal) ?? Promise.resolve());
      return true;
    } catch (error) {
      deps.logger.warn('vendor webhook was not removed', { source, code: asKodaError(error).code });
      return false;
    }
  }

  return {
    base,
    urlOf,
    /** The tokens of this computer that a relay may bring. */
    relayed: () =>
      states
        .all()
        .filter(({ receiver, scheme }) => receiver === 'desktop' && !WANTS_AN_ANSWER.has(scheme))
        .map(({ token }) => token),
    eventsOf,
    remove,
    pasted: (row: SubscriptionRow) => remember(row, eventsOf(row)),
    async register(row: SubscriptionRow, principal: Principal): Promise<void> {
      const adapter = adapterOf(row);
      const hook = request(row);
      const made = await limited(CALL_MS, (signal) => {
        if (!adapter?.registerHook) throw new KodaError('integrations.scope_missing');
        return adapter.registerHook(resourceOf(row), hook, signal);
      });
      // Some vendors choose the secret themselves and tell it once.
      const ref =
        made.secret === undefined ? null : await deps.secrets.store(row.id, made.secret, principal);
      db.write((tx) =>
        tx.conn
          .prepare(
            `update event_subscriptions
                set vendor_hook_id = ?, secret_ref = coalesce(?, secret_ref) where id = ?`,
          )
          .run(made.vendorHookId, ref, row.id),
      );
      remember(row, hook.events);
    },
    /** After a change of the address or of the events. False when the vendor still has the old one. */
    async update(row: SubscriptionRow): Promise<boolean> {
      const adapter = adapterOf(row);
      const { vendor_hook_id: vendorHookId } = row;
      if (!adapter?.updateHook || vendorHookId === null || base(row) === null) return false;
      const hook = request(row);
      try {
        await limited(
          CALL_MS,
          (signal) =>
            adapter.updateHook?.(resourceOf(row), { ...hook, vendorHookId }, signal) ??
            Promise.resolve(),
        );
      } catch (error) {
        deps.logger.warn('vendor webhook was not updated', {
          source: row.source,
          code: asKodaError(error).code,
        });
        return false;
      }
      remember(row, hook.events);
      return true;
    },
    /** Every hook at once, before the grants go (L02 §5.11 step 2). */
    wipe(
      rows: readonly SubscriptionRow[],
      leftovers: readonly VendorHook[],
    ): Promise<WipeStepResult[]> {
      const every = [
        ...rows.map((row) => ({ id: row.id, source: row.source, hook: hookOf(row) })),
        ...leftovers.map((hook) => ({ id: hook.id, source: hook.source, hook })),
      ];
      return Promise.all(
        every.map(async ({ id, source, hook }): Promise<WipeStepResult> => {
          const about = { step: 'revoke', target: `hook:${id}`, integrationId: source };
          // Not ours to delete, or the vendor did not confirm: a person looks at the vendor.
          const gone = hook !== null && (await remove(hook, WIPE_MS));
          return gone
            ? { ...about, ok: true }
            : { ...about, ok: false, errorKey: 'storage.wipe.hook_left' };
        }),
      );
    },
  };
}

export type VendorHooks = ReturnType<typeof createHooksAtVendor>;
