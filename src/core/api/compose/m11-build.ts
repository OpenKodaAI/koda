import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BuildManifestSchema } from '@koda/contracts/build-manifest';
import { resourceDirs } from '../../catalogue';
import { localBuildInfo, type BuildInfo } from '../../settings';
import type { Kernel } from './types';

/** What the packaging step wrote (L29 §2). Undefined: a build of a developer. */
export function manifestText(k: Kernel): string | undefined {
  const dirs = k.ports.resourcesDir ? [k.ports.resourcesDir] : resourceDirs(import.meta.url);
  const file = dirs.map((dir) => join(dir, 'build-manifest.json')).find((path) => existsSync(path));
  return file === undefined ? undefined : readFileSync(file, 'utf8');
}

/** `app.about` (L26 §5.10): the build as its manifest says, and the versions of this process. */
export function buildInfo(k: Kernel): BuildInfo {
  const local = localBuildInfo({
    ...k.ports.runtime,
    version: k.opened.appVersion,
    schemaHead: k.opened.schemaHead,
  });
  try {
    const text = manifestText(k);
    if (text === undefined) return local;
    const { commit, buildDate, channel, signingTrack, updateMode } = BuildManifestSchema.parse(
      JSON.parse(text),
    );
    return { ...local, commit, buildDate, channel, signingTrack, updateMode };
  } catch {
    // Nothing of a broken file is shown as true.
    k.logger.warn('build.manifest_invalid');
    return local;
  }
}
