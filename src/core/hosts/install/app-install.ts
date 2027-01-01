import { Readable } from 'node:stream';
import type { PinnedFile } from '@koda/contracts/host-builds';
import { unpackApp, type AppFile } from './app-file';
import { APP, APP_PROGRAM, inspectApp, placeApp, roomForApp, type AppPlace } from './app-scripts';
import { failed, type InstallerDeps, type RunStep } from './installer';
import { pinnedStream } from './placement';
import type { HostTarget, InstallHost } from './ports';
import { HostPathSchema } from './shell';

/** Every folder of the app after the one that it is in. */
function foldersOf(files: readonly AppFile[]): string[] {
  const all = files.flatMap(({ path }) => {
    const parts = path.split('/');
    return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join('/'));
  });
  return [...new Set(all)].sort();
}

/**
 * Brings `Koda Desk.app` to a Mac (L23 §5.11). It is one file in the desktop and a folder there, and
 * stays as it is while its hash does: macOS keeps the permissions of the person for this app.
 */
export function createAppInstall({ builds, ids }: InstallerDeps, run: RunStep) {
  async function filesOf(target: HostTarget, pin: PinnedFile): Promise<AppFile[]> {
    const body = await builds.helper(target, 'kodaDesk');
    const pinned = pinnedStream(pin, () => undefined);
    body.once('error', (error) => pinned.destroy(error));
    const parts: Buffer[] = [];
    for await (const part of body.pipe(pinned)) parts.push(part as Buffer);
    const files = unpackApp(Buffer.concat(parts));
    // The hash was right, so this version of Koda was built wrong.
    if (!files?.some(({ path, runs }) => path === APP_PROGRAM && runs))
      throw failed('upload', 'incomplete');
    return files;
  }

  return async (host: InstallHost, target: HostTarget, pin: PinnedFile, signal: AbortSignal) => {
    const use: AppPlace = {
      ...{ namespace: host.namespace, pin },
      temporary: `app.tmp-${host.namespace}-${ids.ulid()}`,
    };
    const found = await run(host, 'inspect', inspectApp(use), signal);
    const [state, ...rest] = ('words' in found ? found.words : '').split(' ');
    const root = HostPathSchema.safeParse(rest.join(' '));
    if (!root.success) throw failed('inspect', 'home');
    const program = `${root.data}/desk/${APP}/${APP_PROGRAM}`;
    if (state === 'ready') return program;

    const files = await filesOf(target, pin);
    await run(host, 'place', roomForApp(use, foldersOf(files)), signal);
    for (const { path, runs, body } of files)
      await host.upload(`${root.data}/desk/${use.temporary}/${path}`, Readable.from([body]), {
        mode: runs ? 0o755 : 0o644,
        signal,
      });
    const placed = await run(host, 'place', placeApp(use), signal);
    return 'words' in placed && placed.words === 'ready' ? program : undefined;
  };
}
