import { asKodaError, KodaError, type Clock, type KodaErrorCode, type Logger } from '../../kernel';
import type { HostConnections, HostLink } from '../ports';
import type { HostRow, HostRows } from '../registry';

/**
 * This computer forgets everything, and its hosts with it (L02 §5.11 step 4, L24b §5.23). Nothing
 * is read first: what a host still has to tell would go to a database that is about to be deleted.
 */

/** A host or a vendor that does not answer in this time keeps what is there. */
const HOST_MS = 10_000;

export interface WipedHost {
  name: string;
  /** Why something of this computer may still be there. */
  error?: KodaErrorCode;
  /** Permissions that nobody could end where they were given out. */
  unrevoked: string[];
}
export interface RemoteWipeDeps {
  clock: Clock;
  logger: Pick<Logger, 'warn'>;
  rows: Pick<HostRows, 'all'>;
  links: Pick<HostConnections, 'current' | 'need'>;
  /** From now on nobody starts the Core of this host or links with it again. */
  close(hostId: string): void;
  /** Stops the Core there, takes its boot service away and deletes the folder of this desktop. */
  remove(link: HostLink, signal: AbortSignal): Promise<void>;
  /** At the vendor, whether the host answers or not. */
  revoke(hostId: string): Promise<readonly { grantId: string; ok: boolean }[]>;
}

/** A host that nobody ever reached has nothing, and one that was cleaned has nothing any more. */
const mayHoldData = (row: HostRow) =>
  row.kind !== 'local' &&
  row.platform !== null &&
  (row.archived_at === null || row.cleanup_pending || row.abandoned_at !== null);

export function createRemoteWipe(deps: RemoteWipeDeps) {
  /** Whatever it is, it ends in time. */
  async function within<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const late = new AbortController();
    let end = () => {};
    const timeout = new Promise<never>((_, reject) => {
      end = deps.clock.setTimer(HOST_MS, () => {
        late.abort();
        reject(new KodaError('rpc.timeout'));
      });
    });
    try {
      const running = work(late.signal);
      running.catch(() => undefined);
      return await Promise.race([running, timeout]);
    } finally {
      end();
    }
  }

  async function clean({ id }: HostRow): Promise<KodaErrorCode | undefined> {
    try {
      await within(async (signal) => {
        const link = deps.links.current(id) ?? (await deps.links.need(id, signal));
        deps.close(id);
        await deps.remove(link, signal);
      });
      return undefined;
    } catch (error) {
      const { code } = asKodaError(error);
      deps.logger.warn('the data of this computer stays on a host', { hostId: id, code });
      return code;
    }
  }
  async function revoke({ id }: HostRow): Promise<string[]> {
    try {
      const done = await deps.revoke(id);
      return done.filter(({ ok }) => !ok).map(({ grantId }) => grantId);
    } catch (error) {
      deps.logger.warn('a permission for a host could not be ended', { hostId: id, error });
      return [];
    }
  }
  /** All of them at once: ten hosts that are off cost ten seconds, not a hundred. */
  return (): Promise<WipedHost[]> =>
    Promise.all(
      deps.rows
        .all()
        .filter(mayHoldData)
        .map(async (row) => {
          const [error, unrevoked] = await Promise.all([clean(row), revoke(row)]);
          return { name: row.name, unrevoked, ...(error ? { error } : {}) };
        }),
    );
}
