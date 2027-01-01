/** What has to be true before anything is built (L29 AC 11). */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Env } from '../package/track.ts';
import { channelOf, versionOf } from './names.ts';
import { KEY, PUBLIC_KEY, signed, type Signer } from './sign.ts';

export interface Begin {
  tag: string;
  /** `package.json`. */
  version: string;
  readme: string;
  env: Env;
  sign: Signer;
}

export function begin({ tag, version, readme, env, sign }: Begin) {
  if (versionOf(tag) !== version)
    throw new Error(`The tag is ${tag}, and package.json has the version ${version}`);
  const publicKey = env[PUBLIC_KEY];
  // Without it no installed Koda and no host could trust a file of this release (L29 §6).
  for (const name of [KEY, PUBLIC_KEY])
    if (!env[name])
      throw new Error(`There is no release without a key: ${name} is not set. See docs/release.md`);
  if (!publicKey || !readme.includes(publicKey))
    throw new Error(`README.md does not name the public key of ${PUBLIC_KEY}`);
  const folder = mkdtempSync(join(tmpdir(), 'koda-probe-'));
  try {
    const file = join(folder, 'probe');
    writeFileSync(file, tag);
    signed(sign, publicKey, file, `koda ${version} all probe`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  return { version, channel: channelOf(version) };
}

/** The secrets of L29 §5.4, by the system that they turn the signed track on for. */
export const SECRETS = {
  mac: [
    'MAC_CERT_P12_BASE64',
    'MAC_CERT_PASSWORD',
    'APPLE_API_KEY_P8',
    'APPLE_API_KEY_ID',
    'APPLE_API_ISSUER',
  ],
  windows: [
    'AZURE_TENANT_ID',
    'AZURE_CLIENT_ID',
    'AZURE_CLIENT_SECRET',
    'AZURE_SIGNING_ENDPOINT',
    'AZURE_SIGNING_ACCOUNT',
    'AZURE_SIGNING_PROFILE',
    'AZURE_SIGNING_PUBLISHER',
  ],
} as const;

/** `signed` for each system. Half a set is a mistake of whoever set it, so the release stops. */
export function tracks(env: Env): Record<keyof typeof SECRETS, 'true' | 'false'> {
  const signedOn = (system: keyof typeof SECRETS) => {
    const absent = SECRETS[system].filter((name) => !env[name]);
    if (absent.length === 0) return 'true';
    if (absent.length === SECRETS[system].length) return 'false';
    throw new Error(`The signed track of ${system} also needs ${absent.join(', ')}`);
  };
  return { mac: signedOn('mac'), windows: signedOn('windows') };
}
