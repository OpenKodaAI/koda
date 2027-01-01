import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { vi } from 'vitest';
import type { RuntimeKind } from '@koda/contracts/entities/runtime';
import type { PermissionMode } from '@koda/contracts/entities/common';
import type { HarnessDb } from '../runs/testing';
import { testContext } from './testing-context';
import { createDomainBus, KodaError } from '../../kernel';
import { createNativeRuntime } from '../../runtimes';
import { createLocalWorkspace, rootsGuard } from '../../workspace';
import { createUsageLedger } from '../../usage';
import { createRunDriver, type RunnerPorts } from '../runner';
import { engineHarness, MODEL_A, PRV_A } from '../runs/testing';
import { createSessionsService } from '../runs/service';
import { scriptedPeer } from './testing-peer';
import { createCliEngine } from './index';
import type { CliDeps, CliTarget } from './ports';

export function fixture(
  t: HarnessDb & { dir: string; bus: { on(event: 'feed.appended', fn: () => void): () => void } },
) {
  const h = engineHarness(t);
  const { agentId, conversationId } = h.addAgent('Ada');
  const service = createSessionsService(h.core, (id) => h.conversations.get(id));
  const domainBus = createDomainBus();
  const ledger = createUsageLedger({
    ...t,
    domainBus,
    priceRules: { priceRuleAt: () => null },
    timezone: () => 'UTC',
  });
  const credentialId = t.ids.next('crd');
  const { conn } = t.db;
  conn
    .prepare(
      "insert into provider_connections(id,brand,name,created_at,updated_at) values(?, 'openai', 'Peer',0,0)",
    )
    .run(PRV_A);
  conn
    .prepare(
      "insert into provider_credentials(id,connection_id,label,kind,runtime,config_dir,created_at,updated_at) values(?,?,'test','cli','codex',?,0,0)",
    )
    .run(credentialId, PRV_A, t.dir);
  const acpId = t.ids.next('crd');
  conn
    .prepare(
      "insert into provider_credentials(id,connection_id,label,kind,runtime,config_dir,created_at,updated_at) values(?,?,'second','cli','acp',?,0,0)",
    )
    .run(acpId, PRV_A, join(t.dir, 'second'));
  const { peer, starts, turns, script, held, caps, exit } = scriptedPeer(() => cli);
  const state = {
    acpAgent: null as string | null,
    authorized: true,
    revision: 'v1',
    tainted: false,
    external: true,
    valid: true,
    cap: null as PermissionMode | null,
    kind: 'codex' as RuntimeKind,
  };
  const dir = realpathSync(t.dir);
  const workspace = createLocalWorkspace({
    clock: t.clock,
    token: () => 'test',
    guard: rootsGuard({ readRoots: [dir], writeRoots: [dir], denylist: [] }),
    trashDir: dir,
    sandbox: 'not_applicable',
  });
  const objects = new Map<string, string>();
  const native = vi.fn();
  const oneShot = vi.fn(async () => ({ text: 'summary', usage: null }));
  const endTurn = vi.fn(),
    release = vi.fn(async () => {}),
    beforeTurn = vi.fn(async () => {}),
    afterTurn = vi.fn(async () => {});
  const deps: CliDeps = {
    streamRedactor: () => {
      let buf = '';
      return {
        push(s) {
          buf += s;
          return '';
        },
        end() {
          const s = buf;
          buf = '';
          return s.replaceAll('sensitive', '[redacted]');
        },
      };
    },
    domainBus,
    ledger,
    cliUsage: vi.fn(),
    runtimeReport: vi.fn(),
    blobs: {
      async put(bytes, owner, opts) {
        if (!(bytes instanceof Uint8Array)) throw new Error('unexpected stream');
        const id = 'blb_' + createHash('sha256').update(bytes).digest('hex');
        t.db.write((tx) => {
          tx.conn
            .prepare(
              "insert or ignore into blobs(id,size_bytes,mime,created_at) values(?,?,'text/plain',0)",
            )
            .run(id, bytes.length);
          opts?.bind?.(tx, id, bytes.length);
        });
        objects.set(id, Buffer.from(bytes).toString('utf8'));
        return { id, sizeBytes: bytes.length };
      },
      removeRef: vi.fn(),
    },
    role: { resolveRole: vi.fn(() => null) },
    oneShot,
    approvals: { endTurn, cancel: vi.fn(() => []), reraiseBeforeTurn: vi.fn(() => undefined) },
    toolApprovals: { raise: vi.fn(() => ({ approvalId: t.ids.next('apr') })) },
    cancelInputs: vi.fn(),
    runtimes: {
      select: (install) => (install === 'grok' ? { ...peer, kind: 'acp' } : peer),
      hasMediated: () => false,
      releaseMediated: vi.fn(),
    },
    kind: (input) => (input.agentId === state.acpAgent ? 'acp' : state.kind),
    authorize(input): CliTarget {
      if (!state.authorized) throw new KodaError('runtime.blocked_by_policy');
      const acp = input.agentId === state.acpAgent;
      return {
        runtime: acp ? 'acp' : 'codex',
        installation: acp ? 'grok' : 'codex',
        credentialId: acp ? acpId : credentialId,
        hostId: null,
        revision: state.revision,
        mediation: 'handler',
        mode: state.cap ?? input.mode,
        ackId: null,
        providerLabel: 'Peer',
        view: {
          agentId: input.agentId as `agt_${string}`,
          runtime: acp ? 'acp' : 'codex',
          target: 'local',
          rows: [],
          guarantee: 'partial',
          fullAccess: { ackRequired: false, unenforced: [] },
          external: { ackRequired: !state.external, unenforced: [] },
        },
      };
    },
    async lease(input) {
      const cwd = input.external ? join(dir, 'external', input.conversationId) : dir;
      mkdirSync(cwd, { recursive: true, mode: 0o700 });
      return {
        cwd,
        workspace,
        outputDir: dir,
        valid: () => state.valid,
        beforeTurn,
        afterTurn,
        release,
      };
    },
    context: testContext(h, dir, objects, state, agentId),
  };
  let cli = createCliEngine(h.core, deps);
  const ports: RunnerPorts = {
    routing: {
      select: ({ modelId, agentId }) => ({
        modelId,
        credentialId: agentId === state.acpAgent ? acpId : credentialId,
        connectionId: PRV_A,
        runtime: agentId === state.acpAgent ? 'acp' : state.kind,
        cooldownUntil: null,
        effort: null,
      }),
      fallbacks: () => [],
      crosses: () => true,
      permitted: () => true,
      limit: () => null,
      rejectCredential: vi.fn(),
    },
    runtime: createNativeRuntime({ steps: { stream: native }, oneShot: { oneShot } }),
    assembler: {
      assemble: vi.fn(async () => {
        throw new Error('native assembly');
      }),
    },
    retryModel: () => ({ kind: 'give-up' }),
    tools: { runStep: vi.fn(async () => []) },
    limits: {
      begin: vi.fn(),
      end: vi.fn(),
      enterRunning: vi.fn(),
      leaveRunning: vi.fn(),
      continued: vi.fn(),
      step: () => ({ kind: 'ok' }),
      afterToolCall: () => ({ kind: 'ok' }),
    },
    budgets: {
      check: () => ({ kind: 'ok' }),
      admit: () => Promise.resolve({ kind: 'ok', settle: () => undefined }),
    },
    approvals: {
      raise: () => ({ approvalId: t.ids.next('apr') }),
      raiseEgress: () => ({ approvalId: t.ids.next('apr') }),
      supersede: () => ({ superseded: [], steerWaits: false }),
      cancelInputs: vi.fn(),
    },
    agents: { forRun: () => ({ maxSteps: 40, maxRunMinutes: 10, maxOutputTokens: null }) },
    context: { reported: vi.fn() },
    killSwitch: h.ctx.killSwitch,
    commits: { onCommit: (fn) => t.bus.on('feed.appended', fn) },
  };
  const driver = createRunDriver({ ...h.core, ports });
  h.core.attachDriver(driver);
  /** The engine of the next Core over the same database. */
  async function restart() {
    await cli.close();
    cli = createCliEngine(h.core, deps);
  }
  async function close() {
    await driver.quit();
    await cli.close();
    driver.close();
    ledger.close();
    t.close();
  }
  return {
    ...h,
    domainBus,
    driver,
    service,
    cli,
    deps,
    agentId,
    conversationId,
    credentialId,
    peer,
    ports,
    starts,
    held,
    turns,
    exit,
    script,
    state,
    caps,
    objects,
    native,
    endTurn,
    release,
    beforeTurn,
    afterTurn,
    dir,
    model: MODEL_A,
    close,
    restart,
  };
}

export function grantFullAccess(h: ReturnType<typeof fixture>) {
  h.agents.get(h.agentId)!.permissionMode = 'full-access';
  const ack = h.ids.next('fac');
  h.db.conn
    .prepare(
      "insert into runtime_full_access_acks(id,runtime,target_key,rows_json,ack_version,accepted_at,accepted_by) values(?,'codex','local','[]',1,0,'local-desktop')",
    )
    .run(ack);
  const authorize = h.deps.authorize;
  h.deps.authorize = (input) => {
    const a = authorize(input);
    a.ackId = a.mode === 'full-access' ? ack : null;
    a.view.fullAccess.unenforced = [{ guardrail: 'scope', level: 'N', noteKey: null }];
    return a;
  };
  return ack;
}
