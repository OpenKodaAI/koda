import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import { MODEL_A, PRV_A, PRV_B } from '../runs/testing';
import { cloud, crossingFixture, rejected } from '../../../../test/fixtures/m6-cli-crossing';

let h: ReturnType<typeof crossingFixture>;
beforeEach(() => {
  h = crossingFixture(migratedTestDb());
});
afterEach(async () => h.close());

it.each([false, true])(
  'L04 AC 26: a refused subscription holds at the real deadline without crossing consent (scheduled=%s)',
  async (scheduled) => {
    const { row, notices, hops, before, runId } = await h.tryTurn([rejected(h.resetAt)], scheduled);
    expect(row).toMatchObject({
      status: 'held',
      hold_reason: 'usage-limit',
      hold_until: h.resetAt,
      unattended: Number(scheduled),
      model_id: MODEL_A,
      session_id: before,
    });
    expect(hops).toEqual([
      { type: 'model.fallback_blocked', payload: { to: cloud, reason: 'crossing' } },
    ]);
    expect(notices).toContain('run.notice.model_fallback_blocked');
    expect(h.native).not.toHaveBeenCalled();
    expect(h.deps.oneShot).not.toHaveBeenCalled();
    expect(h.ports.routing!.rejectCredential).not.toHaveBeenCalled();
    expect(
      h.db.conn
        .prepare('select status,source,credential_id,error_code from usage_events where run_id=?')
        .all(runId),
    ).toEqual([
      {
        status: 'error',
        source: 'subscription',
        credential_id: h.credentialId,
        error_code: 'provider.usage_limit',
      },
    ]);
    h.clock.advance(119_999);
    h.core.scheduler.pass();
    expect(h.status(runId)).toBe('held');
  },
);

it.each([false, true])(
  'L04 AC 26: one authorized CLI to API handoff uses the selected key (scheduled=%s)',
  async (scheduled) => {
    h.grant.allowCrossing = true;
    const { runId, row, notices, hops, before } = await h.tryTurn([rejected(h.resetAt)], scheduled);
    expect(row).toMatchObject({
      status: 'completed',
      unattended: Number(scheduled),
      runtime: 'native',
      model_id: cloud,
      provider_connection_id: PRV_B,
    });
    expect(h.ports.routing!.limit).toHaveBeenCalledWith(
      expect.objectContaining({ credentialId: h.credentialId, modelId: MODEL_A }),
      'provider.usage_limit',
      h.resetAt,
    );
    expect(hops).toEqual([
      {
        type: 'model.fallback',
        payload: {
          ...{ from: MODEL_A, to: cloud, reason: 'usage_limit' },
          resetsAt: new Date(h.resetAt).toISOString(),
        },
      },
    ]);
    expect(notices).toContain('run.notice.model_fallback');
    expect(h.taintSeeds).toContainEqual([before, row.session_id]);
    expect(
      h.db.conn
        .prepare('select seed,predecessor_session_id from sessions where id=?')
        .get(row.session_id),
    ).toEqual({ seed: 'handoff', predecessor_session_id: before });
    expect(h.native).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        credentialId: h.apiCredential,
        modelId: cloud,
        attribution: expect.objectContaining({ runId, sessionId: row.session_id }),
      }),
    );
    expect(
      h.db.conn
        .prepare("select text from messages where run_id=? and author_kind='agent'")
        .pluck()
        .all(runId)
        .join(''),
    ).toBe('complete');
    expect(h.turns).toHaveLength(1);
    expect(h.held.size).toBe(0);
  },
);

it('L04 AC 26: a full telemetry window alone cannot trigger a fallback', async () => {
  h.grant.allowCrossing = true;
  const { row, hops } = await h.tryTurn([
    {
      type: 'rate_limit.reported',
      windows: [{ key: 'primary', used: 100, resetsAt: new Date(h.resetAt).toISOString() }],
    },
  ]);
  expect(row.status).toBe('completed');
  expect(h.deps.cliUsage).toHaveBeenCalledOnce();
  expect(hops).toEqual([]);
  expect(h.native).not.toHaveBeenCalled();
});

it.each([undefined, 0, Number.MAX_SAFE_INTEGER])(
  'L04 AC 26: a missing, expired or invalid reset %s keeps an open-ended hold',
  async (deadline) => {
    const { row } = await h.tryTurn([rejected(deadline)]);
    expect(row).toMatchObject({ status: 'held', hold_reason: 'usage-limit', hold_until: null });
    expect(h.native).not.toHaveBeenCalled();
  },
);

it('L04 AC 26: a grant withdrawn during handoff preserves the previous session and cannot send', async () => {
  h.grant.allowCrossing = true;
  h.deps.role.resolveRole = () => {
    h.grant.allowCrossing = false;
    return null;
  };
  const { before, row, hops } = await h.tryTurn([rejected(h.resetAt)]);
  expect(row).toMatchObject({
    status: 'failed',
    error_code: 'handoff.failed',
    session_id: before,
    model_id: MODEL_A,
  });
  expect(hops).toEqual([]);
  expect(h.native).not.toHaveBeenCalled();
});

it('L04 AC 26: a direct CLI send refusal uses a reported reset without starting an invented usage row', async () => {
  h.peer.send = async () => {
    throw new KodaError('provider.usage_limit', { params: { resetAt: h.resetAt } });
  };
  const { row } = await h.tryTurn([]);
  expect(row).toMatchObject({ status: 'held', hold_reason: 'usage-limit', hold_until: h.resetAt });
  expect(h.db.conn.prepare('select count(*) from usage_events').pluck().get()).toBe(0);
});
it.each(['interrupted', 'refusal', 'max-steps', 'end'] as const)(
  'L04 AC 26: a quota-shaped message cannot override %s',
  async (stopReason) => {
    h.grant.allowCrossing = true;
    h.script.events = async function* (turn) {
      yield { type: 'turn.started', turnId: turn.turnId, model: 'model-a', effort: null };
      yield rejected(h.resetAt);
      yield { type: 'turn.completed', turnId: turn.turnId, stopReason };
    };
    const { runId } = h.send(h.conversationId, 'interrupted');
    await h.driver.start(runId);
    expect(h.native).not.toHaveBeenCalled();
    expect(h.ports.routing!.limit).not.toHaveBeenCalled();
  },
);

it.each(['reset', 'manual'] as const)(
  'L04 AC 26/39: a safe %s retry stays on the subscription and preserves the request',
  async (mode) => {
    const success = h.script.events;
    const { runId, row } = await h.tryTurn([rejected(mode === 'reset' ? h.resetAt : undefined)]);
    expect(row.status).toBe('held');
    h.script.events = success;
    h.clock.advance(120_000);
    if (mode === 'manual') {
      h.core.scheduler.pass();
      expect(h.status(runId)).toBe('held');
      h.core.commands.resume(runId, 'local-desktop');
    }
    h.core.scheduler.pass();
    await h.driver.start(runId);
    expect(h.status(runId)).toBe('completed');
    expect(h.turns).toHaveLength(2);
    expect(h.turns[1]?.message).toContain('request');
    expect(h.native).not.toHaveBeenCalled();
    expect(
      h.db.conn
        .prepare('select status from usage_events where run_id=? order by rowid')
        .pluck()
        .all(runId),
    ).toEqual(['error', 'ok']);
  },
);

it('L04 AC 26: only the login on the executing host receives usage and cooldown', async () => {
  const hostId = h.ids.next('hst');
  const remote = h.ids.next('crd');
  h.db.conn
    .prepare(
      "insert into provider_credentials(id,connection_id,label,kind,runtime,host_id,created_at,updated_at) values(?,?,'host','cli','codex',?,0,0)",
    )
    .run(remote, PRV_A, hostId);
  const authorize = h.deps.authorize;
  h.deps.authorize = (input) => {
    const target = authorize(input);
    return { ...target, hostId, credentialId: remote, view: { ...target.view, target: hostId } };
  };
  const windows = [{ key: 'primary', used: 100, resetsAt: new Date(h.resetAt).toISOString() }];
  const { runId, row } = await h.tryTurn([{ type: 'rate_limit.reported', windows }, rejected()]);
  expect(row).toMatchObject({ status: 'held', hold_reason: 'usage-limit' });
  expect(h.starts).toMatchObject([{ hostId, credentialId: remote, drive: 'ssh-channel' }]);
  expect(
    h.db.conn.prepare('select credential_id from usage_events where run_id=?').pluck().all(runId),
  ).toEqual([remote]);
  expect(h.deps.cliUsage).toHaveBeenCalledExactlyOnceWith(remote, windows);
  expect(h.ports.routing!.limit).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ credentialId: remote, modelId: MODEL_A }),
    'provider.usage_limit',
    null,
  );
  expect(h.native).not.toHaveBeenCalled();
});
