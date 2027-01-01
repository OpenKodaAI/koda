import type { BridgeParams } from '@koda/contracts/host-bridge';

/** What main needs of Electron's `globalShortcut`. */
export interface ShortcutSystem {
  register(accelerator: string, fired: () => void): boolean;
  unregister(accelerator: string): void;
  isRegistered(accelerator: string): boolean;
}

/** The global shortcuts of L26 §5.4, one key combination for each id. */
export function createHotkeys(system: ShortcutSystem, fired: (id: string) => void) {
  const active = new Map<string, string>();

  function take(id: string, accelerator: string): boolean {
    try {
      return system.register(accelerator, () => fired(id)) && system.isRegistered(accelerator);
    } catch {
      // Electron throws for a combination it cannot read.
      return false;
    }
  }

  return {
    /** True only when the system gave it to Koda. The old one stays until then. */
    register({ accelerator, id }: BridgeParams<'os.globalShortcut.register'>): boolean {
      const old = active.get(id);
      if (old === accelerator && system.isRegistered(accelerator)) return true;
      if ([...active].some(([other, taken]) => other !== id && taken === accelerator)) return false;
      if (!take(id, accelerator)) return false;
      active.set(id, accelerator);
      if (old !== undefined && old !== accelerator) system.unregister(old);
      return true;
    },
    unregister({ id }: Pick<BridgeParams<'os.globalShortcut.unregister'>, 'id'>): void {
      const accelerator = active.get(id);
      if (accelerator === undefined) return;
      active.delete(id);
      system.unregister(accelerator);
    },
    clear(): void {
      for (const id of [...active.keys()]) this.unregister({ id });
    },
    /** What to show as the way to stop. */
    acceleratorOf: (id: string) => active.get(id),
  };
}
