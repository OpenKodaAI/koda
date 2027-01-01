import { afterEach, describe, expect, it } from 'vitest';
import type { GuardrailsState } from '@koda/contracts/entities/guardrails';
import { toKodaError } from '@koda/contracts/errors';
import { createEventStore } from '../../db';
import { migratedTestDb } from '../../db/testing';
import { buildChildEnv } from '../../secrets';
import { createUnsandboxedTargets, type CoveredWriter } from '../../sandbox';
import { createInProcessClient } from '../client';
import type { SandboxFacade } from '../routes/guardrails';
import { openTestCore } from '../testing';
import { egressEvents, sandboxFacade } from './processes';

/**
 * Package P's compose glue: `guardrails.setAllowUnsandboxed` through the real router and guards
 * (with a stand-in for G's state reader), and the stored `egress.blocked` event.
 */

it('L03 AC 53 L05 AC 17 scopes special launch keys to the individual runtime child', async () => {
  const { childEnvironment } = await import('./processes');
  const runtime = {
    owner: 'runtime',
    runtimeEnvKeys: ['COPILOT_CONNECTION_TOKEN', 'GEMINI_API_KEY'],
  } as const;
  for (const name of runtime.runtimeEnvKeys) {
    expect(childEnvironment.isAllowedName(name, runtime)).toBe(true);
    expect(childEnvironment.isAllowedName(name, { owner: 'runtime' })).toBe(false);
    expect(childEnvironment.isAllowedName(name, { ...runtime, owner: 'tool' })).toBe(false);
    expect(childEnvironment.isAllowedName(name.toLowerCase(), runtime)).toBe(false);
  }
  for (const name of [
    'NODE_OPTIONS',
    'GIT_ASKPASS',
    'LD_PRELOAD',
    'COPILOT_CONNECTION_TOKEN'.toLowerCase(),
  ]) {
    expect(childEnvironment.isAllowedName(name, { owner: 'runtime', runtimeEnvKeys: [name] })).toBe(
      false,
    );
  }
  expect(childEnvironment.isAllowedName('CLAUDE_CONFIG_DIR', { owner: 'runtime' })).toBe(true);
});

it('L08 §5.10: a shell command gets the names that its call set, and nothing else gets more', async () => {
  const { childEnvironment } = await import('./processes');
  const shellEnvKeys = [
    ...['STAGE', 'LD_PRELOAD', 'LD_AUDIT', 'NODE_OPTIONS', 'KODA_TOKEN', 'BASH_ENV', 'ENV'],
    ...['GIT_EXEC_PATH', 'GIT_EXTERNAL_DIFF', 'GIT_CONFIG_COUNT', 'git_exec_path'],
    ...['COPILOT_CONNECTION_TOKEN', 'XAUTHORITY'],
  ];
  const allowed = (name: string, owner: 'tool' | 'mcp' | 'runtime' | 'terminal') =>
    childEnvironment.isAllowedName(name, { owner, shellEnvKeys });
  expect(shellEnvKeys.filter((name) => allowed(name, 'tool'))).toEqual(['STAGE']);
  expect(allowed('OTHER', 'tool')).toBe(false);
  for (const owner of ['mcp', 'runtime', 'terminal'] as const)
    expect(allowed('STAGE', owner)).toBe(false);
});

it('R4499: a shell command, an MCP server and a CLI runtime never get the X authority file', async () => {
  const { childEnvironment } = await import('./processes');
  const source = { PATH: '/usr/bin', XAUTHORITY: '/run/user/1000/gdm/Xauthority' };
  const set = { XAUTHORITY: source.XAUTHORITY };
  for (const consumer of ['agent-shell', 'mcp-stdio', 'agent-cli'] as const) {
    expect(buildChildEnv({ consumer, source, platform: 'linux' })).toEqual({ PATH: '/usr/bin' });
    expect(() => buildChildEnv({ consumer, source, platform: 'linux', set })).toThrow();
  }
  expect(buildChildEnv({ consumer: 'browser-driver', source, platform: 'linux', set })).toEqual(
    source,
  );
  // The spawner asks again. The browser is started by its library and never passes here.
  for (const owner of ['tool', 'terminal', 'mcp', 'runtime'] as const)
    expect(
      childEnvironment.isAllowedName('XAUTHORITY', { owner, runtimeEnvKeys: ['XAUTHORITY'] }),
    ).toBe(false);
});
const DEVICE = 'device:dev_01JF0000000000000000000000';
const KEY = '01JM0CK00000000000000000C1';

let close: (() => void) | undefined;
afterEach(() => {
  close?.();
  close = undefined;
});

async function failure(call: Promise<unknown>) {
  try {
    await call;
  } catch (error) {
    return toKodaError(error).code;
  }
  return 'ok';
}

function coreWithFacade() {
  const built: { facade?: SandboxFacade } = {};
  const late: SandboxFacade = {
    setAllowUnsandboxed: (input, context) => {
      if (!built.facade) throw new Error('facade not built');
      return built.facade.setAllowUnsandboxed(input, context);
    },
  };
  const t = openTestCore({}, undefined, { facades: { sandbox: late } });
  close = () => t.close();
  // M's covered write, unlocked: both directions apply in one transaction.
  const covered: CoveredWriter = {
    widen: (_change, apply) => Promise.resolve(t.core.db.write(apply)),
    narrow: (_change, apply) => Promise.resolve(t.core.db.write(apply)),
  };
  const targets = createUnsandboxedTargets({
    db: t.core.db,
    clock: t.clock,
    platform: 'linux',
    sandbox: { status: () => 'unavailable', reasonKey: () => null },
    hosts: { status: () => null, reasonKey: () => null, ids: () => [] },
    covered,
    feed: t.core.feed,
  });
  const state = (): GuardrailsState => ({
    killSwitch: { engaged: false, engagedAt: null, engagedBy: null },
    sandbox: targets.rows(),
    limits: {
      attendedMinutes: 120,
      unattendedMinutes: 60,
      remoteCallMinutes: 10,
      unattendedWallMinutes: 120,
      identicalCalls: 3,
      repeatedCallResults: 3,
      consecutiveFailures: 5,
    },
    integrity: { reviewPending: false, resets: [], anchorUnconfirmed: null },
  });
  built.facade = sandboxFacade({ feed: t.core.feed, targets, state });
  return t;
}

describe('guardrails.setAllowUnsandboxed', () => {
  it('L09 AC 28: refuses to turn the switch on without the acknowledgement', async () => {
    const t = coreWithFacade();
    const client = createInProcessClient(t.core);
    expect(
      await failure(client.guardrails.setAllowUnsandboxed({ value: true, idempotencyKey: KEY })),
    ).toBe('guardrail.unsandboxed_ack_required');
  });

  it('turns it on with the acknowledgement and returns the state and the change seq', async () => {
    const t = coreWithFacade();
    const client = createInProcessClient(t.core);
    const before = t.core.feed.head();
    const result = await client.guardrails.setAllowUnsandboxed({
      value: true,
      acknowledge: true,
      idempotencyKey: KEY,
    });
    expect(result.changeSeq).toBeGreaterThan(before);
    expect(result.value.sandbox).toEqual([
      {
        target: 'local',
        status: 'unavailable',
        reasonKey: null,
        allowUnsandboxed: true,
        acknowledged: true,
      },
    ]);
  });

  it('turning it on is local-only (rpc.forbidden for a device); turning it off keeps the ack', async () => {
    const t = coreWithFacade();
    const device = createInProcessClient(t.core, DEVICE);
    expect(
      await failure(
        device.guardrails.setAllowUnsandboxed({
          value: true,
          acknowledge: true,
          idempotencyKey: KEY,
        }),
      ),
    ).toBe('rpc.forbidden');
    const local = createInProcessClient(t.core);
    await local.guardrails.setAllowUnsandboxed({
      value: true,
      acknowledge: true,
      idempotencyKey: KEY,
    });
    const off = await local.guardrails.setAllowUnsandboxed({
      value: false,
      idempotencyKey: '01JM0CK00000000000000000C2',
    });
    expect(off.value.sandbox[0]).toMatchObject({ allowUnsandboxed: false, acknowledged: true });
  });
});

describe('egress.blocked', () => {
  it('L09 AC 26: stores the event with the host only', () => {
    const t = migratedTestDb();
    close = () => t.close();
    const events = createEventStore({ db: t.db, clock: t.clock, ids: t.ids });
    egressEvents({ db: t.db, events }).blocked({
      host: 'example.com',
      runId: 'run_01J0000000000000000000000A',
      agentId: 'agt_01J0000000000000000000000A',
      reason: 'not_allowed',
    });
    const row = t.db.conn
      .prepare("SELECT name, payload, entity_id FROM events WHERE name = 'egress.blocked'")
      .get() as { name: string; payload: string; entity_id: string };
    expect(JSON.parse(row.payload)).toEqual({
      host: 'example.com',
      runId: 'run_01J0000000000000000000000A',
      agentId: 'agt_01J0000000000000000000000A',
      reason: 'not_allowed',
    });
    expect(row.entity_id).toBe('run_01J0000000000000000000000A');
  });
});
