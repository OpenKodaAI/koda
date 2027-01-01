import { bundleOf, failed, type InstallerDeps, type RunStep } from './installer';
import { createPlacement } from './placement';
import { inspectOwn, nodeMissing, unpackPortable } from './portable';
import type { HostInstaller } from './ports';
import { scriptsOf } from './scripts';
import { checkRelease } from './signature';

/** Brings one version of the Core to a host. */
export function createCoreInstall(
  { builds, ids }: InstallerDeps,
  run: RunStep,
): HostInstaller['ensureCore'] {
  const placed = createPlacement({ ids }, run);
  return async (host, version, options) => {
    const bundle = bundleOf(builds, host);
    const { size, sha256, url } = bundle;
    const own = host.target === 'portable';
    const path = host.path ?? null;
    if (own) {
      options.onStep?.('inspect', null);
      const except = ['node'] as const;
      const there = await run(host, 'inspect', inspectOwn(path), options.signal, { except });
      if ('reason' in there) throw nodeMissing();
    }
    const { reused } = await placed(
      host,
      {
        ...{ parent: 'core', name: version, size, sha256, urls: [url] },
        unpack: own ? unpackPortable(path) : scriptsOf(host).unpackCore,
        ...(builds.releasePublicKey === undefined
          ? {}
          : {
              async check(signal) {
                options.onStep?.('signature', null);
                if (!(await checkRelease(builds, bundle, signal)))
                  throw failed('signature', 'signature');
              },
            }),
        open: (from, signal) => builds.download(from, size, signal),
      },
      options,
    );
    return { reused };
  };
}
