import { KodaError } from '../../kernel';
import type { HostLink } from '../ports';
import { codeOf, createAttempt } from './attempt';
import { moverOf, type CoreEntry, type CoreLinkDeps } from './core-link';
import type { CoreLinkStatus, CoreSession, HostHello } from './ports';

/**
 * The last link with the Core of a host that Koda leaves (L24b §5.23). What that Core did while
 * nobody heard of it comes here before its folder goes. A Core that can tell nothing is left as it
 * is: one that does not start, does not know the key, or speaks another contract. Everything else
 * that goes wrong is thrown, and then the folder stays for another try.
 */
export async function lastCoreLink(
  deps: Omit<CoreLinkDeps, 'steps' | 'hasCore' | 'random'> & {
    /** What is still to be read, and to be ended. */
    work(session: CoreSession, hello: HostHello): Promise<void>;
  },
  entry: CoreEntry,
  ssh: HostLink,
  given: AbortSignal,
  set: (entry: CoreEntry, status: CoreLinkStatus) => void,
): Promise<void> {
  const { hostId } = entry;
  const lost = new AbortController();
  void ssh.lost.then(() => lost.abort());
  const signal = AbortSignal.any([given, lost.signal]);
  const to = moverOf(entry, set);
  const silent = (reason: string) =>
    deps.logger.warn('a host is left without its last word', { hostId, reason });
  let fits = true;
  const attempt = createAttempt(
    {
      ...deps,
      onMet(session, coreVersion, meeting) {
        if (meeting === 'fits') return;
        fits = false;
        silent(coreVersion);
        session.drop();
      },
    },
    { entry, ssh, signal, to },
  );
  to('ssh-online');
  try {
    let stream = await attempt.begin();
    while (!stream && entry.status.state !== 'core_down') {
      to('timer');
      stream = await attempt.begin();
    }
    if (!stream) return silent('host.core_down');
    to('answers');
    let done = false;
    await attempt.link(stream, async (session, hello) => {
      await deps.work(session, hello);
      done = true;
      session.drop();
    });
    if (fits && !done) throw new KodaError('host.offline');
  } catch (error) {
    if (signal.aborted) throw new KodaError('host.offline');
    if (codeOf(error) !== 'host.link_auth_failed') throw error;
    deps.onRefused(hostId);
    silent('host.link_auth_failed');
  } finally {
    to('ssh-lost');
  }
}
