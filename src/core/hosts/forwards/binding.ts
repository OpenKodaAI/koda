import { isKodaError, type Clock } from '../../kernel';
import type { HostLink } from '../ports';
import { openLocalPort, type LocalPort } from '../ssh';

const isCode = (error: unknown, code: string) => isKodaError(error) && error.code === code;

/** Reaches the port as the host sees it. A server may listen on one of the two loopbacks only. */
function dialer(link: HostLink, host: string, port: number) {
  return () =>
    link.dial({ host, port }).catch((error: unknown) => {
      if (host !== '127.0.0.1' || !isCode(error, 'host.unreachable')) throw error;
      return link.dial({ host: '::1', port });
    });
}

/** `check` throws when the connection went while the port was opened. */
export function createBinding(clock: Clock, check: (link: HostLink) => void) {
  async function bindExactly(link: HostLink, host: string, port: number, here = port) {
    const bound = await openLocalPort(here, dialer(link, host, port), clock);
    try {
      check(link);
    } catch (error) {
      bound.close();
      throw error;
    }
    return bound;
  }

  return {
    bindExactly,
    /** The number it had, the one on the host, or any that is free here, in this order. */
    async bind(link: HostLink, host: string, port: number, before = port): Promise<LocalPort> {
      for (const here of new Set([before, port]))
        try {
          return await bindExactly(link, host, port, here);
        } catch (error) {
          if (!isCode(error, 'host.local_port_unavailable')) throw error;
        }
      return bindExactly(link, host, port, 0);
    },
  };
}
