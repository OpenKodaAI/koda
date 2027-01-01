import { KodaError } from '@koda/contracts/errors';
import type { UpdateRecovery, UpdateState } from '@koda/contracts/views/release';
import { fail, type MockKernel } from '../kernel';

/** `?update=`: where the mock's updater starts, so that each screen of it can be seen. */
export const UPDATE_STARTS = [
  ...(['up-to-date', 'available', 'notify', 'ready', 'error', 'stale', 'rolled-back'] as const),
] as const;
export type MockUpdateStart = (typeof UPDATE_STARTS)[number];

const VERSION = '9.9.9';
const PAGE = 'https://example.com/koda/releases/v9.9.9';
const STEP_MS = 250;
const STEP_PCT = 10;
const offer = { version: VERSION, notesUrl: PAGE, pageUrl: PAGE } as const;
const sizeBytes = 196_018_991;

/**
 * The updater of a browser: a build of the source, so it is off (AGENTS.md rule 12). A start makes it
 * a package that finds, fetches and installs a version that is not there.
 */
export class MockUpdates {
  private state: UpdateState = { state: 'off', reason: 'dev-build' };
  private start: MockUpdateStart | undefined;
  private readonly watchers = new Set<(state: UpdateState) => void>();
  recovery: UpdateRecovery | null = null;

  constructor(private readonly kernel: MockKernel) {}

  get current(): UpdateState {
    return this.state;
  }

  set(state: UpdateState): void {
    this.state = state;
    for (const watcher of this.watchers) watcher(state);
  }

  watch(watcher: (state: UpdateState) => void): () => void {
    this.watchers.add(watcher);
    return () => void this.watchers.delete(watcher);
  }

  begin(start: MockUpdateStart): void {
    this.start = start;
    this.recovery = {
      ...{ version: '0.0.0', previousVersion: '0.0.0-before', backupBytes: 48_300_000 },
      updatedAt: this.kernel.iso(),
    };
    this.set(this.found(start, false));
  }

  private found(start: MockUpdateStart, anyway: boolean): UpdateState {
    const mode = start === 'notify' ? 'notify' : 'install';
    const checkedAt = this.kernel.iso();
    switch (start) {
      case 'available':
        return { state: 'available', mode, ...offer, sizeBytes };
      case 'notify':
        // A person downloads another file than the one of the feed, so main tells no size.
        return { state: 'available', mode, ...offer };
      case 'ready':
        return { state: 'ready', mode: 'install', version: VERSION };
      case 'error':
        return { state: 'error', mode, error: new KodaError('update.network').toJSON() };
      case 'stale':
        return { state: 'up-to-date', mode, checkedAt, stale: true };
      case 'rolled-back':
        if (anyway) return { state: 'available', mode, ...offer, sizeBytes };
        return { state: 'up-to-date', mode, checkedAt, rolledBack: VERSION };
      case 'up-to-date':
        return { state: 'up-to-date', mode, checkedAt };
    }
  }

  async check(installAnyway: boolean): Promise<UpdateState> {
    const { start } = this;
    if (!start || this.state.state === 'off') return fail('update.off');
    this.set({ state: 'checking', mode: this.state.mode });
    await new Promise<void>((resolve) => {
      this.kernel.timers.setTimeout(resolve, STEP_MS);
    });
    const found = this.found(start, installAnyway);
    this.set(found);
    if (found.state === 'error') fail('update.network');
    return found;
  }

  download(): UpdateState {
    const { state } = this;
    if (state.state === 'off') return fail('update.off');
    if (state.mode === 'notify') return fail('update.wrong_mode');
    if (state.state !== 'available') return fail('update.not_available');
    this.step(state.version, 0);
    return this.state;
  }

  private step(version: string, pct: number): void {
    if (pct >= 100) return this.set({ state: 'ready', mode: 'install', version });
    this.set({ state: 'downloading', mode: 'install', version, pct });
    this.kernel.timers.setTimeout(() => this.step(version, pct + STEP_PCT), STEP_MS);
  }
}
