import { isKodaError, type KodaErrorCode, type Logger } from '../../kernel';
import type { HostLink } from '../ports';
import { LinkFailure } from '../ssh';
import type { HostRow, HostRows } from './rows';

/**
 * Whether a new link leads to the machine that has the Koda of this desktop (L24b §5.23.1). An
 * address can be edited and a name can lead elsewhere. What tells the place is what is there.
 */

/** These say nothing about the place: the link ended, or nobody answered in time. */
const NO_ANSWER: ReadonlySet<KodaErrorCode> = new Set<KodaErrorCode>([
  'host.offline',
  'host.unreachable',
  'host.busy',
  'rpc.cancelled',
]);

export function createPlaceCheck(deps: {
  rows: Pick<HostRows, 'find'>;
  isThere(link: HostLink, signal: AbortSignal): Promise<boolean>;
  /** The Koda there works alone, or holds something that this desktop gave it. */
  keeps(row: HostRow): boolean;
  logger: Pick<Logger, 'info'>;
}) {
  return {
    /** Runs before anything else on a new link. It throws what only a person can decide. */
    async check(link: HostLink, signal: AbortSignal): Promise<void> {
      const row = deps.rows.find(link.hostId);
      if (row?.core_version == null || !(row.cleanup_pending || deps.keeps(row))) return;
      let there: boolean;
      try {
        there = await deps.isThere(link, signal);
      } catch (error) {
        if (signal.aborted || !isKodaError(error) || NO_ANSWER.has(error.code)) throw error;
        // It answered, and cannot say. Every step after this one meets the same trouble.
        deps.logger.info('a host does not say what it has of Koda', {
          ...{ hostId: link.hostId, error },
        });
        return;
      }
      if (!there) throw new LinkFailure('needs-user', 'host.place_changed');
    },
  };
}
