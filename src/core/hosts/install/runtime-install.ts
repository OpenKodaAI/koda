import type { InstallerDeps, RunStep } from './installer';
import { createPlacement } from './placement';
import type { InstallHost, InstallOptions, OpenRuntime, RuntimePin } from './ports';
import { programOfRuntime } from './runtime-scripts';
import { isWindows, scriptsOf } from './scripts';

/** The runtimes for MCP servers of a host without a usable one of its own (L24b §5.34). */
export function createRuntimeInstall({ ids }: Pick<InstallerDeps, 'ids'>, run: RunStep) {
  const placed = createPlacement({ ids }, run);
  return {
    /** The full path of its program. */
    async ensureRuntime(
      host: InstallHost,
      pin: RuntimePin,
      open: OpenRuntime,
      options: InstallOptions,
    ): Promise<{ reused: boolean; program: string }> {
      const { kind, version, size, sha256, url, mirrorUrl } = pin;
      const { reused, path } = await placed(
        host,
        {
          ...{ parent: 'runtime', name: `${kind}-${version}`, size, sha256 },
          urls: mirrorUrl === undefined ? [url] : [url, mirrorUrl],
          unpack: scriptsOf(host).unpackRuntime(kind, version),
          open: (from, signal) => open(pin, from, signal),
        },
        options,
      );
      const program = programOfRuntime(kind, isWindows(host));
      return { reused, program: path + scriptsOf(host).separator + program };
    },

    /** What this desktop uses there. Versions that no desktop names go away once they are a day old. */
    async claimRuntimes(
      host: InstallHost,
      used: readonly Pick<RuntimePin, 'kind' | 'version'>[],
      signal: AbortSignal,
    ): Promise<{ removed: string[] }> {
      const names = used.map(({ kind, version }) => `${kind}-${version}`);
      const temporary = 'runtimes.tmp-' + ids.ulid();
      const script = scriptsOf(host).claimRuntimes(host.namespace, names, temporary);
      const answer = await run(host, 'place', script, signal, { minutes: 5 });
      return { removed: 'words' in answer ? answer.words.split(' ').filter(Boolean) : [] };
    },
  };
}
