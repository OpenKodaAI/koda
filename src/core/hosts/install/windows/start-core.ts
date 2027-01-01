import { COMMON } from '../../windows/shell';
import { tier2 } from '../../windows/tier2';
import { requestOf } from '../../windows/work';
import { WINDOWS_COMMAND, windowsLine } from '../../script';
import { KodaError } from '../../../kernel';
import type { InstallerDeps, RunStep } from '../installer';
import type { InstallHost } from '../ports';
import { createWindowsHelpers, rootOf } from './helpers';
import { SERVE, start, type Start } from './run-scripts';

/**
 * Starts the Core of a Windows host (L24b §5.13, §5.30). The helper of Koda does it where the host
 * runs it, and else a scheduled task. It is outside the job of the connection in both cases, so
 * the end of the connection does not reach it. It takes a port: Node has no AF_UNIX on Windows.
 */
export function createWindowsStart(deps: InstallerDeps, run: RunStep) {
  const helpers = createWindowsHelpers(deps, run);
  /** A host that refuses the helper starts the Core without it. */
  async function helperOf(host: InstallHost, signal: AbortSignal) {
    return helpers(host, 'kodaWinsup', signal).catch((error: unknown) => {
      if (signal.aborted || (error instanceof KodaError && error.code === 'host.offline'))
        throw error;
      return undefined;
    });
  }

  return async function startCore(
    host: InstallHost,
    version: string,
    sha256: string | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    const { namespace } = host;
    const root = await rootOf(host, 'start', run, signal);
    const own = `${root}\\n\\${namespace}`;
    const core = `${root}\\core\\${version}`;
    const request = requestOf(
      {
        argv: [
          ...[`${core}\\bin\\node.exe`, `${core}\\app\\core-cli.js`, 'serve'],
          ...['--data-dir', `${own}\\data`, '--socket', `${own}\\run\\core.sock`, '--loopback'],
        ],
        // The parent of `.koda` is the profile of the user.
        cwd: root.slice(0, root.lastIndexOf('\\')) + '\\',
        env: {},
      },
      { dir: `${own}\\run`, id: SERVE, job: `${namespace}-${SERVE}` },
    );
    const line = JSON.stringify(request) + '\n';
    const helper = await helperOf(host, signal);
    const ways: Start[] = [
      ...(helper ? [{ file: helper, arguments: 'detach run', input: [line] }] : []),
      {
        file: 'powershell.exe',
        arguments: WINDOWS_COMMAND.replace(/^\S+ /, ''),
        input: [windowsLine(COMMON + tier2(['detach', 'run'])), line],
      },
    ];
    for (const [i, way] of ways.entries()) {
      const except = [
        'newer',
        ...(i < ways.length - 1 ? (['not_detachable'] as const) : []),
      ] as const;
      const script = start(namespace, version, sha256, way);
      const started = await run(host, 'start', script, signal, { minutes: 5, except });
      if (!('reason' in started)) return;
      if (started.reason === 'newer') throw new KodaError('host.core_newer');
    }
  };
}
