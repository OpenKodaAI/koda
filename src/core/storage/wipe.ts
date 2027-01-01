import { existsSync, lstatSync, readdirSync, rmSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import * as z from 'zod';
import {
  WIPE_RESULTS_MAX,
  WipeStepResultSchema,
  type WipeStepResult,
} from '@koda/contracts/entities/storage';
import { EVENT_PAYLOAD_MAX_BYTES } from '@koda/contracts/events';
import { KodaError, asKodaError, toIso, type Clock, type Logger } from '../kernel';
import type { StorageLayout } from './layout';
import type {
  CoreRestart,
  FaultPoint,
  StorageBridge,
  SecretsForStorage,
  WipeOutcome,
  WipeParticipants,
} from './ports';
import { writeMarker } from './replace';
import type { ReplacementGuard } from './replace-guard';
import type { RunTemp } from './run-temp';
import { attempt, deleteDataDirEntries } from './wipe-paths';

/**
 * Fits `results` into the `storage.wiped` payload (L02 §3): at most 256 rows and 16 KiB; failed
 * rows first; when rows are left out the last row is `{ step: 'truncated', target: '<n>', ok }`.
 */
export function truncateResults(
  results: readonly WipeStepResult[],
  maxBytes = EVENT_PAYLOAD_MAX_BYTES,
): WipeStepResult[] {
  const ordered = [...results.filter((r) => !r.ok), ...results.filter((r) => r.ok)];
  const fits = (rows: readonly WipeStepResult[]) =>
    rows.length <= WIPE_RESULTS_MAX && JSON.stringify({ results: rows }).length <= maxBytes;
  if (fits(ordered)) return ordered;
  let kept = ordered.slice(0, WIPE_RESULTS_MAX - 1);
  const withMarker = (rows: WipeStepResult[]) => [
    ...rows,
    { step: 'truncated', target: String(ordered.length - rows.length), ok: true },
  ];
  while (kept.length > 0 && !fits(withMarker(kept))) kept = kept.slice(0, -1);
  return withMarker(kept);
}

export interface WipeDeps {
  clock: Clock;
  logger: Logger;
  layout: StorageLayout;
  bridge: StorageBridge;
  mcpRoot?: () => string;
  participants: WipeParticipants;
  vault: SecretsForStorage | undefined;
  workspaceFolder: () => Promise<string>;
  /** `<OS temp>/koda-<instance8>/` (L02 §5.1), deleted in step 7. */
  runTemp: Pick<RunTemp, 'remove'>;
  /** Stops this module's own work (job runner) in step 1; resolves once a running job returned. */
  stopStorage: () => Promise<void>;
  /** One replacement at a time (`replace-guard.ts`). */
  guard: ReplacementGuard;
  restart: CoreRestart;
  /** Names the Keychain item of the guardrail anchor. */
  instanceId(): string | undefined;
  /** Crash injection (tests): `wipe.afterDeletions`. */
  fault?: FaultPoint;
}

/**
 * Each participant owns its per-item limits (5 s per hook or grant, 10 s per host, §5.11); storage
 * bounds the whole call, so a participant that never answers cannot hold the wipe.
 */
export const WIPE_PARTICIPANT_MAX_MS = 60_000;

/** A participant's outcome, each row checked against the contract (rows are not trusted). */
async function participant(
  deps: Pick<WipeDeps, 'clock'>,
  step: string,
  target: string,
  fn: (() => Promise<WipeOutcome>) | undefined,
): Promise<WipeStepResult[]> {
  if (!fn) return [];
  let cancel: (() => void) | undefined;
  const timeout = new Promise<never>((_, reject) => {
    cancel = deps.clock.setTimer(WIPE_PARTICIPANT_MAX_MS, () =>
      reject(new KodaError('rpc.timeout', { detail: `${step}:${target}` })),
    );
  });
  try {
    const rows = await Promise.race([fn(), timeout]);
    const parsed = z.array(WipeStepResultSchema).max(WIPE_RESULTS_MAX).safeParse(rows);
    if (!parsed.success) return [{ step, target, ok: false, errorKey: 'core.internal' }];
    return parsed.data;
  } catch (error) {
    return [{ step, target, ok: false, errorKey: asKodaError(error).code }];
  } finally {
    cancel?.();
  }
}

export interface WipeOptions {
  alsoWorkspaceFiles: boolean;
  /** Steps 2 to 4 are done (`app.prepareRemoval`, L29 §5.11), and these are their rows. */
  revoked?: WipeOutcome;
}

/** Steps 2 and 3: vendor hooks first, then OAuth grants (storage-secrets #21), then the devices. */
export async function revokeAll(
  deps: Pick<WipeDeps, 'clock' | 'participants'>,
): Promise<WipeStepResult[]> {
  const p = deps.participants;
  return [
    ...(await participant(deps, 'revoke', 'vendor-hooks', p.removeVendorHooks)),
    ...(await participant(deps, 'revoke', 'mcp', p.mcpRevokeAll)),
    ...(await participant(deps, 'revoke', 'integrations', p.integrationsRevokeAll)),
    ...(await participant(deps, 'devices', 'remote-devices', p.devicesRevokeAll)),
  ];
}

/** Step 4: what the hosts have of this computer (L24b §5.23). */
export const wipeHosts = (deps: Pick<WipeDeps, 'clock' | 'participants'>) =>
  participant(deps, 'hosts', 'remote-hosts', deps.participants.hostsWipeRemoteData);

/**
 * `storage.wipe` (L02 §5.11) after the native confirm. Steps 2–6 are best effort, each outcome a
 * row of `results`. Step 7 deletes every data-dir path but the database, the lock and today's
 * log; the database itself is deleted and recreated at the restart, before it opens (the
 * committed marker carries `results` into the fresh database's `storage.wiped` event).
 */
export async function runWipe(deps: WipeDeps, options: WipeOptions): Promise<WipeStepResult[]> {
  // A restore in flight is refused at once; an import runs as a job and is awaited below.
  if (deps.guard.running() === 'restore') deps.guard.check('wipe');
  // 1. Stop work: no new job, and the one in flight (an import, an export) returns first.
  await deps.stopStorage();
  return deps.guard.run('wipe', () => wipeSteps(deps, options));
}

/**
 * A person can delete everything because the disk is full. Then what Koda makes again by itself goes
 * first, and gives the block that the marker needs (R5752).
 */
function commitWipe(layout: StorageLayout): void {
  const start = () => writeMarker(layout, { op: 'wipe', phase: 'started', results: [] });
  try {
    start();
  } catch (error) {
    if (asKodaError(error).code !== 'storage.disk_full') throw error;
    for (const dir of [layout.tmp, layout.cache, layout.blobsTmp])
      attempt('delete', dir, () => rmSync(dir, { recursive: true, force: true }));
    start();
  }
}

async function wipeSteps(deps: WipeDeps, options: WipeOptions): Promise<WipeStepResult[]> {
  const { participants: p, layout } = deps;
  const fault = async (point: string) => deps.fault?.(point);
  // The commit point comes first: from here a restart finishes the deletions and drops the
  // database whatever happens below (L02 §5.11 M1).
  commitWipe(layout);
  const results: WipeStepResult[] = [];
  if (p.stopWork)
    results.push(
      ...(await participant(deps, 'stop', 'work', async () => {
        await p.stopWork?.();
        return [{ step: 'stop', target: 'work', ok: true }];
      })),
    );
  // 2. Hooks and grants. 3. Paired devices. 4. Remote hosts.
  results.push(...(options.revoked ?? [...(await revokeAll(deps)), ...(await wipeHosts(deps))]));
  // 5. Login item and wake timers.
  for (const method of ['loginItem.remove', 'power.cancelAllWakes'] as const) {
    try {
      const res = await deps.bridge.call(method, {});
      results.push({ step: 'os', target: method, ok: res.ok });
    } catch (error) {
      results.push({ step: 'os', target: method, ok: false, errorKey: asKodaError(error).code });
    }
  }
  // 6. Workspace files, on request.
  if (options.alsoWorkspaceFiles) {
    results.push(...(await participant(deps, 'workspace', 'worktrees', p.removeWorktrees)));
    const agents = join(await deps.workspaceFolder(), 'agents');
    results.push(
      attempt('workspace', 'agents', () => rmSync(agents, { recursive: true, force: true })),
    );
  }
  // 7. The vault forgets its key; every data-dir path but the database, lock and logs goes.
  if (deps.vault) {
    try {
      await deps.vault.forget();
    } catch (error) {
      deps.logger.warn('vault forget failed', { code: asKodaError(error).code });
    }
  }
  results.push(...(await deleteAnchor(deps)));
  results.push(...deleteDataDirEntries(layout.root, deps.mcpRoot));
  const today = toIso(deps.clock.now()).slice(0, 10);
  results.push(
    attempt('delete', 'logs', () => {
      clearLogs(layout.logs, today);
    }),
  );
  results.push(
    attempt('delete', 'run-temp', () => {
      deps.runTemp.remove();
    }),
  );
  // 8. Fresh database at the restart (new instance.id and data.epoch), with `storage.wiped`.
  results.push({ step: 'database', target: 'koda.db', ok: true });
  await fault('wipe.afterDeletions');
  const fitted = truncateResults(results);
  writeMarker(layout, { op: 'wipe', phase: 'done', results: fitted });
  deps.restart.request('wipe');
  return fitted.length <= WIPE_RESULTS_MAX ? fitted : fitted.slice(0, WIPE_RESULTS_MAX);
}

/** Step 7: the guardrail anchor in the Keychain of macOS. Elsewhere it is in the database. */
async function deleteAnchor(deps: WipeDeps): Promise<WipeStepResult[]> {
  const row = { step: 'os', target: 'vault.anchorDelete' } as const;
  try {
    const instanceId = deps.instanceId();
    if (instanceId === undefined) return [];
    const answer = await deps.bridge.call('vault.anchorDelete', { instanceId });
    return 'unsupported' in answer ? [] : [{ ...row, ok: true }];
  } catch (error) {
    const { code } = asKodaError(error);
    return code === 'core.no_host' ? [] : [{ ...row, ok: false, errorKey: code }];
  }
}

function clearLogs(logs: string, today: string) {
  if (!existsSync(logs)) return;
  if (!lstatSync(logs).isDirectory()) throw new KodaError('storage.dir_unavailable');
  for (const name of readdirSync(logs)) {
    const path = join(logs, name);
    const stat = lstatSync(path);
    // An alias must never truncate a file outside this profile.
    if (name.includes(today) && stat.isFile() && stat.nlink === 1) truncateSync(path, 0);
    else rmSync(path, { recursive: true, force: true });
  }
}
