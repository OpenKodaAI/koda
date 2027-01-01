import { join } from 'node:path';
import { mkdtemp, rmdir, stat } from 'node:fs/promises';
import { idSchema } from '@koda/contracts/schemas/ids';
import type { RuntimeCapabilities } from '@koda/contracts/entities/runtime';
import { modelRefsOverDb } from '../../agents';
import { createEventStore } from '../../db';
import { createDomainBus, KodaError } from '../../kernel';
import type { RoleInstallation } from '../../model-policy';
import type { OneShotRequest } from '../../runtimes';
import { createUsageLedger } from '../../usage';
import { createLocalWorkspace, rootsGuard } from '../../workspace';
import { buildModelPolicy } from './model-policy';
import { buildRoleCalls, type RoleCallDeps } from './m6-role-call';
import { titlesOf } from './runner-title';
import { directory, PRV } from './testing-directory';
import type { Kernel } from './types';

type TestCore = Pick<Kernel, 'db' | 'feed' | 'clock' | 'ids' | 'logger'> & { dir: string };
type Run = { agentId: string; sessionId: string; runId: string };

/** Real policy, ledger, role calls, title writer, workspace and database. Inject only local peers. */
export function roleFixture(t: TestCore, run: Run) {
  const { runId, sessionId } = run;
  const agentId = idSchema('agt').parse(run.agentId);
  const { conn } = t.db;
  const modelId = PRV + ':m';
  const cli = t.ids.next('crd');
  const dir = directory();
  const key = dir.connection(PRV)!.defaultCredentialId!;
  const readCredential = dir.credential;
  dir.credential = (id) =>
    id === cli || id === key
      ? {
          id,
          connectionId: PRV,
          kind: id === cli ? 'cli' : 'api-key',
          status: 'ok',
          secret: null,
          rotateOnLimit: false,
        }
      : readCredential(id);
  conn
    .prepare('UPDATE agents SET provider_id=?, model_id=?, credential_id=? WHERE id=?')
    .run(PRV, modelId, cli, agentId);
  conn.prepare("UPDATE runs SET model_id=?,status='completed' WHERE id=?").run(modelId, runId);
  const conversationId = String(
    conn.prepare('select conversation_id from runs where id=?').pluck().get(runId),
  );
  conn
    .prepare("UPDATE conversations SET kind='channel',title_source='derived' WHERE id=?")
    .run(conversationId);
  conn
    .prepare(
      "INSERT INTO messages(id,conversation_id,session_id,ord,author_kind,status,blocks,text,first_seq,last_seq,created_at,updated_at) VALUES(?,?,?,1,'user','complete','[]','Plan the launch',1,1,0,0)",
    )
    .run(t.ids.next('msg'), conversationId, sessionId);
  const facts: RoleInstallation = {
    installation: 'codex',
    runtime: 'codex',
    version: '1.0.0',
    revision: 'A',
    hostId: null,
    connectionId: PRV,
    credentialId: cli,
    oneShot: true,
  };
  const released: string[] = [];
  const installs: ReturnType<RoleCallDeps['installs']> = {
    prepare: async () => ({ ...facts }),
    launch: async () => ({
      ...facts,
      argv: ['local-peer'],
      env: {},
      mediation: 'handler',
      sandboxed: false,
      effort: false,
      steer: false,
    }),
    release: (session) => {
      released.push(session);
    },
  };
  const modelPolicy = buildModelPolicy(
    { ...t, events: createEventStore(t) },
    {
      directory: dir,
      agentRefs: modelRefsOverDb(t),
      installs: () => ({ facts: () => ({ ...facts }) }),
    },
  );
  const usage = createUsageLedger({
    ...t,
    domainBus: createDomainBus(),
    timezone: () => 'UTC',
    priceRules: { priceRuleAt: () => null },
  });
  const caps: RuntimeCapabilities = {
    oneShot: true,
    models: ['m'],
    permissionModes: ['plan'],
    resume: false,
    compact: false,
    steer: 'queue',
    fullAccess: { ackRequired: true, unenforced: [] },
    enforcement: [],
  };
  const listeners = new Set<(engaged: boolean) => void>();
  const scratches: string[] = [];
  const state = { killed: false, over: false };
  function kill() {
    state.killed = true;
    for (const listener of listeners) listener(true);
  }
  const adapter: ReturnType<ReturnType<RoleCallDeps['external']>['select']> = {
    kind: 'codex',
    capabilities: async () => caps,
    async oneShot(input) {
      const start = await roles.oneShotStart(adapter.kind, input);
      const scratch = await roles.scratch(start);
      try {
        const copy = { ...start, cwd: scratch.dir };
        await roles.launch(adapter.kind, copy);
        await roles.launch(adapter.kind, copy);
        return { text: 'Peer title', usage: { inputTokens: 3, outputTokens: 0 } };
      } finally {
        await scratch.close();
      }
    },
  };
  const deps: RoleCallDeps = {
    modelPolicy,
    directory: dir,
    usage,
    installs: () => installs,
    external: () => ({ select: () => adapter }),
    net: {
      oneShot: async () => {
        throw new KodaError('core.internal');
      },
    },
    kill: {
      isEngaged: () => state.killed,
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    budgets: {
      overLimit: () => state.over,
      evaluate: ({ maxOutputTokens }) => ({ kind: 'ok', maxOutputTokens, clamped: false }),
      admit: ({ maxOutputTokens }) =>
        Promise.resolve({ kind: 'ok', maxOutputTokens, clamped: false, settle: () => undefined }),
    },
    estimateTokens: (text) => text.length,
    redactor: { containsSecret: (text) => text.includes('private marker') },
    workspace: (cwd) =>
      createLocalWorkspace({
        guard: rootsGuard({ writeRoots: [cwd], readRoots: [], denylist: [] }),
        trashDir: join(cwd, 'trash'),
        clock: t.clock,
        sandbox: 'active',
        token: () => t.ids.ulid(),
      }),
    async scratch(root) {
      const dir = await mkdtemp(join(root, 'job-'));
      scratches.push(dir);
      let closing: Promise<void> | undefined;
      return {
        dir,
        check: async () => {
          await stat(dir);
        },
        write: async () => {
          throw new KodaError('core.internal');
        },
        close: () => (closing ??= rmdir(dir)),
      };
    },
  };
  const roles = buildRoleCalls({ ...t, opened: { layout: { root: t.dir } } }, deps);
  const policy = modelPolicy.policy;
  const titles = titlesOf(t, {
    policy,
    roleCalls: () => roles,
    runtime: deps.net,
    killSwitch: deps.kill,
  });
  const title = async () => {
    await titles.afterFirstReply(runId);
    return conn.prepare('select title from conversations where id=?').pluck().get(conversationId);
  };
  const rows = () => conn.prepare('select * from usage_events order by rowid').all();
  const scope = (role: 'title' | 'fast' = 'title') => ({
    forModelId: modelId,
    role: policy.resolveRole(role, { forModelId: modelId, agentId })!,
  });
  const request: OneShotRequest = {
    purpose: 'handoff',
    modelId,
    system: 'Summarize',
    prompt: 'Prior messages',
    signal: new AbortController().signal,
    attribution: { agentId, runId, sessionId, conversationId },
    maxOutputTokens: 2400,
  };
  return {
    agentId,
    runId,
    sessionId,
    conversationId,
    cli,
    key,
    facts,
    installs,
    adapter,
    caps,
    modelId,
    state,
    kill,
    listeners,
    scratches,
    released,
    scope,
    request,
    title,
    roles,
    deps,
    rows,
    conn,
    close: () => usage.close(),
  };
}
