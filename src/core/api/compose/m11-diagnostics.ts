import { existsSync } from 'node:fs';
import { release, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as z from 'zod';
import { BuildManifestSchema } from '@koda/contracts/build-manifest';
import type { MainToCoreMessage } from '@koda/contracts/host-bridge';
import type { ReleaseServices } from '@koda/contracts/rpc/connection-service';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import {
  createCrashReporter,
  createDiagnosticsExport,
  createReleaseApp,
  createRemoval,
  spelledHome,
} from '../../diagnostics';
import { realFolder } from '../../kernel';
import type { Secrets, SecretRedactor } from '../../secrets';
import type { SettingsService } from '../../settings';
import { writeZip, type Storage } from '../../storage';
import { noHostBridge } from '../port-defaults';
import { manifestText } from './m11-build';
import type { Perf } from './m11-perf';
import type { Kernel } from './types';

const Manifest = z.object({
  channel: BuildManifestSchema.shape.channel,
  signingTrack: BuildManifestSchema.shape.signingTrack,
  crashDefaultDsn: BuildManifestSchema.shape.crashDefaultDsn,
});

/** What the packaging step wrote. Undefined: a build of a developer. */
function manifestOf(k: Kernel): z.infer<typeof Manifest> | undefined {
  try {
    const text = manifestText(k);
    return text === undefined ? undefined : Manifest.parse(JSON.parse(text));
  } catch {
    k.logger.warn('diagnostics.manifest_invalid');
    return undefined;
  }
}

/** The folder with the `package.json` of Koda: `app.asar`, or the checkout. */
function rootOfApp(): string {
  const start = dirname(fileURLToPath(import.meta.url));
  for (let dir = start; dirname(dir) !== dir; dir = dirname(dir))
    if (existsSync(join(dir, 'package.json'))) return dir;
  return start;
}

/** Crash reports, the export and the removal (L29 §5.9, §5.11). */
export function buildDiagnostics(
  k: Kernel,
  deps: {
    perf: Perf;
    redactor: SecretRedactor;
    secrets: Pick<Secrets, 'paths'>;
    settings: Pick<SettingsService, 'about'>;
    storage: Pick<Storage, 'removal'>;
    activeRuns(): number;
  },
) {
  const { clock, ids, ports } = k;
  const { layout } = k.opened;
  const { platform, arch, node, electron } = ports.runtime;
  const manifest = manifestOf(k);
  const bridge = ports.hostBridge ?? noHostBridge;
  const logger = k.logger.child({ module: 'diagnostics' });
  const home = ports.osUser.homeDir ?? '';
  const enabled = () => k.settings.get('diagnostics.crashUpload.enabled') === true;

  const crash = createCrashReporter({
    ...{ clock, ids, logger, enabled, safeMode: k.config.safeMode },
    outbox: ports.hostBridge && join(layout.crash, 'outbox'),
    root: rootOfApp(),
    build: {
      ...{ version: k.opened.appVersion, contractVersion: CONTRACT_VERSION },
      ...{ channel: manifest?.channel ?? 'dev', track: manifest?.signingTrack ?? 'dev' },
      schemaVersion: k.opened.schemaHead,
    },
    system: { platform, release: release(), arch: arch ?? process.arch, node, electron },
  });
  const removal = createRemoval({
    ...{ clock, logger, bridge, activeRuns: deps.activeRuns },
    forgetHosts: deps.storage.removal.hosts,
    revokeAll: deps.storage.removal.revokeAll,
    wipe: deps.storage.removal.wipe,
  });
  const app = createReleaseApp({
    ...{ crash, removal },
    exportDiagnostics: createDiagnosticsExport({
      ...{ clock, ids, logger, bridge, writeZip, monitor: deps.perf.monitor },
      about: () => Promise.resolve(deps.settings.about('local-desktop')),
      redact: (text) => deps.redactor.redact(text).text,
      homes() {
        if (home === '') return [];
        return [home, realFolder(home), spelledHome(home, tmpdir(), realFolder) ?? home];
      },
      dirs: {
        ...{ data: layout.root, logs: layout.logs, tmp: layout.tmp },
        dumps: join(layout.root, 'Crashpad'),
      },
      redeem: (token, clientId) => deps.secrets.paths.redeem(token, clientId),
    }),
    reports() {
      const own = k.settings.get('diagnostics.crashUpload.endpoint');
      const endpoint = typeof own === 'string' && own !== '' ? own : manifest?.crashDefaultDsn;
      return { enabled: enabled(), endpoint: endpoint ?? '' };
    },
    sender: ports.hostBridge && (() => bridge.call('crash.uploadStatus', {})),
    changeSeq: () => k.feed.head(),
  });
  return {
    services: { diagnostics: deps.perf.services, app } satisfies ReleaseServices,
    crashed: crash.crashed,
    /** Main says which client has no window. The uninstaller has asked already (R5291). */
    hostMessage(message: MainToCoreMessage): boolean {
      if (message.type !== 'attachClient' || message.windowId !== null) return false;
      if (message.principal === 'local-desktop') removal.noWindow(message.clientId);
      return true;
    },
  };
}
