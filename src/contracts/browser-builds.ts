import * as z from 'zod';

/**
 * `browserBuilds` of `resources/build-manifest.json` (L29 §5.10, L23 §5.1): the Chromium archives
 * that this version of Koda may install, for each `<os>-<arch>`. The release workflow writes it
 * (M11). A platform without an entry offers Chrome and Edge only.
 */
const HttpsUrl = z.url({ protocol: /^https$/, hostname: z.regexes.domain }).max(2_048);

export const BrowserBuildSchema = z.strictObject({
  /** The revision of the bundled `playwright-core`. */
  revision: z.string().regex(/^\d{1,8}$/),
  url: HttpsUrl,
  /** The same archive, attached to the release. */
  mirrorUrl: HttpsUrl,
  size: z.int().min(1).max(1_073_741_824),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type BrowserBuild = z.infer<typeof BrowserBuildSchema>;

export const BrowserBuildsSchema = z.partialRecord(
  z.templateLiteral([
    z.enum(['darwin', 'linux', 'win32']),
    z.literal('-'),
    z.enum(['x64', 'arm64']),
  ]),
  BrowserBuildSchema,
);
export type BrowserBuilds = z.infer<typeof BrowserBuildsSchema>;
