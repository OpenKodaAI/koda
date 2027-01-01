import type { HostCapabilities } from '@koda/contracts/entities/host-capabilities';
import { KodaError, type Clock } from '../../kernel';
import { q } from '../install/shell';
import type { HostLink } from '../ports';
import { POSIX_COMMAND, runScript, WINDOWS_COMMAND, windowsLine } from '../script';
import { readFacts, tempFolder, type Bridged, type Forwards } from './facts';
import { POSIX_PROBE, POSIX_PROBE_END } from './posix-script';
import { WINDOWS_PROBE } from './windows-script';

const TIMEOUT_MS = 60_000;

/** Whether the server lets the host connect back in this way. Opened and closed at once (§5.31). */
async function allows(
  listen: HostLink['listen'],
  at: { port: number } | { socketPath: string },
): Promise<boolean> {
  try {
    const listener = await listen(at, (stream) => stream.destroy());
    await listener.close();
    return true;
  } catch (error) {
    if (error instanceof KodaError && error.code === 'host.forwarding_denied') return false;
    throw error;
  }
}

/** What a host can do (L24b §5.8). It is `system` work: it leaves no audit row. */
export async function probeHost(
  link: Pick<HostLink, 'exec' | 'listen' | 'platform'>,
  clock: Clock,
  { bridged = () => false, signal }: { bridged?: Bridged; signal?: AbortSignal | undefined } = {},
): Promise<HostCapabilities> {
  const posix = link.platform === 'posix';
  const run = (posixScript: string) =>
    runScript(
      link.exec,
      posix ? POSIX_COMMAND : WINDOWS_COMMAND,
      posix ? posixScript : windowsLine(WINDOWS_PROBE),
      { timeoutMs: TIMEOUT_MS, signal },
      clock,
    );
  const { stdout } = await run(POSIX_PROBE);
  const folder = posix ? tempFolder(stdout) : undefined;
  const forwards: Forwards = {
    remoteTcp: await allows(link.listen, { port: 0 }),
    // Windows has no such sockets for its SSH server.
    streamLocal: folder !== undefined && (await allows(link.listen, { socketPath: `${folder}/s` })),
  };
  if (folder !== undefined) await run(POSIX_PROBE_END(q(folder)));
  const facts = readFacts(link.platform, stdout, { forwards, now: clock.now(), bridged });
  if (!facts) throw new KodaError('host.unreachable', { detail: 'the probe did not end' });
  return facts;
}
