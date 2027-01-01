import type { Duplex } from 'node:stream';
import { asKodaError, KodaError, type KodaErrorCode } from '../../kernel';
import { compatibilityOf } from '../../link';
import type { HostLink } from '../ports';
import type { CoreEntry, CoreLinkDeps, MoveLink } from './core-link';
import { endOf, openLink } from './open';
import type { CoreSession, HostHello } from './ports';
import { givesUp } from './table';

export const codeOf = (error: unknown): KodaErrorCode => asKodaError(error).code;

/** One attempt at the Core of a host, over one SSH connection (L24b §4.4, §5.14). */
export function createAttempt(
  deps: Omit<CoreLinkDeps, 'steps' | 'hasCore' | 'onRefused' | 'random'>,
  {
    entry,
    ssh,
    signal,
    to,
    wanted = () => true,
  }: {
    entry: CoreEntry;
    ssh: HostLink;
    signal: AbortSignal;
    to: MoveLink;
    /** Asked once there is a session: nobody could drop it before (R5347). */
    wanted?(): boolean;
  },
) {
  const { clock, logger } = deps;
  const { hostId } = entry;

  /** The stream to a Core that listens. Undefined when it had to be started and did not start. */
  async function begin(): Promise<Duplex | undefined> {
    try {
      return await deps.dial(ssh, signal);
    } catch (error) {
      if (signal.aborted || codeOf(error) !== 'host.unreachable') throw error;
    }
    to('nobody');
    try {
      await deps.start(ssh, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      logger.warn('the Core of a host did not start', { hostId, error });
      const last = givesUp(entry.starts, clock.now());
      to(last ? 'gave-up' : 'start-failed', last ? 'host.core_down' : codeOf(error));
      return undefined;
    }
    to('started');
    return deps.dial(ssh, signal);
  }

  function keyOf(stream: Duplex): Uint8Array {
    try {
      const key = deps.key(hostId);
      if (key) return key;
    } catch (error) {
      stream.destroy();
      throw error;
    }
    stream.destroy();
    throw new KodaError('host.link_auth_failed');
  }

  /** From the open stream to the end of its link. `work` is what follows the handshake. */
  async function link(
    stream: Duplex,
    work: (session: CoreSession, hello: HostHello) => Promise<void>,
  ): Promise<void> {
    const key = keyOf(stream);
    const side = { key, namespace: ssh.namespace, meta: deps.meta, home: deps.home(hostId) };
    const { call, channel, meta } = await openLink(stream, side, { clock, logger, signal });
    const ended = new AbortController();
    void channel.closed.then(() => ended.abort());
    let settle = { ready: () => {}, failed: (_: unknown) => {} };
    const ready = new Promise<void>((resolve, reject) => {
      settle = { ready: resolve, failed: reject };
    });
    ready.catch(() => undefined);
    const drop = () => channel.cut();
    try {
      const { contractVersion, coreVersion } = await call.system.v1.version({});
      const session: CoreSession = {
        ...{ hostId, namespace: ssh.namespace, call, meta, contractVersion },
        ...{ signal: ended.signal, ready, drop },
      };
      if (!wanted()) throw new KodaError('host.offline');
      entry.session = session;
      const newer = meta.schemaVersion > deps.meta.schemaVersion;
      if (newer || compatibilityOf(contractVersion) !== deps.meta.contractMajor) {
        settle.failed(new KodaError(newer ? 'host.core_newer' : 'host.core_incompatible'));
        to('other-version', newer ? 'host.core_newer' : 'host.core_incompatible');
        deps.onMet(session, coreVersion, newer ? 'newer' : 'contract');
      } else {
        const hello = await deps.hello(session);
        to('hello');
        deps.onMet(session, coreVersion, 'fits');
        await work(session, hello);
        settle.ready();
      }
      await channel.closed;
    } catch (error) {
      const end = await endOf(channel, error);
      settle.failed(end);
      channel.cut();
      throw end;
    } finally {
      entry.session = undefined;
    }
  }

  return { begin, link };
}
