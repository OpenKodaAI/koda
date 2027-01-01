/** Signatures of the release key, with the program `minisign` (L29 §5.4). */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyMinisign } from '../../src/main/updates/minisign.ts';
import type { Env } from '../package/track.ts';

/** Gives the text of the signature of a file. */
export type Signer = (file: string, trustedComment: string) => string;

export const KEY = 'RELEASE_SIGNING_KEY';
export const PASSWORD = 'RELEASE_SIGNING_PASSWORD';
export const PUBLIC_KEY = 'KODA_RELEASE_PUBLIC_KEY';

/**
 * The secret key goes into a file that only this user can read and that lives as long as the call,
 * and its password through a pipe. Neither is ever an argument, which every process can see.
 */
export function minisign(env: Env): Signer {
  return (file, trustedComment) => {
    const key = env[KEY];
    if (!key) throw new Error(`${KEY} is not set`);
    const folder = mkdtempSync(join(tmpdir(), 'koda-sign-'));
    try {
      const [secret, signature] = [join(folder, 'key'), join(folder, 'signature')];
      writeFileSync(secret, key.trimEnd() + '\n', { mode: 0o600 });
      const words = ['-S', '-s', secret, '-x', signature, '-m', file, '-t', trustedComment];
      const { status, error } = spawnSync('minisign', words, {
        input: `${env[PASSWORD] ?? ''}\n`,
        // What it says could name the key. The code and the check below are enough.
        stdio: ['pipe', 'ignore', 'ignore'],
        env: { PATH: env['PATH'] ?? '' },
      });
      // A key without a password reads no input, and then the pipe is closed. That is no failure.
      if (error && 'code' in error && error.code === 'ENOENT')
        throw new Error('The program minisign is not installed');
      if (status !== 0)
        throw new Error(`minisign did not sign. Is ${PASSWORD} the password of ${KEY}?`);
      return readFileSync(signature, 'utf8');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  };
}

/** The comment that this key signed for these bytes, with the check that the app uses. */
export const commentOf = (bytes: Uint8Array, signature: string, publicKey: string) =>
  verifyMinisign(createHash('blake2b512').update(bytes).digest(), signature, publicKey);

/** Signs a file, and reads the signature back as the app will do. */
export function signed(sign: Signer, publicKey: string, file: string, comment: string): string {
  const text = sign(file, comment);
  if (commentOf(readFileSync(file), text, publicKey) !== comment)
    throw new Error(`The app would refuse this signature. ${PUBLIC_KEY} is no pair with ${KEY}.`);
  return text;
}
