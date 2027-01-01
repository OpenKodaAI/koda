/** The relay of a published release, checked and unpacked for the build of its image (L24 §5.8). */
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readTarGz } from '../host-bundle/archive.ts';
import { listed } from '../package/publish/openpgp.ts';
import type { Releases } from './github.ts';
import { commentOf } from './sign.ts';

export function unpackRelay(
  releases: Releases,
  { version, publicKey, folder }: { version: string; publicKey: string; folder: string },
): void {
  const read = (name: string) => releases.read(`v${version}`, name);
  const sums = read('SHA256SUMS');
  const signature = read('SHA256SUMS.minisig').toString();
  if (commentOf(sums, signature, publicKey) !== `koda ${version} all SHA256SUMS`)
    throw new Error('SHA256SUMS has no signature of this key for this version');
  const name = `koda-relay-${version}.tgz`;
  const archive = read(name);
  if (listed(sums.toString(), name) !== createHash('sha256').update(archive).digest('hex'))
    throw new Error(`${name} is not the file of SHA256SUMS`);
  rmSync(folder, { recursive: true, force: true });
  // `scripts/build-relay.ts` wrote it, so it has plain files below `package/`.
  for (const { path, data, executable, kind } of readTarGz(archive)) {
    const [top, ...rest] = path.split('/');
    if (kind !== 'file' || top !== 'package' || rest.length === 0 || rest.includes('..'))
      throw new Error(`${name} has an entry that is no file of the relay: ${path}`);
    const to = join(folder, ...rest);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, data, { mode: executable ? 0o755 : 0o644 });
  }
}
