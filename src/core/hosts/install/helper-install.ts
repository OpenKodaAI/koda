import { createAppInstall } from './app-install';
import { inspectHelper, placeHelper, type HelperFiles } from './helper-scripts';
import { pinnedStream } from './placement';
import { failed, type InstallerDeps, type RunStep } from './installer';
import type { HostInstaller } from './ports';
import { HostPathSchema } from './shell';
import { HELPER_FILES } from './builds';
import { compiledFor } from './target';

/** Brings one helper to a host. It ships in the desktop app, so nothing is downloaded. */
export function createHelperInstall(
  deps: InstallerDeps,
  run: RunStep,
): HostInstaller['ensureHelper'] {
  const { builds, ids } = deps;
  const app = createAppInstall(deps, run);
  return async (host, name, signal) => {
    const target = compiledFor(host.target);
    const pin = target ? builds.manifest.hostHelpers[target]?.[name] : undefined;
    if (!target || !pin) return undefined;
    if (name === 'kodaDesk' && target.startsWith('darwin-')) return app(host, target, pin, signal);
    const file = HELPER_FILES[name];
    const files: HelperFiles = {
      file,
      temporary: `${file}.tmp-${host.namespace}-${ids.ulid()}`,
      namespace: host.namespace,
      pin,
    };
    const found = await run(host, 'inspect', inspectHelper(files), signal);
    const [state, ...rest] = ('words' in found ? found.words : '').split(' ');
    const root = HostPathSchema.safeParse(rest.join(' '));
    if (!root.success) throw failed('inspect', 'home');
    const folder = `${root.data}/bin/${pin.sha256}`;
    if (state === 'unusable') return undefined;
    if (state !== 'ready') {
      const body = await builds.helper(target, name);
      const pinned = pinnedStream(pin, () => undefined);
      body.once('error', (error) => pinned.destroy(error));
      pinned.once('close', () => body.destroy());
      await host.upload(`${folder}/${files.temporary}`, body.pipe(pinned), {
        mode: 0o700,
        signal,
      });
      const placed = await run(host, 'place', placeHelper(files), signal);
      if (!('words' in placed) || placed.words !== 'ready') return undefined;
    }
    return `${folder}/${file}`;
  };
}
