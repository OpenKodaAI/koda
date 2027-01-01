import { createHash } from 'node:crypto';
import ssh2 from 'ssh2';

/** What the library takes for a pair, with or without a passphrase. */
type KeyPairOptions = NonNullable<Parameters<typeof ssh2.utils.generateKeyPairSync>[1]>;

/** Fresh keys for one test. Nothing here is ever a real key, and no test writes to `~/.ssh`. */

export interface TestKey {
  /** OpenSSH private key text, encrypted when a passphrase was given. */
  privateKey: string;
  /** `ssh-ed25519 AAAA…`, one line without a comment. */
  publicKey: string;
  /** `SHA256:…`, as `ssh-keygen -l` prints it. */
  fingerprint: string;
}

export type TestKeyType = 'ed25519' | 'ecdsa' | 'rsa';

export function makeSshKey(type: TestKeyType = 'ed25519', passphrase?: string): TestKey {
  const lock: KeyPairOptions =
    passphrase === undefined ? {} : { passphrase, cipher: 'aes256-ctr', rounds: 4 };
  const generate = () =>
    type === 'ed25519'
      ? ssh2.utils.generateKeyPairSync('ed25519', lock)
      : type === 'ecdsa'
        ? ssh2.utils.generateKeyPairSync('ecdsa', { bits: 256, ...lock })
        : ssh2.utils.generateKeyPairSync('rsa', { bits: 2048, ...lock });
  let pair = generate();
  // The library drops a zero at the start of a public key: one pair in 256 cannot be read again.
  while (ssh2.utils.parseKey(pair.private, passphrase) instanceof Error) pair = generate();
  return {
    privateKey: pair.private,
    publicKey: pair.public.trim(),
    fingerprint: fingerprintOf(pair.public),
  };
}

/** The fingerprint of a public key line or of the blob that a client offers. */
export function fingerprintOf(key: string | Buffer): string {
  const blob = typeof key === 'string' ? Buffer.from(key.split(/\s+/)[1] ?? '', 'base64') : key;
  return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`;
}
