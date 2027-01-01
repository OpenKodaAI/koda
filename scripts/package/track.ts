/**
 * The two tracks of L29 §5.4. Without the variables of its platform a build is unsigned, which is a
 * complete way to ship. Half a set is a mistake of whoever set it, so the build stops.
 */
import type { Platform } from './binaries.ts';

export const SIGNING_VARIABLES: Readonly<Record<Platform, readonly string[]>> = {
  // `scripts/release` makes the keychain from the certificate and its password.
  darwin: ['CSC_KEYCHAIN', 'APPLE_API_KEY_P8', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'],
  win32: [
    'AZURE_TENANT_ID',
    'AZURE_CLIENT_ID',
    'AZURE_CLIENT_SECRET',
    // No secrets: the names of the account and of what it signs with.
    'AZURE_SIGNING_ENDPOINT',
    'AZURE_SIGNING_ACCOUNT',
    'AZURE_SIGNING_PROFILE',
    'AZURE_SIGNING_PUBLISHER',
  ],
  // Linux has no signature of the system. The release key signs the AppImage and the feed later, in a job
  // that runs no build, so the packing only hears that it will (R5480).
  linux: ['KODA_RELEASE_SIGNED', 'KODA_RELEASE_PUBLIC_KEY'],
};

export type Track = 'signed' | 'unsigned';
export type Env = Readonly<Record<string, string | undefined>>;

export function trackOf(platform: Platform, env: Env): Track {
  const names = SIGNING_VARIABLES[platform];
  // The public key goes into every manifest, so alone it asks for nothing.
  const set = names.filter((name) => env[name]);
  if (set.filter((name) => name !== 'KODA_RELEASE_PUBLIC_KEY').length === 0) return 'unsigned';
  const absent = names.filter((name) => !env[name]);
  if (absent.length > 0)
    throw new Error(`The signed track of ${platform} also needs ${absent.join(', ')}`);
  return 'signed';
}
