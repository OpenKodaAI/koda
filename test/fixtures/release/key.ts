import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { minisign, type Signer } from '../../../scripts/release/sign';
import { releaseKey } from '../updater/feeds';

export const hasMinisign = spawnSync('minisign', ['-v']).error === undefined;

export interface TestKey {
  /** Which program signs, for the title of a test. */
  by: string;
  publicKey: string;
  /** The text of the secret key. It is of this test alone. */
  secret: string;
  password: string;
  sign: Signer;
}

/** The form of minisign out of `node:crypto`, for a computer without the program. */
export function plainKey(): TestKey {
  const { publicKey, sign } = releaseKey();
  return {
    ...{ by: 'node:crypto', publicKey, secret: 'a key of the test', password: '' },
    sign: (file, comment) => sign(readFileSync(file), comment),
  };
}

/** A key that the program made. Version 2 makes one of another kind unless it hears `-E`. */
export function minisignKey(password: string): TestKey {
  const folder = mkdtempSync(join(tmpdir(), 'koda-key-'));
  try {
    const [open, secret] = [join(folder, 'open'), join(folder, 'secret')];
    const made = [['-E'], []].some((kind) => {
      const words = ['-G', '-f', ...kind, ...(password ? [] : ['-W']), '-p', open, '-s', secret];
      return spawnSync('minisign', words, { input: `${password}\n${password}\n` }).status === 0;
    });
    if (!made) throw new Error('minisign made no key');
    const text = readFileSync(secret, 'utf8');
    return {
      ...{ by: 'minisign', secret: text, password },
      publicKey: readFileSync(open, 'utf8').split('\n')[1] ?? '',
      sign: minisign({
        ...{ RELEASE_SIGNING_KEY: text, RELEASE_SIGNING_PASSWORD: password },
        PATH: process.env['PATH'],
      }),
    };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
/** The real program where it is, because the release signs with it. */
export const testKey = (): TestKey => (hasMinisign ? minisignKey('') : plainKey());
