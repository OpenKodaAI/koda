import { inBackground, asKodaError, type CancelTimer } from '../../kernel';
import type { Interests } from './interest';
import type { Notes } from './notes';
import type { EventIntakeDeps } from './ports';
import { resourceOf, type SubscriptionRow } from './rows';
import type { OtherReceivers } from './receivers';
import type { States } from './states';
import type { Subscriptions } from './subscriptions';
import type { VendorHooks } from './hooks';
import type { Leftovers } from './leftovers';

/** What changes a subscription without a delivery (L18 §4.5): time, the address and its account. */

const MINUTE = 60_000;
const UNUSED = 7 * 24 * 60 * MINUTE;

export function createUpkeep(
  deps: Pick<EventIntakeDeps, 'db' | 'clock' | 'accounts' | 'logger' | 'chats'> & {
    interests: Interests;
    states: States;
    notes: Notes;
    hooks: VendorHooks;
    subscriptions: Pick<Subscriptions, 'discard'>;
    others: OtherReceivers;
    leftovers: Pick<Leftovers, 'follow'>;
  },
) {
  const { db, clock, states, notes, hooks, interests } = deps;
  /** Calls to a vendor that are on their way, by subscription. */
  const calls = new Map<string, Promise<void>>();
  let cancel: CancelTimer | undefined;
  let open = false;

  function call(id: string, work: () => Promise<unknown>): void {
    if (calls.has(id)) return;
    const running = work()
      .then(() => undefined)
      .catch((error: unknown) =>
        deps.logger.warn('event subscription upkeep failed', { code: asKodaError(error).code }),
      )
      .finally(() => calls.delete(id));
    calls.set(id, running);
  }

  function account(row: SubscriptionRow): boolean {
    const connected = deps.accounts.get(row.account_id)?.status === 'connected';
    const lost = row.state === 'failing' && row.last_error === 'integrations.account_expired';
    if (!connected && !lost)
      db.write((tx) => states.move(tx, row, 'failing', { code: 'integrations.account_expired' }));
    if (connected && lost) db.write((tx) => states.move(tx, row, 'pending'));
    return connected;
  }

  /** The vendor keeps the address and the events it was given last. */
  function vendorCopy(row: SubscriptionRow): void {
    const base = hooks.base(row);
    const note = notes.get(row.id);
    if (base === null || note.events === undefined) return;
    const moved = note.base !== base;
    if (moved && row.state === 'verified') db.write((tx) => states.move(tx, row, 'pending'));
    const events = hooks.eventsOf(row);
    const others = used(row) && events.join('\n') !== note.events.join('\n');
    if (row.registration === 'koda' && (moved || others)) call(row.id, () => hooks.update(row));
    // Only a person can change a pasted one. It stays pending until a delivery proves it.
    else if (moved) hooks.pasted(row);
  }

  /** The other receivers follow what is wanted at once (`receivers.ts`). */
  const used = (row: SubscriptionRow) =>
    row.receiver !== 'desktop' ||
    // The install that brought it keeps it, also while it is paused.
    notes.get(row.id).installed === true ||
    deps.chats?.[row.source] !== undefined ||
    interests.of(resourceOf(row)) !== undefined;

  function age(row: SubscriptionRow): void {
    const now = clock.now();
    const note = notes.get(row.id);
    if (row.state === 'pending' && note.verifyUntil !== undefined && note.verifyUntil <= now)
      db.write((tx) =>
        states.move(tx, row, 'failing', { code: 'automation.subscription_unverified' }),
      );
    const wanted = used(row);
    if (wanted && note.unusedSince !== undefined)
      db.write((tx) => notes.patch(tx, row.id, { unusedSince: undefined }));
    if (!wanted && note.unusedSince === undefined)
      db.write((tx) => notes.patch(tx, row.id, { unusedSince: now }));
    if (!wanted && note.unusedSince !== undefined && now - note.unusedSince >= UNUSED)
      call(row.id, () => deps.subscriptions.discard(row, 'system'));
  }

  function run(): void {
    cancel?.();
    cancel = undefined;
    if (!open) return;
    const rows = states.all();
    const step = (work: () => void) => inBackground(deps.logger, 'event subscriptions', work);
    for (const row of rows)
      step(() => {
        if (account(row)) vendorCopy(row);
        age(row);
      });
    step(() => deps.others.follow(call));
    let left = true;
    step(() => (left = deps.leftovers.follow(call)));
    if (rows.length > 0 || left) cancel = clock.setTimer(MINUTE, run);
  }

  return {
    start(): void {
      open = true;
      // The Core stopped while it registered: the vendor never told the id, so nothing can use it.
      for (const row of states.all())
        if (row.registration === 'koda' && row.vendor_hook_id === null && row.state === 'pending')
          call(row.id, () => deps.subscriptions.discard(row, 'system'));
      run();
    },
    run,
    async idle(): Promise<void> {
      await Promise.all(calls.values());
    },
    async stop(): Promise<void> {
      open = false;
      cancel?.();
      cancel = undefined;
      await Promise.all(calls.values());
    },
  };
}

export type Upkeep = ReturnType<typeof createUpkeep>;
