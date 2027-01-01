import { KodaError, type KodaErrorCode } from '@koda/contracts/errors';
import type { MainClock } from '../crash-history';
import type { Offer, UpdateEvent } from './machine';
import type { Installer } from './ports';

/** A download without a new byte for so long has no network. */
export const STALL_MS = 2 * 60 * 1_000;

/** One download at a time, and the files of the last one. */
export class Downloads {
  private current: { stop: AbortController; done: Promise<void> } | undefined;
  /** Files that are being thrown away. The next download waits for it. */
  private clearing: Promise<void> = Promise.resolve();

  constructor(
    private readonly installer: Installer,
    private readonly clock: MainClock,
    private readonly log: (message: string) => void,
    private readonly tell: (event: UpdateEvent) => void,
  ) {}

  get running(): boolean {
    return this.current !== undefined;
  }

  start(offer: Offer): void {
    const stop = new AbortController();
    const mine = () => this.current?.stop === stop;
    let cancel = () => {};
    const alive = () => {
      cancel();
      cancel = this.clock.setTimer(STALL_MS, () => stop.abort());
    };
    alive();
    const progress = (bytes: number) => {
      if (!mine()) return;
      alive();
      this.tell({ type: 'progress', pct: (bytes / offer.file.size) * 100 });
    };
    const done = this.clearing
      .then(() => this.installer.download(offer, progress, stop.signal))
      .then(
        async () => {
          cancel();
          // Whole, but too late: somebody stopped it at the same moment.
          if (!mine()) return this.installer.discard().catch(() => undefined);
          this.current = undefined;
          this.tell({ type: 'downloaded' });
        },
        async (error: unknown) => {
          cancel();
          this.log(`update not downloaded: ${codeOf(error)}`);
          await this.installer.discard().catch(() => undefined);
          if (!mine()) return;
          this.current = undefined;
          this.tell({ type: 'failed', code: codeOf(error) });
        },
      );
    this.current = { stop, done };
  }

  /** What is not whole goes away (L29 §4.1). Nothing is told about it. */
  async stop(): Promise<void> {
    const { current } = this;
    this.current = undefined;
    current?.stop.abort();
    if (current) this.clearing = this.clearing.then(() => current.done);
    await current?.done;
  }

  discard(): void {
    this.clearing = this.clearing
      .then(() => this.installer.discard())
      .catch(() => this.log('an update that is not wanted was not deleted'));
  }
}

function codeOf(error: unknown): KodaErrorCode {
  if (error instanceof KodaError) return error.code;
  const code = (error as NodeJS.ErrnoException | undefined)?.code ?? '';
  if (code === 'ENOSPC') return 'storage.disk_full';
  return ['EACCES', 'EPERM', 'EROFS'].includes(code) ? 'update.install_failed' : 'update.network';
}
