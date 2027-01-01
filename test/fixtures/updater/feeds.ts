import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { stringify } from 'yaml';
import { BuildManifestSchema, type BuildManifest } from '../../../src/contracts/build-manifest';

/** The releases of a project, signed with a key of the test (L28 §5.3). Nothing leaves the process. */

export interface ReleaseKey {
  /** As in `releasePublicKey` of the build manifest. */
  publicKey: string;
  sign(bytes: Uint8Array, trustedComment: string): string;
}

export function releaseKey(id = 'koda0001'): ReleaseKey {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const keyId = Buffer.from(id.padEnd(8, '0').slice(0, 8), 'latin1');
  return {
    publicKey: Buffer.concat([Buffer.from('Ed'), keyId, raw]).toString('base64'),
    sign: (bytes, comment) => minisign(privateKey, keyId, bytes, comment),
  };
}

function minisign(key: KeyObject, id: Buffer, bytes: Uint8Array, comment: string): string {
  const own = sign(null, createHash('blake2b512').update(bytes).digest(), key);
  const global = sign(null, Buffer.concat([own, Buffer.from(comment)]), key);
  return [
    'untrusted comment: signature from minisign secret key',
    Buffer.concat([Buffer.from('ED'), id, own]).toString('base64'),
    `trusted comment: ${comment}`,
    global.toString('base64'),
    '',
  ].join('\n');
}

export const sha512 = (bytes: Uint8Array): string =>
  createHash('sha512').update(bytes).digest('base64');

/** As electron-builder and the merge step write it. */
export function feedText(
  version: string,
  files: Record<string, Uint8Array>,
  extra: Record<string, unknown> = {},
): string {
  const entries = Object.entries(files).map(([url, bytes]) => ({
    ...{ url, sha512: sha512(bytes), size: bytes.byteLength, blockMapSize: 207_155 },
  }));
  const [first] = entries;
  return stringify({
    version,
    files: entries,
    path: first?.url,
    sha512: first?.sha512,
    releaseDate: '2026-12-31T02:02:41.587Z',
    ...extra,
  });
}

/** The manifest of a package. `BUILT` is when it was made. */
export const BUILT = Date.parse('2026-12-01T00:00:00.000Z');
export function packageManifest(key: ReleaseKey, more: Partial<BuildManifest> = {}): BuildManifest {
  return BuildManifestSchema.parse({
    version: '1.4.0',
    commit: 'a'.repeat(40),
    buildDate: new Date(BUILT).toISOString(),
    ...{ channel: 'stable', platform: 'linux', arch: 'x64', signingTrack: 'signed' },
    ...{ updateMode: 'install', contractVersion: '0.12.0' },
    schemaVersion: '20261201000000_first',
    ...{ coreBundles: {}, hostHelpers: {}, missingParts: [] },
    managedRuntimes: [
      {
        ...{ kind: 'uv', version: '1.0.0', os: 'linux', arch: 'x64', bytes: 1 },
        ...{ url: 'https://example.com/uv', sha256: 'a'.repeat(64) },
      },
    ],
    releasePublicKey: key.publicKey,
    ...more,
  });
}
