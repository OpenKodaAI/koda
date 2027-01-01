import { KodaError, type Clock } from '../../kernel';
import { browserBusy } from './errors';
import type { OpenContext } from './open-context';

/** Three browsers in the whole app (L23 §5.1). */
export const MAX_CONTEXTS = 3;

interface Slot {
  profileId: string;
  ready: Promise<OpenContext>;
  context?: OpenContext;
  /** The sessions that a person uses or decides about. */
  held: Set<string>;
  /** Actions that run now. */
  busy: number;
  usedAt: number;
  cancel: () => void;
}

/**
 * The places for browsers: one for each profile, three in all. A place closes after a time without an
 * action. A browser that no run uses makes room for another profile at once (R4523).
 */
export interface Slots {
  /**
   * The browser of the profile, or a new one. Rejects with `computer.busy`. `use` runs before
   * another caller can take the place away.
   */
  take(
    profileId: string,
    start: () => Promise<OpenContext>,
    use: (context: OpenContext) => void,
  ): Promise<OpenContext>;
  /**
   * Work on the folder of a profile without a browser. A start waits for its end. Rejects with
   * `browser.profile_in_use`.
   */
  reserve<T>(profileId: string, work: () => Promise<T>): Promise<T>;
  of(profileId: string): number;
  all(): readonly OpenContext[];
  find(contextId: string): OpenContext | undefined;
  /** An action began or ended. The time without an action starts again. */
  begin(contextId: string): () => void;
  hold(contextId: string, sessionId: string, inUse: boolean): void;
  close(contextId: string): Promise<void>;
  closeProfile(profileId: string): Promise<void>;
  closeAll(): Promise<void>;
}

export function createSlots(deps: {
  clock: Clock;
  idleMs(): number;
  /** A place became free, so a held run can start. */
  onFree(): void;
}): Slots {
  const slots = new Map<string, Slot>();
  /** A profile opens again only after its last browser ended (L23 §5.1, R4457). */
  const closing = new Map<string, Promise<void>>();
  const reserved = new Map<string, Promise<void>>();

  const byContext = (contextId: string) =>
    [...slots.values()].find(({ context }) => context?.id === contextId);

  function rest(slot: Slot) {
    slot.cancel();
    slot.usedAt = deps.clock.now();
    if (slot.busy > 0 || slot.held.size > 0) return;
    slot.cancel = deps.clock.setTimer(deps.idleMs(), () => void end(slot));
  }

  function end(slot: Slot): Promise<void> {
    if (slots.get(slot.profileId) !== slot) return closing.get(slot.profileId) ?? Promise.resolve();
    slot.cancel();
    slots.delete(slot.profileId);
    const work = slot.ready
      .then((context) => context.close())
      .catch(() => undefined)
      .then(() => {
        closing.delete(slot.profileId);
        deps.onFree();
      });
    closing.set(slot.profileId, work);
    return work;
  }

  const unused = () =>
    [...slots.values()]
      .filter((s) => s.context?.pages.runs().length === 0 && s.busy === 0 && s.held.size === 0)
      .sort((a, b) => a.usedAt - b.usedAt)[0];

  return {
    async take(profileId, start, use) {
      for (;;) {
        const known = slots.get(profileId);
        if (known) {
          const context = await known.ready;
          if (context.alive() && slots.get(profileId) === known) {
            rest(known);
            use(context);
            return context;
          }
          await end(known);
          continue;
        }
        const before = closing.get(profileId) ?? reserved.get(profileId);
        if (before) {
          await before;
          continue;
        }
        if (slots.size + closing.size < MAX_CONTEXTS) break;
        const spare = unused();
        if (!spare && closing.size === 0) throw browserBusy();
        await (spare ? end(spare) : Promise.race([...closing.values()]));
      }
      const slot: Slot = {
        profileId,
        ready: start(),
        held: new Set(),
        busy: 0,
        usedAt: deps.clock.now(),
        cancel: () => undefined,
      };
      slots.set(profileId, slot);
      try {
        const context = await slot.ready;
        // A stop during the start: the browser closes and nobody gets it.
        if (slots.get(profileId) !== slot) throw new KodaError('computer.ended');
        slot.context = context;
        context.onLost(() => void end(slot));
        rest(slot);
        use(context);
        return context;
      } catch (error) {
        if (slots.get(profileId) === slot) slots.delete(profileId);
        deps.onFree();
        throw error;
      }
    },
    async reserve(profileId, work) {
      while (reserved.has(profileId)) await reserved.get(profileId);
      if (slots.has(profileId) || closing.has(profileId))
        throw new KodaError('browser.profile_in_use');
      const result = work();
      const done = result.then(
        () => undefined,
        () => undefined,
      );
      reserved.set(
        profileId,
        done.then(() => void reserved.delete(profileId)),
      );
      return result;
    },
    of: (profileId) => (slots.has(profileId) || closing.has(profileId) ? 1 : 0),
    all: () => [...slots.values()].flatMap(({ context }) => (context ? [context] : [])),
    find: (contextId) => byContext(contextId)?.context,
    begin(contextId) {
      const slot = byContext(contextId);
      if (!slot) return () => undefined;
      slot.busy += 1;
      rest(slot);
      let over = false;
      return () => {
        if (over) return;
        over = true;
        slot.busy -= 1;
        if (slots.get(slot.profileId) === slot) rest(slot);
      };
    },
    hold(contextId, sessionId, inUse) {
      const slot = byContext(contextId);
      if (!slot) return;
      if (inUse) slot.held.add(sessionId);
      else if (!slot.held.delete(sessionId)) return;
      rest(slot);
    },
    async close(contextId) {
      const slot = byContext(contextId);
      if (slot) await end(slot);
    },
    async closeProfile(profileId) {
      const slot = slots.get(profileId);
      await (slot ? end(slot) : closing.get(profileId));
    },
    async closeAll() {
      await Promise.all([...[...slots.values()].map(end), ...closing.values()]);
    },
  };
}
