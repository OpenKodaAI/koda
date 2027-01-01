import { text } from 'node:stream/consumers';
import type { HostCommand, HostDriver } from '../../hosts';
import { KodaError, type Clock } from '../../kernel';
import { posixSteps, windowsSteps, type HostSteps, type McpHostMachine } from '../../mcp';

/** What Koda does on a host for its MCP servers, by the kind of the host (L15 §5.15). */

const SAID = 1024 * 1024;

export function hostSteps(
  clock: Clock,
  driver: HostDriver,
  { home, isFile, read }: { home: string } & Pick<McpHostMachine, 'isFile' | 'read'>,
): HostSteps {
  /** Runs a command to its end and gives what it said. */
  async function run(
    command: HostCommand,
    use: { signal?: AbortSignal | undefined; timeoutMs?: number; quiet?: boolean },
  ): Promise<string> {
    const { signal, timeoutMs = 30_000, quiet = false } = use;
    const over = new AbortController();
    const cancel = clock.setTimer(timeoutMs, () => over.abort());
    try {
      const either = AbortSignal.any([over.signal, ...(signal ? [signal] : [])]);
      const channel = await driver.run(command, { class: 'short', signal: either });
      channel.stderr.resume();
      let size = 0;
      channel.stdout.on('data', (chunk: Buffer) => {
        if (!quiet && (size += chunk.length) > SAID) channel.close();
      });
      const saying = quiet ? Promise.resolve('') : text(channel.stdout);
      const [said, { code }] = await Promise.all([saying, channel.exited]);
      if (code !== 0) throw new KodaError('mcp.install_failed');
      return said;
    } catch (error) {
      if (signal?.aborted) throw new KodaError('rpc.cancelled');
      if (over.signal.aborted) throw new KodaError('mcp.install_failed');
      // Its program is not there, or Windows does not start it.
      if (error instanceof KodaError && error.code === 'tool.unavailable')
        throw new KodaError('mcp.install_failed');
      throw error;
    } finally {
      cancel();
    }
  }
  if (driver.os !== 'windows')
    return posixSteps((body, args, use) =>
      run({ argv: ['/bin/sh', '-c', body, 'sh', ...args], cwd: home, env: {} }, use),
    );
  const { native } = driver;
  if (!native) throw new KodaError('host.unsupported_platform');
  return windowsSteps({
    ...{ home, run, isFile },
    ...{ find: native.find, folder: native.folder, erase: native.erase, servers: native.servers },
    text: (path, limit) =>
      read(path, limit).then(
        (bytes) => bytes.toString('utf8'),
        (error: unknown) => {
          if (error instanceof KodaError && error.code === 'mcp.install_failed') return null;
          throw error;
        },
      ),
  });
}
