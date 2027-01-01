import { serverRemoval } from './removal';
import { editNamespace } from './namespace';
import { createInstallations, discard } from './installation';
import {
  McpServerIdSchema,
  McpDraftSchema,
  type McpServerDraft,
} from '@koda/contracts/entities/mcp';
import { KodaError } from '../../kernel';
import { createKeyedMutex } from '../../storage';
import { accountSessions } from './accounts';
import { managedRuntimePin } from '../runtime-pins';
import { type LaunchManager, type McpLauncherDeps } from './ports';
import { createRuntimeManager } from './runtime';
import { createLifecycle, errorOf } from './lifecycle';
import { createImports } from './imports';
import { createRegistry } from './registry';
import { endpointUrl, privateValues, type ImportedValues } from './fields';
import {
  readServer,
  requireOwner,
  serverDetails,
  serverView,
  saveServer,
  storeServer,
  acceptServer,
  serverRecord,
  type Server,
} from './records';
import { prepare, patchDraft, type Preview } from './prepare';
import { summary } from './views';
import { invalid } from './review';
export type { AccountBinding, LaunchManager, McpLauncherDeps, HostLaunch } from './ports';

export function createMcpLauncher(deps: McpLauncherDeps): LaunchManager {
  const { db, feed } = deps;
  const closing = new AbortController();
  const signal = (other?: AbortSignal) =>
    other ? AbortSignal.any([closing.signal, other]) : closing.signal;
  const lock = createKeyedMutex();
  const runtime = createRuntimeManager({
    ...deps,
    pin: (kind) => managedRuntimePin(kind, deps.target),
    stopRuntime: (kind): Promise<string[]> => life.stopRuntime(kind),
  });
  const d = { ...deps, runtime, installations: createInstallations() };
  const life = createLifecycle(d);
  const registry = createRegistry(d);
  const row = (id: string) => readServer(d, id);
  const view = (id: string) => serverView(d, row(id), life.state(id));
  const result = (id: string) => ({ value: view(id), changeSeq: feed.head() });
  function managed(id: string) {
    const current = row(id);
    if (current.accountId) throw new KodaError('rpc.forbidden');
    return current;
  }
  async function persist(prepared: Awaited<ReturnType<typeof prepare>>, current?: Server) {
    const { row, preview } = prepared;
    if (current) await editNamespace(d, current, row, (tx) => storeServer(tx, d, row, current));
    else saveServer(d, row);
    if (preview && !row.config.runInstallScripts) {
      // The one from before may be on another computer, so it never serves this review.
      await d.installations.remember(row.id, preview).catch(() => d.installations.drop(row.id));
      prepared.preview = undefined;
    } else if (current) await d.installations.drop(row.id);
    return result(row.id);
  }
  async function create(
    draft: McpServerDraft,
    values: ImportedValues,
    source: string | undefined,
    abort: AbortSignal,
  ) {
    requireOwner(db, draft.scope);
    const prepared = await prepare(d, draft, abort, { values, ...(source ? { source } : {}) });
    try {
      return await lock.run(prepared.row.id, () => persist(prepared));
    } finally {
      await discard(prepared.preview);
    }
  }
  const imports = createImports(d, create);
  async function start(id: string) {
    const s = row(id);
    if (s.accepted !== s.hash) throw new KodaError('mcp.consent_required');
    if (life.state(id)?.status === 'error') await life.stop(id);
    const lease = await life.acquire(id, 'use');
    lease.release();
    return result(id);
  }
  function oauth(id: string) {
    const s = managed(id);
    requireOwner(db, s.config.scope);
    if (s.hash !== s.accepted) throw new KodaError('mcp.consent_required');
    if (s.config.authKind !== 'oauth' || !s.config.url) invalid();
    return s;
  }
  async function invalidate(id: string) {
    await life.stop(id);
  }
  const launcher: LaunchManager = {
    ...accountSessions(d, life.stop, signal),
    listServers({ scope, cursor, limit = 100 }) {
      const ids = db.conn
        .prepare('SELECT id FROM mcp_servers WHERE id>? ORDER BY id')
        .pluck()
        .all(cursor ?? '') as string[];
      const matches = ids.filter(
        (id) => !scope || JSON.stringify(row(id).config.scope) === JSON.stringify(scope),
      );
      const items = matches.slice(0, limit).map(view);
      return { items, nextCursor: matches.length > limit ? (items.at(-1)?.id ?? null) : null };
    },
    getServer: ({ id }) => serverDetails(d, row(id), life.state(id)),
    createServer: (input, caller) => {
      const { idempotencyKey: _key, ...draft } = input;
      return create(McpDraftSchema.parse(draft), {}, undefined, signal(caller.signal));
    },
    updateServer: ({ id, patch, expectedConfigHash }, caller) =>
      lock.run(id, async () => {
        const current = managed(id);
        if (expectedConfigHash !== undefined && expectedConfigHash !== current.hash)
          throw new KodaError('mcp.hash_stale');
        const draft = patchDraft(current, patch);
        requireOwner(db, current.config.scope);
        requireOwner(db, draft.scope);
        const prepared = await prepare(d, draft, signal(caller.signal), {
          prior: current,
        });
        try {
          return await life.mutate(id, async () => {
            if (
              current.config.authKind === 'oauth' &&
              (current.config.url !== prepared.row.config.url ||
                current.config.urlRef !== prepared.row.config.urlRef ||
                prepared.row.config.authKind !== 'oauth')
            )
              await d.authorization.revoke({ serverId: id });
            return persist(prepared, current);
          });
        } finally {
          await discard(prepared.preview);
        }
      }),
    ...serverRemoval(d, lock, life, managed),
    consent: ({ id, configHash }) =>
      lock.run(id, () => {
        const s = managed(id);
        if (summary(s).statements.some((a) => a.key === 'mcp.consent.missing_value'))
          throw new KodaError('secret.not_found');
        acceptServer(d, id, configHash);
        return result(id);
      }),
    start: ({ id }) => start(id),
    stop: async ({ id }) => {
      await invalidate(id);
      return result(id);
    },
    restart: async ({ id }) => {
      await invalidate(id);
      return start(id);
    },
    testDraft: async ({ draft, confirmedHash }, caller) => {
      const before = d.clock.now();
      let preview: Preview | undefined;
      const logTail: string[] = [];
      try {
        const p = await prepare(d, McpDraftSchema.parse(draft), signal(caller.signal), {
          test: true,
        });
        preview = p.preview;
        if (draft.transport === 'stdio' && !confirmedHash)
          return {
            value: {
              needsConsent: true as const,
              configHash: p.row.hash,
              consentSummary: summary(p.row),
            },
            changeSeq: feed.head(),
          };
        if (confirmedHash && p.row.hash !== confirmedHash) throw new KodaError('mcp.hash_stale');
        const details = await life.draft(p.row, signal(caller.signal), preview, logTail);
        return {
          value: { ok: true as const, latencyMs: d.clock.now() - before, ...details },
          changeSeq: feed.head(),
        };
      } catch (e) {
        return {
          value: { ok: false as const, error: errorOf(e).toJSON(), logTail },
          changeSeq: feed.head(),
        };
      } finally {
        await discard(preview);
      }
    },
    logs: life.logs,
    scanImports: imports.scanImports,
    applyImport: imports.applyImport,
    searchRegistry: (input, caller) => registry.searchRegistry(input, signal(caller.signal)),
    listRuntimes: runtime.listRuntimes,
    installRuntime: runtime.installRuntime,
    async removeRuntime(input) {
      const { value, changeSeq } = await runtime.removeRuntime(input);
      return {
        value: {
          ok: true as const,
          stoppedServers: value.stoppedServers.map((id) => McpServerIdSchema.parse(id)),
        },
        changeSeq,
      };
    },
    runtimeJob: runtime.runtimeJob,
    async oauthServer(id) {
      const s = oauth(id);
      const resource = privateValues(d, s).url ?? invalid();
      return { resource, allowedOrigins: s.origins, configHash: s.hash };
    },
    confirmOAuthOrigin: (id, configHash, origin) =>
      lock.run(id, async () => {
        const current = oauth(id);
        if (current.hash !== configHash) throw new KodaError('mcp.hash_stale');
        if (endpointUrl(origin).origin !== origin) invalid();
        const updated: Server = serverRecord(
          id,
          current,
          current.pins,
          [...new Set([...current.origins, origin])].sort(),
          current.source,
        );
        updated.origin = current.origin;
        return life.mutate(id, async () => {
          saveServer(d, updated, current, true);
          return updated.hash;
        });
      }),
    acquire: life.acquire,
    invalidate,
    stopAll: life.stopAll,
    stopHost: life.stopHost,
    async close() {
      closing.abort();
      imports.clear();
      await registry.drain();
      await life.close();
      await runtime.close();
      await d.installations.close();
    },
  };
  return launcher;
}
export {
  createHostLaunch,
  posixSteps,
  type HostLaunchDeps,
  type HostSteps,
  type McpHostMachine,
  type RunScript,
  windowsSteps,
} from './remote';
export { clearMcpReview } from './reset';
export { executable as resolveLaunchExecutable } from './review';
