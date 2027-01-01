import { isKodaError, type Logger } from '../../kernel';
import type { CoreLinks, CoreSession } from '../link/ports';

/** The link broke, or did not answer in time. The next link does the same work again. */
const TRANSPORT = new Set(['host.offline', 'rpc.timeout', 'rpc.cancelled', 'core.stopping']);
export const isTransport = (error: unknown): boolean =>
  isKodaError(error) && TRANSPORT.has(error.code);

/**
 * Work on the link of a host that nobody waits for. A call without an answer ends the link, because
 * what it did is unknown: the reconnect asks (L24b §5.28).
 */
export function createBackground(
  { cores, logger }: { cores: Pick<CoreLinks, 'current' | 'frozen'>; logger: Logger },
  stopped: () => boolean,
) {
  return (
    hostId: string,
    work: (session: CoreSession) => Promise<void>,
    link: 'current' | 'frozen' = 'current',
  ): void => {
    const session = cores[link](hostId);
    if (!session || stopped()) return;
    void work(session).catch((error: unknown) => {
      if (stopped()) return;
      if (isKodaError(error) && error.code === 'rpc.timeout') session.drop();
      if (!isTransport(error)) logger.warn('work for a host failed', { hostId, error });
    });
  };
}
