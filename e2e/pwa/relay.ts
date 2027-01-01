import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { packRelay } from '../../scripts/build-relay';
import { readTarGz } from '../../scripts/host-bundle/archive';
import { relayFront } from '../../test/fixtures/m10-relay-front';
import { contentsOf, runRelay } from '../../test/fixtures/m10-relay-program';
import { freePort } from '../../test/fixtures/m10-remote-phone';

/** The relay of a person: the packed program with the real app in it, behind their proxy. */
export async function installRelay() {
  const folder = mkdtempSync(join(tmpdir(), 'koda-pwa-relay-'));
  const shell = resolve(import.meta.dirname, '../../out/pwa');
  const { archive } = await packRelay({ shell, out: join(folder, 'release') });
  const home = join(folder, 'installed');
  for (const { path, data, kind } of readTarGz(readFileSync(archive))) {
    if (kind !== 'file' || !path.startsWith('package/')) throw new Error(`in the archive: ${path}`);
    const file = join(home, path.slice('package/'.length));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
  const before = JSON.stringify(contentsOf(home));
  return {
    /** The port that the proxy of the person has, before the relay runs. */
    port: await freePort(),
    unchanged: () => JSON.stringify(contentsOf(home)) === before,
    async run(rooms: readonly string[], port: number) {
      const args = rooms.flatMap((room) => ['--room', room]);
      const program = runRelay(home, ['--behind-proxy', '--port', '0', ...args]);
      const front = await relayFront(port, await program.port());
      return {
        seen: front.seen,
        said: program.said,
        async stop() {
          await front.close();
          await program.stop();
        },
      };
    },
    remove: () => rmSync(folder, { recursive: true, force: true }),
  };
}
