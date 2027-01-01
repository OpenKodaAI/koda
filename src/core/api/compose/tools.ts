import { existsSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { win32 } from 'node:path';
import type { CoveredReader, Secrets } from '../../secrets';
import type { Storage } from '../../storage';
import {
  FIXTURE_TOOL_DATA,
  createToolsModule,
  type RegistryDeps,
  nativeDefinitionRow,
  specFromFixture,
  type DynamicToolSource,
  type ToolBlobs,
  type ToolCoveredWrites,
  type ToolPermission,
  type ToolPermissionRow,
  type ToolsModule,
} from '../../tools';
import type { ConversationsFacade } from '../routes/conversations';
import type { CoveredSigning, Row } from './covered';
import type { Kernel } from './types';

/**
 * Step 5 of the M3 breakdown §2.5 (T): the tools module — registry (definitions upserted at boot,
 * L08 AC 1), result store over L02 blobs, background jobs, and the facade of `tools.*`,
 * `toolCalls.*` and `shellJobs.*`. The pipeline is built by the runner once S, G and A are composed
 * (`tools.pipeline(ports)`).
 */
export function createTools(
  k: Kernel,
  deps: {
    secrets: Secrets;
    storage: Storage;
    signing: CoveredSigning;
    dynamic?: DynamicToolSource;
    offered?: RegistryDeps['offered'];
    divert?: RegistryDeps['divert'];
    /** Variables that a person declared for the shell of this run. */
    shellEnv?(runId: string): Record<string, string>;
  },
): ToolsModule {
  const tools = createToolsModule({
    ...(deps.dynamic ? { dynamic: deps.dynamic } : {}),
    ...(deps.offered ? { offered: deps.offered } : {}),
    ...(deps.divert ? { divert: deps.divert } : {}),
    ...(deps.shellEnv ? { shellEnv: deps.shellEnv } : {}),
    db: k.db,
    feed: k.feed,
    events: k.events,
    settings: k.settings,
    clock: k.clock,
    ids: k.ids,
    redactor: deps.secrets.redactor,
    covered: toolCoveredWrites(k, deps.signing, deps.secrets.rowMac.reader),
    blobs: toolBlobsOf(deps.storage),
    dataDir: k.opened.layout.root,
    env: process.env,
    platform: process.platform,
    ...localShell(process.platform, process.env, existsSync),
    // Test builds only (M3 breakdown §2.6): a fixture tool of every risk class for scripted runs.
    extraSpecs: __KODA_TEST_HOOKS__
      ? FIXTURE_TOOL_DATA.map((tool) => specFromFixture(tool, (code) => process.exit(code)))
      : [],
  });
  // Keep a lost native restriction across restart. The next sync would otherwise see a new
  // tool and enable it. Rebuild only code-owned definitions, never a dropped integration.
  const entry = deps.secrets.coveredRows.get('tool_definitions');
  if (entry) {
    entry.restoresDeleted = (row) => row.enabled === 0 || row.classes_override !== null;
    entry.restoreRow = (_conn, known) => {
      const spec = tools.registry.spec(String(known.name));
      if (!spec) return null;
      return { ...nativeDefinitionRow(spec, k.clock.now()), ...known };
    };
  }
  // Boot runs its synchronous part now (definitions upserted, jobs of a previous Core marked lost)
  // so the first `tools.list` already answers; the trash purge finishes in the background.
  void tools.boot().catch((error: unknown) => k.logger.warn('tools boot failed', { error }));
  k.bus.on('core.stopping', () => tools.close());
  return tools;
}

/**
 * The program the `shell` tool runs a line with (L08 §5.10 "Shell behaviour"): POSIX `/bin/bash
 * -c` (`/bin/sh` where bash is absent); Windows `pwsh -NoProfile -NonInteractive -Command`, or
 * Windows PowerShell (`powershell.exe`, always present) where PowerShell 7 is not on `PATH`.
 */
export function localShell(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
  exists: (path: string) => boolean,
): { shellPath: string; shellArgs: readonly string[] } {
  if (platform !== 'win32') {
    return { shellPath: exists('/bin/bash') ? '/bin/bash' : '/bin/sh', shellArgs: ['-c'] };
  }
  const shellArgs = ['-NoProfile', '-NonInteractive', '-Command'];
  const path = env['PATH'] ?? env['Path'] ?? '';
  for (const dir of path.split(';')) {
    const pwsh = dir ? win32.join(dir, 'pwsh.exe') : '';
    if (pwsh && exists(pwsh)) return { shellPath: pwsh, shellArgs };
  }
  const root = env['SystemRoot'] ?? env['SYSTEMROOT'] ?? 'C:\\Windows';
  const legacy = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return { shellPath: exists(legacy) ? legacy : 'powershell.exe', shellArgs };
}

/**
 * L03 §5.14 through M's row MAC (`compose/covered.ts`): a widening signs the stored row, a
 * narrowing while locked goes to the overlay and is read back with the row until M merges it.
 */
export function toolCoveredWrites(
  k: Pick<Kernel, 'db'>,
  signing: CoveredSigning,
  reader?: Pick<CoveredReader, 'effective' | 'effectiveMany'>,
): ToolCoveredWrites {
  const batch = reader?.effectiveMany;
  function permission(read: Row | null): ToolPermission | null {
    if (read === null) return null;
    const override = read.classes_override;
    return {
      classesOverride: typeof override === 'string' ? override : null,
      enabled: read.enabled === 1 ? 1 : 0,
    };
  }
  const overlayRows = k.db.conn.prepare(
    `select col, value from guardrail_narrowings
      where tbl = 'tool_definitions' and row_key = ? order by id`,
  );
  return {
    vaultUnlocked: () => signing.unlocked(),
    checkMissing: () => {
      signing.missing('tool_definitions');
    },
    prepare: (change) =>
      signing.prepare([
        { table: change.table, key: change.key, op: 'update', values: change.values },
      ]),
    rowMac: (tx, key, _canonical, ticket) => {
      signing.signStored(tx, 'tool_definitions', key, ticket);
    },
    narrow: (tx, key, column, value) =>
      signing.narrowLocked(
        tx,
        'tool_definitions',
        key,
        { [column]: column === 'enabled' ? Number(value) : value },
        'local-desktop',
      ),
    ...(reader
      ? {
          effective: (row: ToolPermissionRow) =>
            permission(reader.effective('tool_definitions', { ...row })),
        }
      : {}),
    ...(batch
      ? {
          effectiveMany: (rows: readonly ToolPermissionRow[]) =>
            batch('tool_definitions', rows).map(permission),
        }
      : {}),
    overlay(key) {
      const rows = overlayRows.all(key) as { col: string; value: string }[];
      if (rows.length === 0) return null;
      const out: { classesOverride?: string; enabled?: string } = {};
      for (const row of rows) {
        const value: unknown = JSON.parse(row.value);
        if (row.col === 'classes_override' && typeof value === 'string')
          out.classesOverride = value;
        if (row.col === 'enabled' && (typeof value === 'number' || typeof value === 'string')) {
          out.enabled = String(value);
        }
      }
      return out;
    },
  };
}

function toolBlobsOf(storage: Storage): ToolBlobs {
  const { blobs } = storage;
  return {
    put: async (bytes, owner) => ({
      id: (await blobs.put(bytes, owner, { mime: 'text/plain' })).id,
    }),
    size: (id) => blobs.info(id)?.sizeBytes ?? null,
    async read(id, offset, length) {
      const handle = await open(blobs.pathOf(id), 'r');
      try {
        const buffer = new Uint8Array(length);
        const { bytesRead } = await handle.read(buffer, 0, length, offset);
        return buffer.subarray(0, bytesRead);
      } finally {
        await handle.close();
      }
    },
  };
}

/**
 * L08 §5.6, AC 12 (adv-m3 tools #14): archiving a conversation kills the background jobs of its
 * sessions — their dev servers stop and their ports leave the `web_fetch` loopback exception.
 * Deleting one does the same: nobody could see or stop its jobs any more (R5582). Wraps both methods
 * of the conversations facade; the jobs are killed once the change committed.
 */
export function killJobsOnArchive<F extends ConversationsFacade>(
  k: Pick<Kernel, 'db' | 'logger'>,
  facade: F,
  jobs: Pick<ToolsModule['jobs'], 'killForSession'>,
): F {
  const sessionsOf = k.db.conn.prepare('select id from sessions where conversation_id = ?').pluck();
  const kill = (conversationId: string) => {
    for (const sessionId of sessionsOf.all(conversationId) as string[]) {
      try {
        jobs.killForSession(sessionId);
      } catch (error) {
        k.logger.warn('jobs of an archived session not killed', { error });
      }
    }
  };
  return {
    ...facade,
    async archive(input, principal) {
      const result = await facade.archive(input, principal);
      kill(input.id);
      return result;
    },
    async remove(id, principal) {
      const result = await facade.remove(id, principal);
      kill(id);
      return result;
    },
  };
}
