import * as z from 'zod';

/**
 * `coreBundles` and `hostHelpers` of `resources/build-manifest.json` (L29 §2, L24b §5.13): what
 * this version of Koda may put on a host. The size and the hash are the whole check on a build
 * without a signature, so a target without an entry is never installed.
 */
const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
export const PinnedFileSchema = z.strictObject({
  size: z.int().min(1).max(1_073_741_824),
  sha256: Sha256,
});
export const HostTargetSchema = z.templateLiteral([
  z.enum(['darwin', 'linux', 'linux-musl', 'win32']),
  z.literal('-'),
  z.enum(['x64', 'arm64']),
]);

export const CoreBundleSchema = PinnedFileSchema.extend({
  url: z.url({ protocol: /^https$/, hostname: z.regexes.domain }).max(2_048),
});
/** `portable` runs on the Node of a POSIX host that has no bundle of its own (L24b §5.29). */
export const CoreBundlesSchema = z.partialRecord(
  z.union([HostTargetSchema, z.literal('portable')]),
  CoreBundleSchema,
);

export const HostHelpersSchema = z.partialRecord(
  HostTargetSchema,
  z.strictObject({
    kodaHook: PinnedFileSchema,
    gitCredentialHelper: PinnedFileSchema.optional(),
    kodaDesk: PinnedFileSchema.optional(),
    /** Windows: starts and stops what must outlive the connection (L24b §5.30). */
    kodaWinsup: PinnedFileSchema.optional(),
    /** Linux: the way out of a sandbox without a network (L24b §5.7). */
    kodaNetbridge: PinnedFileSchema.optional(),
  }),
);
export type PinnedFile = z.infer<typeof PinnedFileSchema>;
export type HostTarget = z.infer<typeof HostTargetSchema>;
export type CoreBundles = z.infer<typeof CoreBundlesSchema>;
export type HostHelpers = z.infer<typeof HostHelpersSchema>;
