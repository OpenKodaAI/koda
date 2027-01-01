import { parseBridgeResult } from '@koda/contracts/host-bridge';
import type { Shortcut } from '@koda/contracts/rpc/settings';
import { shortcutSpec } from '@koda/contracts/shortcuts';
import type { SettingsContext } from './context';
import { shortcutPlatform } from './shortcuts';
import { storedValue } from './values';

/**
 * The shortcuts of scope `global` (L26 §5.4): main holds the keys that the desktop app of this
 * computer has stored, or the default of its system. A paired device has shortcuts of its own.
 */
const OWNER = 'local-desktop';
const KEY = 'shortcuts.overrides';

/** Catalogue key names (`ctrl`, `alt`, `shift`, `mod`, letters) → an Electron accelerator. */
export function toAccelerator(keys: readonly string[]): string {
  const names: Record<string, string> = {
    mod: 'CommandOrControl',
    ctrl: 'Control',
    alt: 'Alt',
    shift: 'Shift',
    esc: 'Escape',
    enter: 'Enter',
  };
  return keys.map((k) => names[k] ?? k).join('+');
}

export interface ShortcutHold {
  /** The system gave Koda the keys that are set now. */
  registered(): boolean;
  /** Main gives the keys back. */
  release(): void;
}

interface Hold {
  /** What main gave to Koda. */
  accelerator?: string | undefined;
  /** The keys that this computer refused: another app holds them. Not stored. */
  taken?: string | undefined;
  changed?: (() => void) | undefined;
}

export interface GlobalShortcuts {
  /**
   * Asks main for the keys of `id` now and after each change of them, until it is released.
   * `changed` runs when `registered` has another answer because of main.
   */
  hold(id: string, changed?: () => void): ShortcutHold;
  /** Undefined when main gave the keys, was not asked, or did not answer. */
  problem(id: string): Shortcut['problem'];
}

type Context = Pick<
  SettingsContext,
  'db' | 'feed' | 'host' | 'listeners' | 'logger' | 'platform' | 'store'
>;

export function createGlobalShortcuts(ctx: Context): GlobalShortcuts {
  const holds = new Map<string, Hold>();
  let turn = Promise.resolve();

  /** The keys that are set now; undefined when the shortcut is unassigned. */
  function wanted(id: string): string | undefined {
    const stored = storedValue(KEY, ctx.store.device(OWNER, KEY));
    const overrides = (stored ?? {}) as Record<string, string[]>;
    const keys = Object.hasOwn(overrides, id)
      ? overrides[id]
      : shortcutSpec(id)?.defaultKeys[shortcutPlatform(ctx.platform)];
    return keys?.length ? toAccelerator(keys) : undefined;
  }

  const registered = (id: string, { accelerator }: Hold) =>
    accelerator !== undefined && accelerator === wanted(id);
  const problem = (id: string) => {
    const taken = holds.get(id)?.taken;
    return taken !== undefined && taken === wanted(id) ? 'taken' : undefined;
  };

  async function giveBack(id: string, hold: Hold): Promise<void> {
    const { accelerator } = hold;
    if (accelerator === undefined) return;
    if (holds.get(id) === hold && accelerator === wanted(id)) return;
    try {
      await ctx.host.call('os.globalShortcut.unregister', { accelerator, id });
      hold.accelerator = undefined;
    } catch (error) {
      // Main gives it back itself when it gets other keys for the same id.
      ctx.logger.warn('global shortcut not given back', { id, error });
    }
  }

  async function take(id: string, hold: Hold): Promise<void> {
    const accelerator = wanted(id);
    if (accelerator === undefined || accelerator === hold.accelerator) return;
    const before = problem(id);
    let taken = false;
    try {
      const method = 'os.globalShortcut.register';
      const answer = parseBridgeResult(
        'core-to-main',
        method,
        await ctx.host.call(method, { accelerator, id }),
      );
      if (answer.success && answer.data.ok) hold.accelerator = accelerator;
      taken = answer.success && !answer.data.ok;
    } catch (error) {
      // No answer says nothing about the keys.
      ctx.logger.warn('global shortcut not registered', { id, error });
    }
    hold.taken = taken ? accelerator : undefined;
    if (holds.get(id) !== hold || problem(id) === before) return;
    ctx.db.write((tx) => ctx.feed.append(tx, [{ topic: 'settings', entityId: KEY, op: 'upsert' }]));
  }

  /** One pass after the other, and the old keys first: two shortcuts may change places. */
  function apply(): void {
    turn = turn
      .then(async () => {
        const before = [...holds].map(([, hold]) => ({ hold, had: hold.accelerator }));
        for (const [id, hold] of holds) await giveBack(id, hold);
        for (const [id, hold] of holds) await take(id, hold);
        for (const { hold, had } of before) if (hold.accelerator !== had) hold.changed?.();
      })
      .catch((error: unknown) => ctx.logger.warn('global shortcuts not applied', { error }));
  }

  ctx.listeners.add((change) => {
    if (change.key === KEY && change.principal === OWNER && holds.size > 0) apply();
  });

  return {
    hold(id, changed) {
      const hold: Hold = { changed };
      holds.set(id, hold);
      apply();
      return {
        registered: () => holds.get(id) === hold && registered(id, hold),
        release() {
          if (holds.get(id) !== hold) return;
          holds.delete(id);
          turn = turn.then(() => giveBack(id, hold));
        },
      };
    },
    problem,
  };
}
