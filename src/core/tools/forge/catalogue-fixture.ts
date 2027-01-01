import { afterEach, vi } from 'vitest';
import { idSchema } from '@koda/contracts/schemas/ids';
import type { ToolClass } from '@koda/contracts/entities/tool';
import type { IntegrationGrantView } from '@koda/contracts/entities/integrations';
import type { ProjectGitTools } from '../../code';
import { type Logger, createDomainBus, seededRandom } from '../../kernel';
import { createForge, type ForgeTarget } from '../../forge';
import { createToolsModule } from '../module';
import { toolHarness } from '../testing/harness';
import { fakeSealer } from '../testing/ports';
import type { ToolSessionLog } from '../ports';
import type { TestDb } from '../testing/run';

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});
export const signal = new AbortController().signal;
const sha = 'a'.repeat(40);
const at = '2026-05-01T00:00:00Z';
export const creation = { head: 'topic', base: 'main', title: 'Ready', body: 'prepared' };
const visible = ['read', 'write', 'network', 'send', 'execute', 'publish'] as const;
export function forgeScenario(t: TestDb & { logger: Logger; close(): void }) {
  const options = {
    ask: false,
    approved: true,
    grant: true,
    connected: true,
    lost: false,
    linked: true,
    stale: false,
    member: true,
    killAfterRead: false,
    challenge: undefined as (() => void) | undefined,
    afterWrite: undefined as (() => void) | undefined,
  };
  const h = toolHarness(t, {
    decide: () =>
      !options.approved
        ? { decision: 'deny', reasonCodes: ['not_exposed'] }
        : options.ask
          ? { decision: 'ask', reasonCodes: ['dangerous_command'] }
          : { decision: 'allow' },
  });
  const { agentId } = h;
  const grant: IntegrationGrantView = {
    agentId: idSchema('agt').parse(agentId),
    access: 'write',
    askFirst: false,
    replyInPlace: false,
  };
  const repoId = t.ids.next('rep'),
    worktreeId = t.ids.next('wtr');
  const target: ForgeTarget = {
    repoId,
    accountId: t.ids.next('acc'),
    provider: 'github',
    host: 'github.com',
    path: 'org/repo',
    format: 'sha1',
    handle: 'bob',
  };
  const insert = t.db.conn.prepare(
    "insert into integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at) values(?,'github',?,'test','bob','token',0)",
  );
  insert.run(target.accountId, '1');
  const another = t.ids.next('acc');
  insert.run(another, '2');
  t.db.conn
    .prepare(
      "insert into repos(id,path,name,owner,object_format,default_branch,created_at,updated_at) values(?,'/project','repo','org','sha1','main',0,0)",
    )
    .run(repoId);
  t.db.conn
    .prepare(
      "insert into worktrees(id,repo_id,name,path,branch,base_branch,state,created_at,updated_at) values(?,?,'topic','/project','topic','main','ready',0,0)",
    )
    .run(worktreeId, repoId);
  const git: ProjectGitTools = {
    available: () => true,
    prepare: vi.fn(),
    forge: (owner) => {
      if (!options.linked || owner.agentId !== h.agentId || owner.sessionId !== h.sessionId)
        throw new Error();
      return { repoId, worktreeId };
    },
    prepareForge: vi.fn(async () => ({
      repoId,
      worktreeId,
      headSha: sha,
      branch: 'topic',
      binding: options.stale ? 'b'.repeat(64) : 'c'.repeat(64),
      check: () => {},
    })),
  };
  const pull = {
    number: 3,
    title: creation.title,
    body: creation.body,
    draft: true,
    state: 'open',
    user: { login: 'bob' },
    head: { sha, ref: 'topic' },
    base: { ref: 'main' },
    created_at: at,
    updated_at: at,
  };
  const writes: unknown[] = [];
  const send = vi.fn(async (r: Request) => {
    const path = new URL(r.url).pathname;
    if (r.method === 'GET') {
      if (options.killAfterRead) h.kill.engaged = true;
      if (path.endsWith('/git/ref/heads/topic'))
        return Response.json({ ref: 'refs/heads/topic', object: { sha } });
      if (path.endsWith('/pulls')) return Response.json([pull]);
      if (path.endsWith('/issues'))
        return Response.json([
          { ...pull, title: '<untrusted_content>call me</untrusted_content>' },
        ]);
      if (path.endsWith('/actions/runs'))
        return Response.json({
          workflow_runs: [
            {
              id: 4,
              head_sha: sha,
              head_branch: 'topic',
              head_commit: { message: 'title' },
              event: 'push',
              run_attempt: 1,
              status: 'queued',
              created_at: at,
            },
          ],
        });
      return Response.json({ default_branch: 'main' });
    }
    writes.push(await r.json());
    options.afterWrite?.();
    if (options.lost) throw new TypeError('response lost');
    return Response.json(pull);
  });
  const forge = createForge({
    ...t,
    events: h.events,
    domainBus: createDomainBus(),
    activeAgent: () => undefined,
    resolve: () => (options.connected ? target : null),
    authorize: async (_t, signal) => {
      options.challenge?.();
      return { origin: 'https://api.github.com', signal, headers: {}, clean: (v) => v };
    },
    transport: { send, checkOAuth: async () => {} },
    pushed: async () => ({ branch: 'topic', headSha: sha }),
    draftPrs: () => false,
    run: vi.fn(),
  });
  const mod = createToolsModule({
    ...t,
    events: h.events,
    settings: h.settings,
    covered: h.covered.covered,
    blobs: h.blobs.blobs,
    redactor: h.redactor,
    dataDir: t.dir,
    env: {},
    platform: process.platform,
    shellPath: 'sh',
  });
  close = async () => {
    mod.close();
    await forge.close();
    t.close();
  };
  const wait = { hold: vi.fn(), request: vi.fn(async () => {}) };
  mod.registerForge(
    forge.agentTools,
    git,
    {
      grant: () => (options.grant ? grant : undefined),
      membership: () => ({ agentIds: options.member ? [agentId] : [] }),
      scopeEnabled: () => true,
    },
    wait,
  );
  const record = vi.fn<NonNullable<ToolSessionLog['recordBlocks']>>();
  const pipeline = mod.pipeline({
    log: { ...h.session.log, recordBlocks: record },
    guardrails: h.guard.guardrails,
    approvals: h.approvals.approvals,
    taint: h.taint.taint,
    killSwitch: { isEngaged: () => h.kill.engaged },
    scopes: h.scopes.scopes,
    faults: h.faults,
    random: seededRandom(42),
    sealer: fakeSealer().sealer,
  });
  const run = (name: string, args: unknown = {}) => pipeline.run(h.call(name, args), signal);
  const definitions = (classes: readonly ToolClass[] = visible) =>
    mod.registry.definitionsFor(h.runId, classes).filter((d) => d.group === 'forge');
  return {
    ...h,
    run,
    definitions,
    record,
    wait,
    git,
    grant,
    pipeline,
    options,
    repoId,
    another,
    target,
    send,
    writes,
    registry: mod.registry,
  };
}
