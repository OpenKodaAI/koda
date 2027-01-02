import * as z from 'zod';
import { BrowserBuildsSchema } from './browser-builds';
import { CoreBundlesSchema, HostHelpersSchema } from './host-builds';

/**
 * `resources/build-manifest.json` (L29 §2): what the packaging step knows about this build. The
 * packaging scripts write it with this schema and the app reads it with the same one. What a build
 * does not have is absent, never invented.
 */
const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const HttpsUrl = z.url({ protocol: /^https$/, hostname: z.regexes.domain }).max(2_048);
const Version = z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,64})?$/);

/** One archive of `resources/managed-runtimes.json` (L29 §5.10). */
export const ManagedRuntimeSchema = z.strictObject({
  kind: z.enum(['node', 'uv']),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  os: z.enum(['darwin', 'win32', 'linux', 'linux-musl']),
  arch: z.enum(['x64', 'arm64']),
  url: HttpsUrl,
  mirrorUrl: HttpsUrl.optional(),
  bytes: z.int().min(1).max(1_073_741_824),
  sha256: Sha256,
  compatibility: z.literal('macos-13.0-13.4').optional(),
});

/**
 * The parts that every package carries, as paths under `resources/` of the app: the notices of the
 * software of others, the app of the phone and each helper for a host (L29 §5.2). The app itself starts copies of the ones for its system.
 */
export const PackagePartSchema = z.enum([
  'THIRD_PARTY_NOTICES.txt',
  'pwa/index.html',
  'pwa/frame.html',
  'host-helpers/linux-x64/koda-hook',
  'host-helpers/linux-x64/koda-netbridge',
  'host-helpers/linux-x64/koda-desk',
  'host-helpers/linux-arm64/koda-hook',
  'host-helpers/linux-arm64/koda-netbridge',
  'host-helpers/linux-arm64/koda-desk',
  'host-helpers/win32-x64/koda-hook.exe',
  'host-helpers/win32-x64/koda-git-credential.exe',
  'host-helpers/win32-x64/koda-desk.exe',
  'host-helpers/win32-x64/koda-winsup.exe',
  'host-helpers/win32-arm64/koda-hook.exe',
  'host-helpers/win32-arm64/koda-git-credential.exe',
  'host-helpers/win32-arm64/koda-desk.exe',
  'host-helpers/win32-arm64/koda-winsup.exe',
  'host-helpers/darwin-x64/koda-hook',
  'host-helpers/darwin-x64/koda-desk',
  'host-helpers/darwin-arm64/koda-hook',
  'host-helpers/darwin-arm64/koda-desk',
  'addons/koda-keychain.node',
  'addons/koda-guide.node',
]);
/** The parts of a package for a system. Main loads the addons itself, and only macOS has any. */
export const packageParts = (platform: string): PackagePart[] =>
  PackagePartSchema.options.filter((part) => platform === 'darwin' || !part.startsWith('addons/'));
export const MissingPartSchema = z.strictObject({
  part: PackagePartSchema,
  reason: z.enum([
    /** Nobody has written the program for this system. */
    'program_not_written',
    /** The program is there and no job builds it for this system and processor. */
    'target_not_built',
    /** Somebody packed on their own computer and said so. Never on a signed track. */
    'developer_build',
  ]),
});

export const SigningTrackSchema = z.enum(['signed', 'unsigned']);
export const PackagedUpdateModeSchema = z.enum(['install', 'notify', 'off']);

export const BuildManifestSchema = z
  .strictObject({
    version: Version,
    /** The full id of the commit. */
    commit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
    /** The time of the commit, so that one commit gives one manifest. */
    buildDate: z.iso.datetime(),
    channel: z.enum(['stable', 'beta']),
    platform: z.enum(['darwin', 'linux', 'win32']),
    arch: z.enum(['x64', 'arm64']),
    signingTrack: SigningTrackSchema,
    /** Of the AppImage on Linux. The app lowers it to `notify` when it came from a `deb`. */
    updateMode: PackagedUpdateModeSchema,
    contractVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
    /** The newest migration (L02). */
    schemaVersion: z.string().regex(/^\d{14}_[a-z0-9_]{1,64}$/),
    coreBundles: CoreBundlesSchema,
    hostHelpers: HostHelpersSchema,
    /** The same rows as the file: one kind has more than one version (R5096). */
    managedRuntimes: z.array(ManagedRuntimeSchema).min(1).max(64),
    browserBuilds: BrowserBuildsSchema.optional(),
    /** The minisign key of the releases. Absent until the owner has one (R4475). */
    releasePublicKey: z.string().min(1).max(200).optional(),
    crashDefaultDsn: HttpsUrl.optional(),
    /** The gaps that this build was allowed to have. The smoke run compares them with the files. */
    missingParts: z.array(MissingPartSchema).max(PackagePartSchema.options.length),
  })
  .refine(({ signingTrack, updateMode }) => signingTrack === 'signed' || updateMode !== 'install', {
    path: ['updateMode'],
    message: 'only a signed build installs its own updates',
  });
export type BuildManifest = z.infer<typeof BuildManifestSchema>;
export type PackagePart = z.infer<typeof PackagePartSchema>;
export type MissingPart = z.infer<typeof MissingPartSchema>;
export type ManagedRuntime = z.infer<typeof ManagedRuntimeSchema>;
