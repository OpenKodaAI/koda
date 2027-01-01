import { readFileSync } from 'node:fs';
import { release } from 'node:os';
import { join } from 'node:path';
import { app, crashReporter, session } from 'electron';
import { BuildManifestSchema, type BuildManifest } from '@koda/contracts/build-manifest';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { realMainClock } from '../crash-history';
import { createCrashReports } from './index';
import type { Post } from './sender';

/**
 * Crashpad writes the dumps and never sends one (L29 §5.9.1). It has to start before the first
 * window and the Core, because it watches only what starts after it.
 */
export function startCrashpad(dataDir: string): void {
  if (dataDir !== app.getPath('userData')) app.setPath('crashDumps', join(dataDir, 'Crashpad'));
  crashReporter.start({ uploadToServer: false, submitURL: '' });
}

/** Absent in a build of a developer, which has the channel `dev` and no address of its own. */
export function manifestOf(): BuildManifest | undefined {
  const root = app.isPackaged ? process.resourcesPath : app.getAppPath();
  try {
    return BuildManifestSchema.parse(
      JSON.parse(readFileSync(join(root, 'resources', 'build-manifest.json'), 'utf8')),
    );
  } catch {
    return undefined;
  }
}

/** Over the proxy of the system, in a session of its own that keeps nothing (L03 §5.8). */
const post: Post = async (url, headers, body, signal) => {
  const own = session.fromPartition('koda-reports');
  own.setUserAgent(`Koda/${app.getVersion()}`, 'en');
  await own.setProxy({ mode: 'system' });
  const answer = await own.fetch(url, {
    ...{ method: 'POST', headers, body, signal },
    ...{ redirect: 'error', credentials: 'omit', cache: 'no-store' },
    bypassCustomProtocolHandlers: true,
  });
  const seconds = Number(answer.headers.get('retry-after') ?? Number.NaN);
  // Nobody reads the answer.
  await answer.body?.cancel();
  return {
    status: answer.status,
    ...(Number.isFinite(seconds) && seconds > 0 ? { retryAfterMs: seconds * 1_000 } : {}),
  };
};

export function desktopCrashReports(dataDir: string, log: (message: string) => void) {
  const manifest = manifestOf();
  const reports = createCrashReports({
    clock: realMainClock,
    dir: join(dataDir, 'crash'),
    crashpad: app.getPath('crashDumps'),
    run: {
      version: app.getVersion(),
      electron: process.versions.electron,
      node: process.versions.node,
      channel: manifest?.channel ?? 'dev',
      track: manifest?.signingTrack ?? 'dev',
      contractVersion: CONTRACT_VERSION,
      schemaVersion: manifest?.schemaVersion ?? null,
    },
    system: { platform: process.platform, release: release(), arch: process.arch },
    defaultDsn: manifest?.crashDefaultDsn,
    post,
    log,
  });
  void reports.deleteOldDumps().catch(() => log('old crash dumps were not deleted'));
  return reports;
}
