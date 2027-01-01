/**
 * The signature of a release of Node.js (L29 §5.10). `gpgv` checks it against the committed keys
 * and against no other: it asks no key server and reads no keyring of the user.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The bytes of an armoured key. A checksum line, which OpenPGP made optional, begins with `=`. */
export function dearmoured(text: string): Buffer {
  const [, block] =
    /-----BEGIN PGP PUBLIC KEY BLOCK-----([\s\S]+?)-----END PGP PUBLIC KEY BLOCK-----/.exec(text) ??
    [];
  if (block === undefined) throw new Error('This is no armoured OpenPGP key');
  // A header has a colon, which Base64 does not know. The line after them may hold spaces.
  const body = block.split(/\r?\n/).filter((line) => !line.includes(':') && !line.startsWith('='));
  return Buffer.from(body.join('').replace(/\s/g, ''), 'base64');
}

/** Undefined: one of these keys signed exactly this file. Otherwise what is wrong. */
export function signatureProblem(
  sums: Buffer,
  signature: Buffer,
  keys: string,
): string | undefined {
  const files = readdirSync(keys).filter((name) => name.endsWith('.asc'));
  const work = mkdtempSync(join(tmpdir(), 'koda-openpgp-'));
  try {
    const put = (name: string, data: Buffer) => {
      writeFileSync(join(work, name), data);
      // The `gpgv` of Git for Windows takes a path without a `/` for a name in its own folder.
      return `./${name}`;
    };
    const ring = files.map((name) => dearmoured(readFileSync(join(keys, name), 'utf8')));
    const { status, error, stderr } = spawnSync(
      'gpgv',
      [
        ...['--homedir', '.', '--keyring', put('ring.gpg', Buffer.concat(ring))],
        ...[put('sums.sig', signature), put('sums', sums)],
      ],
      { cwd: work, encoding: 'utf8', env: { PATH: process.env['PATH'], LC_ALL: 'C' } },
    );
    if (error) return 'gpgv did not start. Install GnuPG.';
    return status === 0 ? undefined : stderr.trim().split('\n').at(-1) || 'gpgv refused it';
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** The hash that a list in the form of `sha256sum` gives for a file. */
export const listed = (sums: string, name: string): string | undefined =>
  sums
    .split('\n')
    .map((line) => /^([0-9a-f]{64}) [ *](.+)$/.exec(line.trimEnd()))
    .find((match) => match?.[2] === name)?.[1];
