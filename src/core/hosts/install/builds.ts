import { createReadStream, existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import * as z from 'zod';
import {
  CoreBundlesSchema,
  HostHelpersSchema,
  type CoreBundles,
  type HostHelpers,
  type HostTarget,
} from '@koda/contracts/host-builds';
import { KodaError, type Logger } from '../../kernel';
import type { HelperName, HostBuilds } from './ports';

/** The names of the helpers, in the desktop app and on a host (L29 §5.2). */
export const HELPER_FILES: Record<HelperName, string> = {
  kodaHook: 'koda-hook',
  kodaNetbridge: 'koda-netbridge',
  kodaDesk: 'koda-desk',
  kodaWinsup: 'koda-winsup.exe',
  gitCredentialHelper: 'koda-git-credential.exe',
};

/** The other fields of the manifest belong to other modules. */
const Manifest = z.object({
  coreBundles: CoreBundlesSchema.default({}),
  hostHelpers: HostHelpersSchema.default({}),
  releasePublicKey: z.string().min(1).max(200).optional(),
});

export interface HostBuildsDeps {
  /** The resources of the app, the first one that has a manifest. */
  resourceDirs: readonly string[];
  /** `createPinnedDownload` of the egress proxy. */
  download(url: string, signal: AbortSignal): Promise<{ body: Readable; close(): Promise<void> }>;
  logger: Pick<Logger, 'warn'>;
}

/**
 * What this version of Koda may put on a host. A manifest that cannot be read counts as one
 * without entries, so nothing is installed: least of all without the signature it may ask for.
 */
export function openHostBuilds(deps: HostBuildsDeps): HostBuilds {
  const found = readManifest(deps);
  return {
    manifest: { coreBundles: found.coreBundles, hostHelpers: withMusl(found.hostHelpers) },
    ...(found.releasePublicKey === undefined ? {} : { releasePublicKey: found.releasePublicKey }),
    async download(url, size, signal) {
      const { body, close } = await deps.download(url, signal);
      const limited = atMost(size);
      body.once('error', () => limited.destroy(new KodaError('net.unreachable')));
      limited.once('close', () => void close());
      return body.pipe(limited);
    },
    helper(target, name) {
      const file = HELPER_FILES[name] + (target.startsWith('win32') ? exe(name) : '');
      const path = deps.resourceDirs
        .map((dir) => join(dir, 'host-helpers', builtFor(target), file))
        .find((candidate) => lstatSync(candidate, { throwIfNoEntry: false })?.isFile());
      return path === undefined
        ? Promise.reject(
            new KodaError('host.install_failed', { params: { step: 'upload', reason: 'missing' } }),
          )
        : Promise.resolve(createReadStream(path));
    },
  };
}

/** The programs for Linux are static, so a host with musl runs the same ones (L29 §5.2). */
const builtFor = (target: HostTarget) => target.replace('linux-musl-', 'linux-');

function withMusl(helpers: HostHelpers): HostHelpers {
  const { 'linux-x64': x64, 'linux-arm64': arm64 } = helpers;
  return {
    ...(x64 ? { 'linux-musl-x64': x64 } : {}),
    ...(arm64 ? { 'linux-musl-arm64': arm64 } : {}),
    ...helpers,
  };
}

const exe = (name: HelperName) => (HELPER_FILES[name].endsWith('.exe') ? '' : '.exe');

function readManifest({ resourceDirs, logger }: HostBuildsDeps): {
  coreBundles: CoreBundles;
  hostHelpers: HostHelpers;
  releasePublicKey?: string | undefined;
} {
  const file = resourceDirs
    .map((dir) => join(dir, 'build-manifest.json'))
    .find((path) => existsSync(path));
  if (file !== undefined) {
    try {
      return Manifest.parse(JSON.parse(readFileSync(file, 'utf8')));
    } catch {
      logger.warn('hosts.manifest_invalid');
    }
  }
  return { coreBundles: {}, hostHelpers: {} };
}

/** Ends a body that is longer than what was asked for. The reader checks the hash. */
function atMost(size: number): Transform {
  let bytes = 0;
  return new Transform({
    transform(chunk: Buffer, _, done) {
      bytes += chunk.length;
      if (bytes > size) done(new KodaError('net.too_large'));
      else done(null, chunk);
    },
  });
}
