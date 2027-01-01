import type { BridgeResult } from '@koda/contracts/host-bridge';
import { macWakes } from './wake-mac';
import { windowsWakes } from './wake-windows';

/** Runs one fixed program with fixed arguments, never through a shell. */
export interface WakeSystem {
  platform: NodeJS.Platform;
  run(file: string, args: readonly string[]): Promise<{ code: number; stdout: string }>;
  /** `%SystemRoot%` on Windows. */
  systemRoot: string;
  /** Hands `text` over as a private file that is gone afterwards. */
  withFile<T>(text: string, use: (path: string) => Promise<T>): Promise<T>;
}

/** The wake entries of one system. `mine` lists what carries Koda's own mark and nothing else. */
export interface WakeEntries {
  method: string;
  mine(): Promise<string[]>;
  /** True when the entry exists now. */
  add(at: Date): Promise<boolean>;
  remove(entry: string): Promise<boolean>;
  /** The entry `add` makes for this time. */
  name(at: Date): string;
}

function entriesOf(system: WakeSystem): WakeEntries | undefined {
  if (system.platform === 'darwin') return macWakes(system);
  if (system.platform === 'win32') return windowsWakes(system);
  // A systemd timer that wakes the machine needs a capability no app has (R4271).
  return undefined;
}

/** The one OS wake timer Koda keeps (L01 §5.6, L18 §5.4). It carries a time and nothing else. */
export function createWakeTimers(system: WakeSystem) {
  const entries = entriesOf(system);
  let last: Promise<unknown> = Promise.resolve();
  /** One change at a time: two calls at once would each leave an entry. */
  function queued<T>(work: () => Promise<T>): Promise<T> {
    const next = last.then(work, work);
    last = next.catch(() => undefined);
    return next;
  }

  async function removeAll(except?: string): Promise<{ ok: boolean; removed: number }> {
    const result = { ok: true, removed: 0 };
    for (const entry of (await entries?.mine()) ?? []) {
      if (entry === except) continue;
      if (await entries?.remove(entry)) result.removed += 1;
      else result.ok = false;
    }
    return result;
  }

  return {
    schedule: (at: string): Promise<BridgeResult<'power.scheduleWake'>> =>
      queued(async () => {
        if (!entries) return { ok: false, method: 'none', reason: 'unsupported' };
        const { method } = entries;
        const time = new Date(at);
        // The new one first: a refusal leaves the old timer, and never none.
        if (!(await entries.add(time))) return { ok: false, method, reason: 'permission' };
        await removeAll(entries.name(time));
        return { ok: true, method };
      }),
    cancel: (): Promise<BridgeResult<'power.cancelWake'>> =>
      queued(async () => ({ ok: (await removeAll()).ok })),
    cancelAll: (): Promise<BridgeResult<'power.cancelAllWakes'>> => queued(() => removeAll()),
  };
}
