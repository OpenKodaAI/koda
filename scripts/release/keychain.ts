/**
 * Puts the Developer ID of Apple into a keychain of its own, before anything is built (L29 §5.4). The
 * helpers of a Mac are signed with it before their hashes are taken, and electron-builder finds the
 * same one by `CSC_KEYCHAIN`. Left to itself, electron-builder names the password of the certificate
 * in the arguments of `security`, where every process of the computer can read it.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Env } from '../package/track.ts';

/** `security` with these arguments, or with `-i` and its commands as input. It gives what was said. */
export type Security = (args: readonly string[], input?: string) => string;

export const security: Security = (args, input) =>
  execFileSync('/usr/bin/security', args, {
    encoding: 'utf8',
    ...(input === undefined ? {} : { input }),
    stdio: ['pipe', 'pipe', 'ignore'],
  });

/** What stands between quotes for `security -i`, which knows no way to write a quote inside them. */
function quoted(name: string, value: string | undefined): string {
  if (!value) throw new Error(`${name} is not set`);
  if (/["\\\p{Cc}]/u.test(value))
    throw new Error(
      `${name} has a quote, a backslash or a line break. Export it with another one.`,
    );
  return `"${value}"`;
}

export interface Identity {
  CSC_KEYCHAIN: string;
  /** The SHA-1 of the certificate, by which `codesign` finds it. */
  KODA_SIGN_IDENTITY: string;
}

export function openKeychain(env: Env, password: string, run: Security): Identity {
  const folder = mkdtempSync(join(env['RUNNER_TEMP'] ?? tmpdir(), 'koda-keychain-'));
  const [path, certificate] = [join(folder, 'koda.keychain-db'), join(folder, 'certificate.p12')];
  const own = quoted('the password of the keychain', password);
  const given = quoted('MAC_CERT_PASSWORD', env['MAC_CERT_PASSWORD']);
  writeFileSync(certificate, Buffer.from(env['MAC_CERT_P12_BASE64'] ?? '', 'base64'), {
    mode: 0o600,
  });
  try {
    run(
      ['-i'],
      [
        `create-keychain -p ${own} "${path}"`,
        // It stays open for the six hours that a job has at most.
        `set-keychain-settings -lut 21600 "${path}"`,
        `unlock-keychain -p ${own} "${path}"`,
        `import "${certificate}" -k "${path}" -f pkcs12 -P ${given} -T /usr/bin/codesign`,
        `set-key-partition-list -S apple-tool:,apple:,codesign: -s -k ${own} "${path}"`,
        '',
      ].join('\n'),
    );
  } finally {
    rmSync(certificate, { force: true });
  }
  const before = [...run(['list-keychains', '-d', 'user']).matchAll(/"([^"]+)"/g)].map(
    ([, one = '']) => one,
  );
  run(['list-keychains', '-d', 'user', '-s', path, ...before]);
  // `security -i` says 0 after a command that failed, so this is the answer.
  const found = [
    ...run(['find-identity', '-v', '-p', 'codesigning', path]).matchAll(
      /\d+\) ([0-9A-F]{40}) "Developer ID Application: /g,
    ),
  ].map(([, hash = '']) => hash);
  const [identity] = found;
  if (identity === undefined || new Set(found).size !== 1)
    throw new Error(
      `MAC_CERT_P12_BASE64 has ${found.length} certificates of the kind "Developer ID Application" that work with MAC_CERT_PASSWORD, and it needs one`,
    );
  return { CSC_KEYCHAIN: path, KODA_SIGN_IDENTITY: identity };
}
